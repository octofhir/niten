//! A folder can only be granted by the native chooser or --project.
//! The browser never chooses a destination or supplies replacement bytes.
mod patch;
mod scan;
mod write;

use crate::desktop;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
    time::Duration,
};

const CLOSED: &str = "Choose this folder again to reconnect your draft.";
const STALE: &str = "The folder changed. Check the files and reload the folder before saving.";
const DRAFT: &str = "Your draft changed. Open the latest saved draft and review the changes again.";

pub fn root(path: &Path) -> Result<PathBuf, String> {
    if !path.is_dir() || path.is_symlink() || path.to_str().is_none() {
        return Err("Choose a local guide folder without a symbolic link.".into());
    }
    path.canonicalize().map_err(|e| e.to_string())
}

pub fn choose() {
    let path = rfd::FileDialog::new()
        .set_title("Choose the guide folder containing sushi-config.yaml")
        .pick_folder();
    println!(
        "{}",
        json!({"path":path.and_then(|p|p.into_os_string().into_string().ok())})
    );
}

type Shared = Arc<Mutex<Project>>;
pub struct Folders {
    startup: Option<PathBuf>,
    dialog: Mutex<()>,
    open: Mutex<HashMap<String, Shared>>,
}

pub struct Project {
    root: PathBuf,
    ticket: Option<Ticket>,
    undo: Option<Undo>,
}
struct Ticket {
    key: String,
    request: Value,
    hash: String,
}
struct Undo {
    path: String,
    text: String,
    fingerprint: String,
    previous: String,
}
fn hash(data: &[u8]) -> String {
    scan::hex(&Sha256::digest(data))
}

impl Folders {
    pub fn new(startup: Option<PathBuf>) -> Self {
        Self {
            startup,
            dialog: Mutex::new(()),
            open: Mutex::default(),
        }
    }
    pub fn project(&self, p: &Value) -> Result<Shared, String> {
        self.open
            .lock()
            .map_err(|_| CLOSED)?
            .get(p["project"].as_str().ok_or(CLOSED)?)
            .cloned()
            .ok_or(CLOSED.into())
    }
    pub fn handle(&self, action: &str, data: &Value) -> Result<Value, String> {
        let (id, shared) = if matches!(action, "choose" | "start") {
            let path = if action == "start" {
                self.startup.clone().ok_or(CLOSED)?
            } else {
                let _guard = self
                    .dialog
                    .try_lock()
                    .map_err(|_| "Finish choosing the other folder first.")?;
                let mut cmd = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
                cmd.arg("--choose-ig-folder");
                let result = desktop::execute(cmd, &[], Duration::from_secs(180), 65536)?;
                let Some(path) = result["path"].as_str() else {
                    return Ok(json!({"cancelled":true}));
                };
                root(Path::new(path))?
            };
            let id = hash(path.as_os_str().as_encoded_bytes());
            let shared = self
                .open
                .lock()
                .map_err(|_| CLOSED)?
                .entry(id.clone())
                .or_insert_with(|| {
                    Arc::new(Mutex::new(Project {
                        root: path,
                        ticket: None,
                        undo: None,
                    }))
                })
                .clone();
            (id, shared)
        } else {
            (
                data["project"].as_str().ok_or(CLOSED)?.to_owned(),
                self.project(data)?,
            )
        };
        let mut project = shared.lock().map_err(|_| CLOSED)?;
        let mut info = scan::scan(&project.root)?;
        match action {
            "choose" | "start" | "read" => {}
            "preview" => {
                project.ticket = None;
                let req = json!({"project":id,"fingerprint":data["fingerprint"],"url":data["url"],"revision":data["revision"]});
                let mut plan = plan(&info, &req)?;
                let mut bytes = [0u8; 32];
                getrandom::fill(&mut bytes).map_err(|_| "Could not start a review.")?;
                let key = hash(&bytes);
                project.ticket = Some(Ticket {
                    key: key.clone(),
                    request: req,
                    hash: plan_hash(&plan)?,
                });
                let obj = plan.as_object_mut().ok_or(DRAFT)?;
                obj.remove("text");
                obj.remove("compiled");
                plan["ticket"] = json!(key);
                return Ok(plan);
            }
            "apply" => {
                let ticket = project
                    .ticket
                    .take()
                    .filter(|t| data["ticket"] == t.key)
                    .ok_or("This review expired. Review your changes again.")?;
                let next = plan(&info, &ticket.request)?;
                if plan_hash(&next)? != ticket.hash {
                    return Err(DRAFT.into());
                }
                let path = next["file"].as_str().ok_or(DRAFT)?;
                let text = next["text"].as_str().ok_or(DRAFT)?;
                let original = source(&info, path)?;
                let updated = project.replace(&info, path, text)?;
                project.undo = Some(Undo {
                    path: path.to_owned(),
                    text: original.to_owned(),
                    fingerprint: updated["fingerprint"].as_str().ok_or(STALE)?.to_owned(),
                    previous: info["fingerprint"].as_str().ok_or(STALE)?.to_owned(),
                });
                info = updated;
                info["profiles"] = next["compiled"].clone();
            }
            "undo" => {
                let undo = project
                    .undo
                    .as_ref()
                    .ok_or("There is no file save to undo in this session.")?;
                if data["fingerprint"] != undo.fingerprint
                    || info["fingerprint"] != undo.fingerprint
                    || scan::fingerprint_after(&info, &undo.path, &undo.text) != undo.previous
                {
                    return Err(STALE.into());
                }
                // Only restore the exact project verified by Maki before the save.
                let mut before = info.clone();
                let file = before["files"]
                    .as_array_mut()
                    .and_then(|rows| rows.iter_mut().find(|f| f["path"] == undo.path))
                    .ok_or(STALE)?;
                file["text"] = json!(undo.text);
                let result = compile(&before)?;
                if result["profiles"].as_array().is_none_or(Vec::is_empty)
                    || ["diagnostics", "warnings"]
                        .iter()
                        .any(|&key| result[key].as_array().is_some_and(|v| !v.is_empty()))
                {
                    return Err("Maki could not verify the original files.".into());
                }
                info = project.replace(&info, &undo.path, &undo.text)?;
                info["profiles"] = result["profiles"].clone();
                project.undo = None;
                project.ticket = None;
            }
            _ => return Err("Unknown folder action.".into()),
        }
        info["project"] = json!(id);
        info["location"] = json!(project.root);
        info["writable"] = json!(cfg!(any(target_os = "linux", target_os = "macos")));
        if let Some(undo) = &project.undo
            && info["fingerprint"] == undo.fingerprint
        {
            info["undoFile"] = json!(undo.path);
        }
        if info["profiles"].is_null() && info["files"].as_array().is_some_and(|v| !v.is_empty()) {
            match compile(&info) {
                Ok(result) => {
                    for key in ["profiles", "diagnostics", "warnings", "needsCore"] {
                        if !result[key].is_null() {
                            info[key] = result[key].clone();
                        }
                    }
                }
                Err(message) => info["notes"].as_array_mut().unwrap().push(json!(message)),
            }
        }
        Ok(info)
    }
}

impl Project {
    fn replace(&self, info: &Value, path: &str, text: &str) -> Result<Value, String> {
        let expected = scan::fingerprint_after(info, path, text);
        if scan::scan(&self.root)?["fingerprint"] != info["fingerprint"] {
            return Err(STALE.into());
        }
        write::replace(&self.root, path, source(info, path)?, text)?;
        match scan::scan(&self.root) {
            Ok(report) if report["fingerprint"] == expected => Ok(report),
            _ => Err("The file was written, but the folder changed during the save. Check the files before continuing.".into()),
        }
    }
}

fn files(info: &Value) -> Result<&[Value], String> {
    info["files"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or(STALE.into())
}
fn source<'a>(info: &'a Value, path: &str) -> Result<&'a str, String> {
    files(info)?
        .iter()
        .find(|f| f["path"] == path)
        .and_then(|f| f["text"].as_str())
        .ok_or(STALE.into())
}
fn inputs(info: &Value) -> Result<Vec<Value>, String> {
    Ok(files(info)?
        .iter()
        .map(|f| json!({"name":f["name"],"text":f["text"]}))
        .collect())
}
fn compile(info: &Value) -> Result<Value, String> {
    let result = desktop::compile_fsh(
        &json!({"files":inputs(info)?,"canonical":info["canonical"],"fhirVersion":info["fhirVersion"]}),
    )?;
    if let Some(profiles) = result["profiles"].as_array() {
        crate::guide::validate_workspace(&json!({"niten":1,"profiles":profiles,"samples":{}}))?;
    }
    Ok(result)
}
fn plan_hash(plan: &Value) -> Result<String, String> {
    Ok(hash(
        &serde_json::to_vec(&json!([plan["file"], plan["text"], plan["changes"]]))
            .map_err(|e| e.to_string())?,
    ))
}
fn plan(info: &Value, req: &Value) -> Result<Value, String> {
    if req["fingerprint"] != info["fingerprint"] {
        return Err(STALE.into());
    }
    let snap = desktop::workspace(
        "read",
        &json!({"project":req["project"],"fhirVersion":info["fhirVersion"]}),
    )
    .map_err(|(_, e)| e)?;
    let w = &snap["workspace"];
    if snap["revision"] != req["revision"] || w["folderFingerprint"] != info["fingerprint"] {
        return Err(DRAFT.into());
    }
    let url = req["url"].as_str().ok_or(DRAFT)?;
    let originals = inputs(info)?;
    if !w["fshSources"].as_array().is_some_and(|groups| {
        groups.iter().any(|g| {
            g["canonical"] == info["canonical"]
                && g["files"].as_array() == Some(&originals)
                && g["urls"]
                    .as_array()
                    .is_some_and(|urls| urls.iter().any(|u| u == url))
        })
    }) {
        return Err(
            "This profile has no matching source in the folder. Use Export for this draft.".into(),
        );
    }
    let profile = w["profiles"]
        .as_array()
        .and_then(|rows| rows.iter().find(|p| p["url"] == url))
        .ok_or(DRAFT)?;
    patch::preview(
        files(info)?,
        info["canonical"].as_str().ok_or(STALE)?,
        info["fhirVersion"].as_str().ok_or(STALE)?,
        profile,
    )
}
