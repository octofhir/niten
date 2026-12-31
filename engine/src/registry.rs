//! Bounded downloads from two fixed registry endpoints. Never forward editor
//! data, accept redirects, or replace installed packages.
use crate::desktop::{cache, home, unpack, worker};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

const MIB: usize = 1024 * 1024;
static INSTALL: Mutex<()> = Mutex::new(());

fn package(version: &str) -> Result<Value, String> {
    let core: Value = serde_json::from_str(include_str!("../../scripts/fhir-core.json")).unwrap();
    core.get(version)
        .cloned()
        .ok_or_else(|| "Choose a supported FHIR release.".to_owned())
}
fn valid(s: &str) -> bool {
    s.len() <= 120
        && !s.ends_with('.')
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}
fn download(url: &str, limit: usize) -> Result<Vec<u8>, String> {
    let response = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?
        .get(url)
        .send()
        .map_err(|_| "Could not reach the FHIR registry. Check your connection.")?;
    if response.status().as_u16() == 404 {
        return Err("Package not found on packages2.fhir.org.".into());
    }
    if !response.status().is_success() {
        return Err(format!("Registry returned HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    response
        .take((limit * MIB + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "The download was interrupted.")?;
    if bytes.len() > limit * MIB {
        return Err(format!("Registry response exceeds {limit} MiB."));
    }
    Ok(bytes)
}
fn archive(name: &str, version: &str, integrity: &str, limit: usize) -> Result<Vec<u8>, String> {
    let data = download(
        &format!("https://packages-cdn.fhir.org/web/{name}-{version}.tgz"),
        limit,
    )?;
    if STANDARD.encode(Sha512::digest(&data)) != integrity {
        return Err("Package checksum mismatch. Nothing installed.".into());
    }
    Ok(data)
}
pub fn versions(input: &Value) -> Result<Value, String> {
    let release = input["fhirVersion"].as_str().unwrap_or_default();
    package(release)?;
    let name = input["name"]
        .as_str()
        .filter(|s| valid(s))
        .ok_or("Enter a package ID such as hl7.fhir.us.core.")?;
    let bytes = download(&format!("https://packages2.fhir.org/packages/{name}"), 4)?;
    let meta: Value = serde_json::from_slice(&bytes).map_err(|_| "Invalid registry response.")?;
    if meta["name"] != name {
        return Err("Registry package ID mismatch.".into());
    }
    let mut matches = vec![];
    for (version, row) in meta["versions"].as_object().into_iter().flatten() {
        if !valid(version)
            || row["version"] != version.as_str()
            || row["name"] != name
            || row["fhirVersion"] != release
        {
            continue;
        }
        let Some(hash) = row["dist"]["integrity"]
            .as_str()
            .and_then(|v| v.strip_prefix("sha512-"))
        else {
            continue;
        };
        if !STANDARD.decode(hash).is_ok_and(|b| b.len() == 64) {
            continue;
        }
        matches.push(json!({"version":version,"integrity":row["dist"]["integrity"],"date":row["date"].as_str().unwrap_or("").chars().take(10).collect::<String>()}));
    }
    matches.sort_by(|a, b| b["date"].as_str().cmp(&a["date"].as_str()));
    Ok(json!({"versions":matches}))
}

fn stage(root: &Path) -> Result<tempfile::TempDir, String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        let disk = rustix::fs::statvfs(root).map_err(|e| e.to_string())?;
        if disk.f_bavail.saturating_mul(disk.f_frsize) < 512 * 1024 * 1024 {
            return Err("Free at least 512 MiB before installing packages.".into());
        }
    }
    tempfile::Builder::new()
        .prefix(".install-")
        .tempdir_in(root)
        .map_err(|e| e.to_string())
}

pub fn install(input: &Value, uploaded: Option<&[u8]>) -> Result<Value, String> {
    let _guard = INSTALL
        .try_lock()
        .map_err(|_| "Another package installation is running.")?;
    let release = input["fhirVersion"].as_str().unwrap_or_default();
    package(release)?;
    let root = cache()?;
    let temp = stage(&root)?;
    let downloaded;
    let data = if let Some(data) = uploaded {
        data
    } else {
        let allowed = versions(input)?;
        if !allowed["versions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["version"] == input["version"] && v["integrity"] == input["integrity"])
        {
            return Err("Package version or digest changed. Look up the package again.".into());
        }
        downloaded = archive(
            input["name"].as_str().unwrap(),
            input["version"].as_str().unwrap(),
            input["integrity"]
                .as_str()
                .unwrap()
                .trim_start_matches("sha512-"),
            32,
        )?;
        &downloaded
    };
    let result = unpack(temp.path(), release, data)?;
    if let Some(error) = result["error"].as_str() {
        return Err(error.into());
    }
    let name = result["name"].as_str().unwrap_or_default();
    let version = result["version"].as_str().unwrap_or_default();
    if !valid(name)
        || !valid(version)
        || (uploaded.is_none() && (input["name"] != name || input["version"] != version))
    {
        return Err("Invalid or mismatched package manifest.".into());
    }
    let dest = root.join(format!("{name}#{version}"));
    let list = worker("packages", &json!({"action":"list","fhirVersion":release}))?;
    if dest.symlink_metadata().is_ok()
        || list["packages"].as_array().is_some_and(|rows| {
            rows.iter()
                .any(|p| p["name"] == name && p["version"] == version)
        })
    {
        return Err("Version already installed. Choose it from Installed package.".into());
    }
    fs::rename(temp.path(), dest).map_err(|e| e.to_string())?;
    Ok(result)
}

pub fn compiler_home(version: &str) -> Result<Option<PathBuf>, String> {
    let spec = package(version)?;
    let name = spec["name"].as_str().unwrap();
    Ok([home()?, cache()?.join(".fsh")].into_iter().find(|dir| {
        dir.join(format!(
            ".fhir/packages/{name}#{version}/package/package.json"
        ))
        .is_file()
    }))
}

pub fn prepare(input: &Value) -> Result<Value, String> {
    let _guard = INSTALL
        .try_lock()
        .map_err(|_| "Another package installation is running.")?;
    let version = input["fhirVersion"].as_str().unwrap_or_default();
    if compiler_home(version)?.is_some() {
        return Ok(json!({"ready":true}));
    }
    let spec = package(version)?;
    let name = spec["name"].as_str().unwrap();
    let root = cache()?.join(".fsh/.fhir/packages");
    let temporary = stage(&root)?;
    let bytes = archive(name, version, spec["sha512"].as_str().unwrap(), 64)?;
    let dir = temporary.path().join("package");
    fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let decoder = flate2::read::GzDecoder::new(bytes.as_slice());
    let mut archive = tar::Archive::new(decoder.take(768 * 1024 * 1024));
    let invalid = "Invalid FHIR core archive.";
    for entry in archive.entries().map_err(|_| invalid)? {
        let mut entry = entry.map_err(|_| invalid)?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path().map_err(|_| invalid)?;
        let Some(file) = path.strip_prefix("package").ok().and_then(Path::to_str) else {
            continue;
        };
        if !file.ends_with(".json") || file.contains(['/', '\\', ':']) || file.starts_with("..") {
            continue;
        }
        let mut output = fs::File::create_new(dir.join(file)).map_err(|e| e.to_string())?;
        io::copy(&mut entry, &mut output).map_err(|_| invalid)?;
    }
    let manifest: Value =
        serde_json::from_slice(&fs::read(dir.join("package.json")).map_err(|_| invalid)?)
            .map_err(|_| invalid)?;
    if manifest["name"] != name || manifest["version"] != version {
        return Err(invalid.into());
    }
    let dest = root.join(format!("{name}#{version}"));
    if dest.symlink_metadata().is_ok() {
        return Err("The FHIR package folder is already in use.".into());
    }
    fs::rename(temporary.path(), dest).map_err(|e| e.to_string())?;
    Ok(json!({"ready":true}))
}
