//! Offline JSON commands shared by the CLI and the MCP server. Only the
//! supplied workspace participates; the desktop database is never opened.
use crate::{
    desktop::{PROJECT_TIMEOUT, WORKER_TIMEOUT},
    revision::revision,
};
use serde_json::{Value, json};
use std::{
    io::{self, Read, Write},
    sync::LazyLock,
    time::Instant,
};

mod edit;
pub mod mcp;
mod validation;
mod workspace;

const INPUT_LIMIT: usize = 8 * 1024 * 1024;
const PROFILE_LIMIT: usize = 50;
const EXAMPLE_LIMIT: usize = 250;

#[derive(Debug, serde::Serialize)]
struct Error {
    code: String,
    message: String,
}
impl Error {
    fn new(code: &str, message: impl ToString) -> Self {
        Self {
            code: code.into(),
            message: message.to_string(),
        }
    }
    fn response(self) -> Value {
        json!({"error":self})
    }
}
impl From<String> for Error {
    fn from(s: String) -> Self {
        Self::new("invalid_input", s)
    }
}
impl From<&str> for Error {
    fn from(s: &str) -> Self {
        Self::new("invalid_input", s)
    }
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn selected<'a>(w: &'a Value, url: &Value) -> Result<&'a Value, Error> {
    list(&w["profiles"])
        .iter()
        .find(|p| p["url"] == *url)
        .ok_or_else(|| Error::new("not_found", "Profile URL not found."))
}
fn package_info(w: &Value, sd: &Value) -> Value {
    let pin = &w["dependencies"][text(&sd["url"])];
    if pin.is_null() {
        json!({})
    } else {
        json!({"readOnly":true,"dependency":{"name":pin["name"],"version":pin["version"],"core":pin["core"]}})
    }
}

// Keep one set of input schemas for describe, tools/list and argument checks.
// The editor also consumes the same nullable field definitions when it reviews an edit.
static TOOLS: LazyLock<Vec<rmcp::model::Tool>> = LazyLock::new(|| {
    let workspace: Value = serde_json::from_str(include_str!("agent/workspace.json")).unwrap();
    let edits: Value = serde_json::from_str(include_str!(
        "../../src/entities/workspace/model/agentFields.json"
    ))
    .unwrap();
    let specs: serde_json::Map<String, Value> =
        serde_json::from_str(include_str!("agent/tools.json")).unwrap();
    specs
        .into_iter()
        .map(|(name, mut spec)| {
            let mut props = spec["properties"].take();
            if name != "describe" {
                props["workspace"] = workspace.clone();
            }
            if props.get("other").is_some() {
                props["other"] = workspace.clone();
            }
            if name == "package" {
                props["guide"] = workspace["properties"]["guide"].clone();
                props["examples"]["maxItems"] = EXAMPLE_LIMIT.into();
            }
            if name == "edit" {
                props["changes"]["properties"] = edits.clone();
            }
            serde_json::from_value(json!({
                "name": format!("niten_{name}"),
                "description": spec["description"],
                "inputSchema": {
                    "type": "object", "properties": props,
                    "required": spec["required"], "additionalProperties": false
                },
                "annotations": {"readOnlyHint": true, "openWorldHint": false}
            }))
            .expect("embedded MCP tool descriptor")
        })
        .collect()
});

fn describe() -> Value {
    json!({
        "fhirVersion": "4.0.1", "fhirVersions": ["4.0.1","5.0.0","6.0.0-ballot5"],
        "transport": "stdio", "offline": true, "writes": false, "inputLimit": INPUT_LIMIT,
        "projectLimits": {
            "profiles": PROFILE_LIMIT, "examples": EXAMPLE_LIMIT,
            "timeoutMs": PROJECT_TIMEOUT.as_millis(), "workerTimeoutMs": WORKER_TIMEOUT.as_millis()
        },
        "tools": &*TOOLS
    })
}

fn export(args: &Value, sd: &Value, version: &str, deadline: Instant) -> Result<Value, Error> {
    let w = &args["workspace"];
    let profiles = list(&w["profiles"]);
    let format = text(&args["format"]);
    let mut response = json!({"format":format});
    let content = match format {
        "sd" => crate::snapshot::ordered(sd, profiles),
        "snapshot" => crate::snapshot::expand_pinned(
            &crate::snapshot::ordered(sd, profiles),
            profiles,
            &w["dependencies"],
        )?,
        "fsh" => {
            let mut context = profiles.to_vec();
            let url = text(&sd["url"]);
            if let Some(target) = context.iter_mut().find(|p| p["url"] == url) {
                *target = crate::snapshot::ordered(sd, profiles);
            }
            let mut generated = crate::writer::generate(&context, &w["dependencies"], Some(url))?;
            response["issues"] = generated["issues"].take();
            response["verified"] = false.into();
            generated["text"].take()
        }
        "fhirschema" => {
            let mut request = args.clone();
            request["examples"] = json!([]);
            validation::run("validate", &request, version, deadline)?["schema"].take()
        }
        _ => return Err("Choose sd, fsh, fhirschema or snapshot.".into()),
    };
    response["content"] = content;
    Ok(response)
}

fn run(command: &str, args: &Value) -> Result<Value, Error> {
    let tool = TOOLS
        .iter()
        .find(|t| t.name.strip_prefix("niten_") == Some(command))
        .ok_or_else(|| Error::new("unknown_command", "Unknown command. Use describe."))?;
    let schema = &tool.input_schema;
    if !args.as_object().is_some_and(|o| {
        list(&schema["required"])
            .iter()
            .all(|k| o.contains_key(text(k)))
            && o.keys().all(|k| schema["properties"].get(k).is_some())
    }) {
        return Err(format!("Unexpected or missing arguments for {command}.").into());
    }
    if command == "describe" {
        return Ok(describe());
    }
    let deadline = Instant::now() + PROJECT_TIMEOUT;
    let w = &args["workspace"];
    let profiles = list(&w["profiles"]);
    if command == "check-project" && profiles.len() > PROFILE_LIMIT {
        return Err(Error::new(
            "project_limit",
            "Too many project profiles. See describe.",
        ));
    }
    if command == "package" {
        return Ok(crate::guide::export(args)?);
    }
    let version = workspace::validate(w)?;
    if let Some(other) = args.get("other")
        && workspace::validate(other)? != version
    {
        return Err("Compare workspaces from the same FHIR release.".into());
    }
    let url = &args["url"];
    if command == "compare" {
        let canonical = text(url);
        if !regex::Regex::new(r"^https?://[^\s|#]+$")
            .unwrap()
            .is_match(canonical)
        {
            return Err("Select an unversioned profile URL.".into());
        }
        if selected(w, url).is_err() && selected(&args["other"], url).is_err() {
            return Err(Error::new("not_found", "Profile URL not found."));
        }
        if args.get("examplesFrom").is_some_and(|v| !v.is_string()) {
            return Err("Choose before, after or both example sets.".into());
        }
        return Ok(crate::review::compare_workspaces(args, version, deadline)?);
    }
    let source = revision(w);
    let mut result = json!({"fhirVersion":version,"revision":source});
    let data = match command {
        "list" => {
            let summaries = profiles
                .iter()
                .map(|sd| {
                    let mut item = package_info(w, sd);
                    for key in ["name", "url", "type", "baseDefinition"] {
                        item[key] = sd[key].clone();
                    }
                    item["rules"] = list(&sd["differential"]["element"]).len().into();
                    item["samples"] = list(&w["samples"][text(&sd["url"])]).len().into();
                    item
                })
                .collect::<Vec<_>>();
            json!({"profiles":summaries,"terminologyCount":list(&w["terminology"]).len()})
        }
        "translate" => workspace::translate(args)?,
        "check-project" | "expand" => validation::run(command, args, version, deadline)?,
        _ => {
            let sd = selected(w, url)?;
            result["url"] = url.clone();
            result
                .as_object_mut()
                .unwrap()
                .append(package_info(w, sd).as_object_mut().unwrap());
            match command {
                "export" => export(args, sd, version, deadline)?,
                "validate" => validation::run(command, args, version, deadline)?,
                _ => edit::run(command, args, sd, &source)?,
            }
        }
    };
    if let Value::Object(fields) = data {
        result.as_object_mut().unwrap().extend(fields);
    }
    Ok(result)
}

fn request(command: &str, reader: impl Read) -> Result<Value, Error> {
    if command == "describe" {
        return Ok(describe());
    }
    let mut bytes = Vec::new();
    reader
        .take((INPUT_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read stdin.")?;
    if bytes.len() > INPUT_LIMIT {
        return Err(Error::new("input_too_large", "Input exceeds 8 MiB."));
    }
    let args = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
        .map_err(|_| Error::new("parse_error", "Expected UTF-8 JSON."))?;
    run(command, &args)
}

pub fn cli(command: &str) {
    let result = if std::env::args_os().len() != 2 {
        Err("Supply JSON on stdin. File arguments are not supported.".into())
    } else {
        request(command, io::stdin().lock())
    };
    let (value, code) = match result {
        Ok(v) if command == "check-project" && v["ok"] != true => (v, 2),
        Ok(v) => (v, 0),
        Err(e) => (e.response(), 1),
    };
    let mut out = io::stdout().lock();
    if writeln!(out, "{value}").and_then(|_| out.flush()).is_err() {
        std::process::exit(1)
    }
    if code != 0 {
        std::process::exit(code)
    }
}
