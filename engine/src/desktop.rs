//! Loopback-only standalone application. The existing worker protocols run
//! in separate processes of this same executable, including on Windows.
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::{
    env,
    ffi::OsStr,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

include!(concat!(env!("OUT_DIR"), "/assets.rs"));
type ApiError = (String, String);
fn invalid(message: impl ToString) -> ApiError {
    ("invalid".into(), message.to_string())
}

const HELP: &str = "Usage: niten [--project FOLDER] [--port NUMBER] [--no-open] [--desktop]
       niten COMMAND < request.json
       niten mcp

  describe         Show JSON input schemas, supported releases and limits
  list, inspect    Explore profiles and inherited rules
  edit             Preview or apply a revision-checked change
  diff, compare    Review rules and example outcomes across workspaces
  validate         Check examples against a profile and its parent
  check-project    Check every profile and saved example
  expand, translate  Explore a local ValueSet or ConceptMap
  export, package  Generate profile output or an implementation guide
  mcp              Serve the same tools over standard input and output

Commands read JSON from stdin and return JSON on stdout. They leave your saved
projects untouched. Run niten without a command to open the editor.

Start your local FHIR editor. Niten opens the editor in your browser.
Press Ctrl+C to quit. Data stays in ~/.niten unless NITEN_DB is set.

  --project FOLDER   Review an IG folder containing sushi-config.yaml
  --port NUMBER   Use this exact local port (otherwise try 4638, then a free port)
  --desktop       Show launch controls on Windows or Linux (requires Zenity on Linux)
  --no-open       Keep the server running without opening a browser
  --version       Print the version
  --help          Show this help";

pub fn run() {
    #[cfg(windows)]
    let graphical = crate::windows::prepare();
    if let Err(error) = launch() {
        #[cfg(windows)]
        if graphical {
            crate::windows::error(&error);
        }
        #[cfg(target_os = "linux")]
        if env::args_os().any(|arg| arg == "--desktop") {
            rfd::MessageDialog::new()
                .set_title("Niten could not start")
                .set_description(&error)
                .set_level(rfd::MessageLevel::Error)
                .show();
        }
        eprintln!("Niten could not start. {error}");
        std::process::exit(1)
    }
}

fn launch() -> Result<(), String> {
    let mut port = env::var("PORT").ok();
    let mut desktop = false;
    let mut open = env::var("NITEN_NO_OPEN").as_deref() != Ok("1");
    let mut project = None;
    let mut args = env::args_os().skip(1);
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--version" | "-V") => {
                println!("niten {}", env!("CARGO_PKG_VERSION"));
                return Ok(());
            }
            Some("--help" | "-h") => {
                println!("{HELP}");
                return Ok(());
            }
            Some("--project") if project.is_none() => {
                let path =
                    PathBuf::from(args.next().ok_or("Choose an IG folder after --project.")?);
                project = Some(crate::folder::root(&path)?);
            }
            Some("--no-open") => open = false,
            Some("--desktop") => desktop = true,
            Some("--port") => {
                port = Some(
                    args.next()
                        .and_then(|v| v.into_string().ok())
                        .ok_or("Provide a port number")?,
                )
            }
            _ => {
                return Err(format!(
                    "Unknown option {}. Try niten --help.",
                    arg.to_string_lossy()
                ));
            }
        }
    }
    let automatic = port.is_none();
    let port = port
        .as_deref()
        .unwrap_or("4638")
        .parse::<u16>()
        .ok()
        .filter(|n| *n != 0)
        .ok_or("Choose a port between 1 and 65535.")?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    runtime.block_on(start(port, automatic, open, desktop, project))
}

async fn listen(port: u16, automatic: bool) -> Result<tokio::net::TcpListener, String> {
    let bind = |port| tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port));
    match bind(port).await {
        Ok(socket) => Ok(socket),
        Err(e)
            if automatic
                && matches!(
                    e.kind(),
                    std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
                ) =>
        {
            // Let the OS allocate a port. Never direct a browser to an unknown listener.
            bind(0)
                .await
                .map_err(|e| format!("Could not open a local address. {e}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => Err(format!(
            "Port {port} is in use (EADDRINUSE). Close the other copy of Niten or start without --port."
        )),
        Err(e) => Err(e.to_string()),
    }
}

fn open_editor(url: &str) {
    #[cfg(windows)]
    let opened = crate::windows::open(url);
    #[cfg(not(windows))]
    let opened = Command::new(if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    })
    .arg(url)
    .status()
    .is_ok_and(|s| s.success());
    if !opened {
        eprintln!("Open {url} in your browser.");
    }
}

#[cfg(target_os = "linux")]
fn linux_window(url: String, quit: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        loop {
            let result = rfd::MessageDialog::new()
                .set_title("Niten")
                .set_description(format!(
                    "Your local FHIR editor is running.\n{url}\n\nKeep this window open while you work. Wait for edits to save before quitting."
                ))
                .set_buttons(rfd::MessageButtons::OkCancelCustom("Open Niten".into(), "Quit Niten".into()))
                .show();
            if !matches!(result, rfd::MessageDialogResult::Custom(label) if label == "Open Niten") {
                break;
            }
            open_editor(&url);
        }
        quit();
    });
}

async fn start(
    port: u16,
    automatic: bool,
    open: bool,
    desktop: bool,
    project: Option<PathBuf>,
) -> Result<(), String> {
    let socket = listen(port, automatic).await?;
    let address = socket.local_addr().map_err(|e| e.to_string())?;
    let host = address.to_string();
    if address.port() != port {
        eprintln!("Port {port} is busy. Niten chose another local address.");
    }
    let (stop, quit) = tokio::sync::oneshot::channel();
    let token = Arc::new(Mutex::new(Some(stop)));
    let shutdown = move || {
        if let Ok(mut guard) = token.lock()
            && let Some(stop) = guard.take()
        {
            let _ = stop.send(());
        }
    };
    ctrlc::set_handler(shutdown.clone()).map_err(|e| e.to_string())?;
    let url = format!(
        "http://{host}/{}",
        if project.is_some() { "?open=ig" } else { "" }
    );
    let app = Router::new().fallback(serve).with_state(Arc::new(Server {
        host,
        folders: crate::folder::Folders::new(project),
        permits: Arc::new(tokio::sync::Semaphore::new(8)),
    }));
    #[cfg(windows)]
    if crate::windows::graphical() {
        crate::windows::show(url.clone(), shutdown)?;
    }
    #[cfg(target_os = "linux")]
    if desktop {
        linux_window(url.clone(), shutdown);
    }
    println!("Niten ready at {url}");
    if !desktop {
        println!("Keep Niten running while you work. Press Ctrl+C here to quit after saving.");
    }
    if open {
        std::thread::spawn(move || open_editor(&url));
    }
    axum::serve(socket, app)
        .with_graceful_shutdown(async {
            let _ = quit.await;
        })
        .await
        .map_err(|e| e.to_string())
}

struct Server {
    host: String,
    folders: crate::folder::Folders,
    permits: Arc<tokio::sync::Semaphore>,
}
fn reply(result: Result<Value, ApiError>) -> Response {
    let (status, data) = match result {
        Ok(v) => (StatusCode::OK, v),
        Err((code, error)) => (
            if code == "conflict" {
                StatusCode::CONFLICT
            } else {
                StatusCode::BAD_REQUEST
            },
            json!({"error":error,"code":code}),
        ),
    };
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        data.to_string(),
    )
        .into_response()
}
async fn serve(State(server): State<Arc<Server>>, req: Request) -> Response {
    if req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        != Some(&server.host)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let route = req.uri().path().to_string();
    if !route.starts_with("/api/") && matches!(*req.method(), Method::GET | Method::HEAD) {
        let key = if route == "/index.html" { "/" } else { &route };
        return match asset(key) {
            Some((mime, data)) => (
                [
                    (header::CONTENT_TYPE, mime),
                    (header::CACHE_CONTROL, "no-cache"),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                ],
                Body::from(data),
            )
                .into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        };
    }
    let upload = route == "/api/packages/upload";
    let content = if upload {
        "application/gzip"
    } else {
        "application/json"
    };
    if req.method() != Method::POST
        || req
            .headers()
            .get(header::ORIGIN)
            .and_then(|h| h.to_str().ok())
            != Some(&format!("http://{}", server.host))
        || req
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            != Some(content)
    {
        return reply(Err(invalid("Local application only")));
    }
    let release = req
        .headers()
        .get("x-fhir-version")
        .and_then(|s| s.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let limit = if upload {
        32 * 1024 * 1024
    } else if route.starts_with("/api/workspace/") || route.starts_with("/api/fsh") {
        34 * 1024 * 1024
    } else {
        4_000_000
    };
    let Ok(permit) = server.permits.clone().try_acquire_owned() else {
        return reply(Err(invalid("Niten is busy. Please retry.")));
    };
    let Ok(Ok(body)) =
        tokio::time::timeout(Duration::from_secs(30), to_bytes(req.into_body(), limit)).await
    else {
        return reply(Err(invalid("Invalid or oversized request.")));
    };
    let response = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        if upload {
            return crate::registry::install(&json!({"fhirVersion":release}), Some(&body))
                .map_err(invalid);
        }
        let data: Value = serde_json::from_slice(&body).map_err(invalid)?;
        if let Some(action) = route.strip_prefix("/api/folder/") {
            return server.folders.handle(action, &data).map_err(invalid);
        }
        if route.starts_with("/api/workspace/") && data.get("project").is_some() {
            let project = server.folders.project(&data).map_err(invalid)?;
            let _lock = project.lock().map_err(|_| invalid("Reopen this folder."))?;
            return api(&route, data);
        }
        api(&route, data)
    })
    .await
    .unwrap_or_else(|_| Err(invalid("Niten could not complete this request.")));
    reply(response)
}

pub fn home() -> Result<PathBuf, String> {
    std::env::home_dir().ok_or_else(|| "No home directory is available.".to_string())
}
pub fn cache() -> Result<PathBuf, String> {
    Ok(env::var_os("NITEN_PACKAGE_CACHE")
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".niten/packages")))
}

pub(crate) fn workspace(action: &str, p: &Value) -> Result<Value, ApiError> {
    let version = p
        .get("fhirVersion")
        .unwrap_or(&Value::Null)
        .as_str()
        .unwrap_or("4.0.1");
    let mut path = env::var_os("NITEN_DB").unwrap_or(
        home()
            .map_err(invalid)?
            .join(".niten/workspace.sqlite")
            .into_os_string(),
    );
    match version {
        "4.0.1" => {}
        "5.0.0" => path.push(".r5.sqlite"),
        "6.0.0-ballot5" => path.push(".r6.sqlite"),
        _ => return Err(invalid("Unknown release.")),
    }
    if let Some(project) = p.get("project") {
        let id = project
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(|| invalid("Invalid project."))?;
        path.push(format!(".ig-{id}.sqlite"));
    }
    let db = Path::new(&path);
    if action == "compare" {
        if p["from"] == p["to"] {
            return Err(invalid("Choose two different revisions."));
        }
        let read = |key: &str| crate::store::handle(db, "readRevision", &json!({"from":p[key]}));
        let before = read("from")?;
        let after = read("to")?;
        return crate::review::compare(&json!({"before":before,"after":after,"preferred":p["url"],"fhirVersion":version,"examplesFrom":p["examplesFrom"]})).map_err(invalid);
    }
    if !matches!(action, "read" | "history" | "save" | "restore") {
        return Err(invalid("Unknown workspace action"));
    }
    if action == "save"
        && !p["workspace"]["profiles"].as_array().is_some_and(|ps| {
            ps.iter()
                .all(|v| v["fhirVersion"].as_str().unwrap_or("4.0.1") == version)
        })
    {
        return Err(invalid("Workspace release mismatch."));
    }
    crate::store::handle(db, action, p)
}

fn api(route: &str, p: Value) -> Result<Value, ApiError> {
    if let Some(action) = route.strip_prefix("/api/workspace/") {
        return workspace(action, &p);
    }
    match route {
        "/api/check" => worker("engine", &p),
        "/api/packages" => worker("packages", &p),
        "/api/packages/versions" => crate::registry::versions(&p),
        "/api/packages/install" => crate::registry::install(&p, None),
        "/api/fsh/prepare" => crate::registry::prepare(&p),
        "/api/fsh" => fsh(&p),
        "/api/fsh/preview" => crate::writer::generate(
            p["profiles"]
                .as_array()
                .ok_or_else(|| invalid("Choose profiles."))?,
            &p["dependencies"],
            Some(
                p["url"]
                    .as_str()
                    .ok_or_else(|| invalid("Choose a profile."))?,
            ),
        ),
        "/api/fsh/export" => crate::review::export(p),
        "/api/fsh/archive" => archive(&p["files"]),
        "/api/guide" => crate::guide::export(&p),
        "/api/snapshot" => {
            let w = &p["workspace"];
            let profiles = w["profiles"]
                .as_array()
                .ok_or_else(|| invalid("Expected profiles"))?;
            let profile = profiles
                .iter()
                .find(|v| v["url"] == p["url"])
                .ok_or_else(|| invalid("Unknown profile"))?;
            crate::snapshot::expand_pinned(profile, profiles, &w["dependencies"])
                .map(|content| json!({"content":content}))
        }
        _ => Err("Unknown action".into()),
    }
    .map_err(invalid)
}

fn fsh(p: &Value) -> Result<Value, String> {
    let version = p["fhirVersion"].as_str().unwrap_or("4.0.1");
    if crate::registry::compiler_home(version)?.is_none() {
        return Ok(json!({"needsCore":true}));
    }
    let mut result = if p["profiles"].is_array() {
        crate::review::review(p)?
    } else {
        compile_fsh(p)?
    };
    if p["sushi"] == true {
        return Err(
            "Choose the StructureDefinition JSON files produced by SUSHI for comparison.".into(),
        );
    }
    if p["profiles"].is_array() {
        crate::review::reference(&mut result, &p["profiles"], &p["reference"], version)?;
    } else if p["reference"].is_array() && result["profiles"].is_array() {
        let profiles = result["profiles"].clone();
        crate::review::reference(&mut result, &profiles, &p["reference"], version)?;
    }
    Ok(result)
}

fn archive(files: &Value) -> Result<Value, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .last_modified_time(zip::DateTime::default());
    for file in validate_files(files)? {
        zip.start_file(file["name"].as_str().unwrap(), options)
            .map_err(|e| e.to_string())?;
        zip.write_all(file["text"].as_str().unwrap().as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let bytes = zip.finish().map_err(|e| e.to_string())?.into_inner();
    Ok(json!({"contentBase64":STANDARD.encode(bytes)}))
}

pub fn compile_fsh(input: &Value) -> Result<Value, String> {
    let version = input["fhirVersion"].as_str().unwrap_or("4.0.1");
    let Some(home) = crate::registry::compiler_home(version)? else {
        return Ok(json!({"needsCore":true}));
    };
    let files = if input["files"].is_array() {
        input["files"].clone()
    } else {
        json!([{"name":"profiles.fsh","text":input["source"]}])
    };
    validate_files(&files)?;
    let canonical = input["canonical"]
        .as_str()
        .unwrap_or("https://example.org/fhir");
    if !reqwest::Url::parse(canonical).is_ok_and(|u| {
        matches!(u.scheme(), "http" | "https")
            && u.host_str().is_some()
            && u.query().is_none()
            && u.fragment().is_none()
    }) {
        return Err("Enter the base URL of your guide.".into());
    }
    let request = json!({"files":files,"canonical":canonical,"fhirVersion":version});
    let mut cmd = command("fsh")?;
    cmd.env("HOME", &home).env("USERPROFILE", &home);
    execute(
        cmd,
        &serde_json::to_vec(&request).map_err(|e| e.to_string())?,
        Duration::from_secs(30),
        24 * 1024 * 1024,
    )
}

fn command(name: &str) -> Result<Command, String> {
    let mut cmd = Command::new(env::current_exe().map_err(|e| e.to_string())?);
    cmd.arg(format!("--worker-{name}"));
    if name == "packages" {
        cmd.env("NITEN_PACKAGE_CACHE", cache()?);
    }
    Ok(cmd)
}
pub fn worker(name: &str, input: &Value) -> Result<Value, String> {
    bounded_worker(name, input, Duration::from_secs(20), 24 * 1024 * 1024)
}
pub const PROJECT_TIMEOUT: Duration = Duration::from_secs(30);
pub const WORKER_TIMEOUT: Duration = Duration::from_secs(12);
pub fn project_worker(name: &str, input: &Value, deadline: Instant) -> Result<Value, String> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining < Duration::from_millis(1) {
        return Err("Project validation timed out.".into());
    }
    bounded_worker(name, input, remaining.min(WORKER_TIMEOUT), 12 * 1024 * 1024)
}
pub fn bounded_worker(
    name: &str,
    input: &Value,
    timeout: Duration,
    limit: usize,
) -> Result<Value, String> {
    execute(
        command(name)?,
        &serde_json::to_vec(input).map_err(|e| e.to_string())?,
        timeout,
        limit,
    )
}
pub fn unpack(path: &Path, version: &str, data: &[u8]) -> Result<Value, String> {
    let mut cmd = command("packages")?;
    cmd.args([
        OsStr::new("--unpack"),
        path.as_os_str(),
        OsStr::new(version),
    ]);
    execute(cmd, data, Duration::from_secs(50), 24 * 1024 * 1024)
}

pub(crate) fn execute(
    mut cmd: Command,
    input: &[u8],
    timeout: Duration,
    limit: usize,
) -> Result<Value, String> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut writer = child.stdin.take().unwrap();
    let reader = child.stdout.take().unwrap();
    std::thread::scope(|threads| {
        threads.spawn(move || {
            let _ = writer.write_all(input);
        });
        let read = threads.spawn(move || {
            let mut data = vec![];
            reader
                .take(limit as u64 + 1)
                .read_to_end(&mut data)
                .map(|_| data)
        });
        let status = child.wait_timeout(timeout);
        if !matches!(status, Ok(Some(_))) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("The operation timed out. Try a smaller request.".into());
        }
        let output = read
            .join()
            .map_err(|_| "Worker output failed")?
            .map_err(|e| e.to_string())?;
        if output.len() > limit {
            return Err("The result is too large.".into());
        }
        serde_json::from_slice(&output)
            .map_err(|_| "The local worker did not return a result.".to_string())
    })
}

fn validate_files(files: &Value) -> Result<&[Value], String> {
    let mut names = std::collections::HashSet::new();
    let mut size = 0;
    let items = files.as_array().ok_or("Expected FSH files")?;
    if items.is_empty() || items.len() > 100 {
        return Err("Choose between 1 and 100 FSH files.".into());
    }
    for f in items {
        let name = f["name"].as_str().unwrap_or_default();
        if !(5..=244).contains(&name.encode_utf16().count())
            || !name.to_lowercase().ends_with(".fsh")
            || name.contains(['/', '\\', ':'])
            || name.chars().any(char::is_control)
            || !names.insert(name.to_lowercase())
        {
            return Err("Choose FSH files with distinct names.".into());
        }
        size += f["text"]
            .as_str()
            .ok_or("Expected FSH text")?
            .encode_utf16()
            .count();
    }
    if size > 500000 {
        return Err("Choose a smaller group of FSH files.".into());
    }
    Ok(items)
}
