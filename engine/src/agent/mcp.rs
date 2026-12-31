//! rmcp owns negotiation, method dispatch and tool results. The bounded stdio
//! adapter preserves Niten's ordered replies and recoverable framing errors,
//! including for clients that close stdin as soon as they send a batch.
use super::*;
use rmcp::{
    ErrorData, RoleServer, ServerHandler, ServiceExt,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ClientJsonRpcMessage,
        ContentBlock, Implementation, ListToolsResult, PaginatedRequestParams, ServerCapabilities,
        ServerConfig, ServerJsonRpcMessage,
    },
    service::RequestContext,
    transport::Transport,
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    sync::mpsc,
};

struct Niten;

impl ServerHandler for Niten {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("niten", env!("CARGO_PKG_VERSION")))
    }
    async fn list_tools(
        &self,
        request: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        if request.is_some_and(|p| p.cursor.is_some()) {
            return Err(ErrorData::invalid_params("Unexpected cursor.", None));
        }
        Ok(ListToolsResult::with_all_items(TOOLS.clone()))
    }
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let name = TOOLS
            .iter()
            .find(|t| t.name == request.name)
            .and_then(|t| t.name.strip_prefix("niten_"))
            .ok_or_else(|| ErrorData::invalid_params("Unknown tool.", None))?;
        let args = Value::Object(request.arguments.unwrap_or_default());
        let result = tokio::task::spawn_blocking(move || run(name, &args))
            .await
            .map_err(|_| ErrorData::internal_error("Could not complete this request.", None))?;
        let reply = match result {
            Ok(data) => CallToolResult::success(vec![ContentBlock::text(data.to_string())]),
            Err(e) => CallToolResult::error(vec![ContentBlock::text(e.response().to_string())]),
        };
        Ok(reply.into())
    }
}

struct Pipe {
    rx: mpsc::Receiver<ClientJsonRpcMessage>,
    tx: mpsc::Sender<ServerJsonRpcMessage>,
}
fn disconnected<T>(_: T) -> io::Error {
    io::ErrorKind::BrokenPipe.into()
}

impl Transport<RoleServer> for Pipe {
    type Error = io::Error;
    fn send(
        &mut self,
        message: ServerJsonRpcMessage,
    ) -> impl Future<Output = io::Result<()>> + Send + 'static {
        let tx = self.tx.clone();
        async move { tx.send(message).await.map_err(disconnected) }
    }
    async fn receive(&mut self) -> Option<ClientJsonRpcMessage> {
        self.rx.recv().await
    }
    async fn close(&mut self) -> io::Result<()> {
        self.rx.close();
        Ok(())
    }
}

async fn write(
    out: &mut (impl AsyncWrite + Unpin),
    value: &impl serde::Serialize,
) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    out.write_all(&bytes).await?;
    out.flush().await
}

fn rpc_error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

#[derive(PartialEq)]
enum State {
    New,
    Starting,
    Ready,
}
fn decode(bytes: &[u8], state: &mut State) -> Result<Option<ClientJsonRpcMessage>, Value> {
    if bytes.len() > INPUT_LIMIT {
        return Err(rpc_error(&Value::Null, -32600, "Input exceeds 8 MiB."));
    }
    let mut v: Value = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        .map_err(|_| rpc_error(&Value::Null, -32700, "Expected UTF-8 JSON."))?;
    if v["jsonrpc"] != "2.0"
        || !v["method"].is_string()
        || v.get("id").is_some_and(|id| {
            !id.is_string()
                && !id
                    .as_i64()
                    .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991)
        })
    {
        return Err(rpc_error(&Value::Null, -32600, "Invalid JSON-RPC request."));
    }
    let notification = v.get("id").is_none();
    if notification && v["method"] == "notifications/initialized" && *state == State::Starting {
        *state = State::Ready;
    }
    if !notification {
        if v.get("params").is_some_and(|p| !p.is_object()) {
            return Err(rpc_error(
                &v["id"],
                -32602,
                "Expected an object for params.",
            ));
        }
        match text(&v["method"]) {
            "initialize" => {
                if *state != State::New || !v["params"]["protocolVersion"].is_string() {
                    return Err(rpc_error(
                        &v["id"],
                        -32602,
                        "Expected an initial protocolVersion.",
                    ));
                }
                // Older CLI clients supplied only the protocol version.
                let params = v["params"].as_object_mut().unwrap();
                params.entry("capabilities").or_insert(json!({}));
                params
                    .entry("clientInfo")
                    .or_insert(json!({"name":"unknown","version":"0"}));
            }
            "ping" | "server/discover" => {}
            _ if *state != State::Ready
                && v["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"].is_null() =>
            {
                return Err(rpc_error(
                    &v["id"],
                    -32002,
                    "Complete initialization first.",
                ));
            }
            _ => {}
        }
    }
    let id = v["id"].clone();
    let init = v["method"] == "initialize" && !notification;
    match serde_json::from_value::<ClientJsonRpcMessage>(v) {
        Ok(msg) => {
            if init {
                *state = State::Starting;
            }
            Ok(Some(msg))
        }
        Err(_) if notification => Ok(None),
        Err(_) => Err(rpc_error(&id, -32602, "Invalid request parameters.")),
    }
}

async fn frames(
    mut input: impl AsyncBufRead + Unpin,
    mut out: impl AsyncWrite + Unpin,
    tx: mpsc::Sender<ClientJsonRpcMessage>,
    mut rx: mpsc::Receiver<ServerJsonRpcMessage>,
) -> io::Result<()> {
    let mut state = State::New;
    let mut line = Vec::new();
    loop {
        line.clear();
        if (&mut input)
            .take((INPUT_LIMIT + 1) as u64)
            .read_until(b'\n', &mut line)
            .await?
            == 0
        {
            break;
        }
        if line.last() == Some(&b'\n') {
            line.pop();
        } else if line.len() > INPUT_LIMIT {
            // Drain an oversized frame without allocating the rest of the line.
            loop {
                let chunk = input.fill_buf().await?;
                let end = chunk.iter().position(|&b| b == b'\n');
                let size = end.map_or(chunk.len(), |i| i + 1);
                input.consume(size);
                if size == 0 || end.is_some() {
                    break;
                }
            }
        }
        if line.is_empty() {
            continue;
        }
        let msg = match decode(&line, &mut state) {
            Ok(Some(msg)) => msg,
            Ok(None) => continue,
            Err(error) => {
                write(&mut out, &error).await?;
                continue;
            }
        };
        let expects_reply = matches!(msg, ClientJsonRpcMessage::Request(_));
        tx.send(msg).await.map_err(disconnected)?;
        if expects_reply {
            loop {
                let reply = rx.recv().await.ok_or(io::ErrorKind::BrokenPipe)?;
                write(&mut out, &reply).await?;
                if matches!(
                    reply,
                    ServerJsonRpcMessage::Response(_) | ServerJsonRpcMessage::Error(_)
                ) {
                    break;
                }
            }
        }
    }
    Ok(())
}

async fn session() -> io::Result<()> {
    let (stdin, stdout) = rmcp::transport::stdio_pipes();
    let (send, rx) = mpsc::channel(1);
    let (tx, replies) = mpsc::channel(1);
    let service = tokio::spawn(async move {
        if let Ok(server) = Niten.serve(Pipe { rx, tx }).await {
            let _ = server.waiting().await;
        }
    });
    let result = frames(BufReader::new(stdin), stdout, send, replies).await;
    service.await.map_err(io::Error::other)?;
    result
}
pub fn serve() {
    if std::env::args_os().len() != 2 {
        eprintln!("Usage: niten mcp");
        std::process::exit(1)
    }
    if let Err(err) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .and_then(|rt| rt.block_on(session()))
    {
        eprintln!("MCP session ended. {err}");
        std::process::exit(1)
    }
}
