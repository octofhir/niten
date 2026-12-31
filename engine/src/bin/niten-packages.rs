//! Local IG browser. Package names and canonical URLs are lookup keys, never paths.
use octofhir_canonical_core::{
    config::StorageConfig,
    domain::{CanonicalWithVersion, PackageVersion},
    package::{IndexEntry, PackageIndex, PackageManifest},
    store::default_fhir_cache_root,
};
use serde::{Deserialize, Serialize, de::IgnoredAny};
use serde_json::{Value, json};
use std::{
    cell::OnceCell,
    collections::{BTreeMap, BTreeSet, VecDeque},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

const SD: &str = "StructureDefinition";
const HL7: &str = "http://hl7.org/fhir/StructureDefinition/";
const MAX_FILE: u64 = 16 * 1024 * 1024;
const MAX_TERMS: usize = 1024 * 1024;
type Warnings = BTreeSet<String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    action: String,
    fhir_version: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    query: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    #[serde(skip_serializing)]
    resource_type: String,
    url: String,
    name: String,
    #[serde(rename = "type")]
    type_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing)]
    kind: String,
    #[serde(skip_serializing)]
    derivation: String,
    #[serde(skip_serializing)]
    fhir_version: Option<String>,
    #[serde(skip_serializing)]
    differential: Option<IgnoredAny>,
}

fn file(dir: &Path, name: &str) -> Option<Vec<u8>> {
    if name.contains(['/', '\\', ':']) || name.starts_with("..") || !name.ends_with(".json") {
        return None;
    }
    let path = dir.join(name);
    let info = path.symlink_metadata().ok()?;
    if !info.is_file() || info.len() > MAX_FILE {
        return None;
    }
    let mut data = Vec::with_capacity(info.len() as usize);
    fs::File::open(path)
        .ok()?
        .take(MAX_FILE + 1)
        .read_to_end(&mut data)
        .ok()?;
    (data.len() as u64 <= MAX_FILE).then_some(data)
}

struct Package {
    manifest: PackageManifest,
    dir: PathBuf,
    index: OnceCell<Option<PackageIndex>>,
    fallback: [OnceCell<PackageIndex>; 4],
}

impl Package {
    fn open(dir: PathBuf, release: &str, core: &str) -> Option<Self> {
        if !dir.symlink_metadata().ok()?.is_dir() {
            return None;
        }
        // Canonical Core accepts fhirVersions, fhir-version-list and fhirVersion.
        let manifest: PackageManifest =
            serde_json::from_slice(&file(&dir, "package.json")?).ok()?;
        let compatible = match &manifest.fhir_versions {
            Some(versions) => versions.iter().any(|v| v == release),
            None => manifest
                .dependencies
                .get(core)
                .is_some_and(|v| v == release),
        };
        if !compatible || manifest.name.is_empty() || manifest.version.is_empty() {
            return None;
        }
        Some(Self {
            manifest,
            dir,
            index: OnceCell::new(),
            fallback: Default::default(),
        })
    }

    fn index(&self, kind: &str) -> &PackageIndex {
        if let Some(index) = self.index.get_or_init(|| {
            file(&self.dir, ".index.json").and_then(|data| serde_json::from_slice(&data).ok())
        }) {
            return index;
        }
        let slot = match kind {
            SD => 0,
            "ValueSet" => 1,
            "ImplementationGuide" => 3,
            _ => 2,
        };
        self.fallback[slot].get_or_init(|| {
            // Older FCM stores may have only the extracted JSON resources.
            let files = fs::read_dir(&self.dir)
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().into_string().ok()?;
                    if name.starts_with('.') || name == "package.json" {
                        return None;
                    }
                    if let Some((prefix, _)) = name.split_once('-')
                        && matches!(prefix, SD | "ValueSet" | "CodeSystem")
                        && prefix != kind
                    {
                        return None;
                    }
                    let info: IndexEntry = serde_json::from_slice(&file(&self.dir, &name)?).ok()?;
                    if info.resource_type.as_deref() != Some(kind) {
                        return None;
                    }
                    info.url.as_ref()?;
                    Some((name, info))
                })
                .collect();
            PackageIndex { files }
        })
    }

    fn search(&self, release: &str, query: &str) -> Value {
        let query = query.trim().to_lowercase();
        let mut warnings = Warnings::new();
        let mut profiles: Vec<Summary> = self
            .index(SD)
            .files
            .iter()
            .filter_map(|(name, entry)| {
                if entry.resource_type.as_deref() != Some(SD) {
                    return None;
                }
                // Deserialize just the searchable fields, skipping the snapshot.
                let Some(s) = file(&self.dir, name)
                    .and_then(|data| serde_json::from_slice::<Summary>(&data).ok())
                else {
                    warnings.insert(
                        "Some indexed definitions are unreadable or larger than 16 MiB."
                            .to_string(),
                    );
                    return None;
                };
                if s.resource_type != SD || Some(&s.url) != entry.url.as_ref() {
                    warnings.insert(
                        "Some indexed definitions do not match their metadata.".to_string(),
                    );
                    return None;
                }
                (s.derivation == "constraint"
                    && (s.kind == "resource" || s.type_name == "Extension")
                    && s.differential.is_some()
                    && s.fhir_version.as_deref().is_none_or(|v| v == release)
                    && [
                        &s.name,
                        &s.type_name,
                        &s.url,
                        s.title.as_deref().unwrap_or_default(),
                    ]
                    .iter()
                    .any(|text| text.to_lowercase().contains(&query)))
                .then_some(s)
            })
            .collect();
        profiles.sort_by(|a, b| (&a.name, &a.url, &a.version).cmp(&(&b.name, &b.url, &b.version)));
        json!({"profiles":profiles,"warnings":warnings})
    }

    fn find(&self, kind: &str, target: &CanonicalWithVersion) -> Result<Option<Value>, String> {
        let mut found = None;
        for (name, entry) in &self.index(kind).files {
            if entry.resource_type.as_deref() != Some(kind) {
                continue;
            }
            let Some(url) = &entry.url else { continue };
            if url != &target.canonical
                && CanonicalWithVersion::parse(url).canonical != target.canonical
            {
                continue;
            }
            let Some(resource) =
                file(&self.dir, name).and_then(|data| serde_json::from_slice::<Value>(&data).ok())
            else {
                return Err(format!(
                    "Cannot read {kind} {} from local package",
                    target.canonical
                ));
            };
            if resource["resourceType"] != kind || resource["url"] != *url {
                return Err(format!("Package index does not match {kind} {url}"));
            }
            // A package version is independent of a resource's business version.
            // An unversioned definition cannot satisfy a version-pinned canonical.
            if target
                .version
                .as_ref()
                .is_some_and(|v| resource["version"] != v.original)
            {
                continue;
            }
            if found.is_some() {
                return Err(format!("Ambiguous {kind} {url}. Select a version."));
            }
            found = Some(resource);
        }
        Ok(found)
    }
}

struct Catalog<'a> {
    release: &'a str,
    core: &'static str,
    packages: BTreeMap<(String, String), Package>,
}

impl<'a> Catalog<'a> {
    fn open(release: &'a str) -> Result<Self, String> {
        let core = match release {
            "4.0.1" => "hl7.fhir.r4.core",
            "5.0.0" => "hl7.fhir.r5.core",
            "6.0.0-ballot5" => "hl7.fhir.r6.core",
            _ => return Err(format!("Unsupported FHIR version: {release}")),
        };
        let mut packages = BTreeMap::new();
        let roots = [
            default_fhir_cache_root(),
            Some(StorageConfig::default().packages_dir),
            std::env::var_os("NITEN_PACKAGE_CACHE")
                .map(PathBuf::from)
                .or_else(|| std::env::home_dir().map(|h| h.join(".niten/packages"))),
        ];
        for root in roots.into_iter().flatten() {
            let Ok(entries) = fs::read_dir(root) else {
                continue;
            };
            let mut dirs: Vec<_> = entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|f| f.is_dir()))
                .map(|e| e.path())
                .collect();
            dirs.retain(|dir| {
                !dir.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(".install-")
            });
            dirs.sort();
            for dir in dirs {
                let Some(package) = Package::open(dir.join("package"), release, core) else {
                    continue;
                };
                let m = &package.manifest;
                packages
                    .entry((m.name.clone(), m.version.clone()))
                    .or_insert(package);
            }
        }
        Ok(Self {
            release,
            core,
            packages,
        })
    }

    fn list(&self) -> Value {
        let mut list: Vec<_> = self.packages.values().map(|p| &p.manifest).collect();
        list.sort_by(|a, b| {
            a.name.cmp(&b.name).then_with(|| {
                PackageVersion::parse(&b.version).cmp(&PackageVersion::parse(&a.version))
            })
        });
        let packages: Vec<_> = list
            .into_iter()
            .map(|m| {
                let mut row = json!({"name":m.name,"version":m.version});
                if let Some(title) = &m.title {
                    row["title"] = json!(title)
                }
                row
            })
            .collect();
        json!({"packages":packages})
    }

    // Local package first, then the exact dependency graph breadth first.
    // Never substitute another installed version for a missing dependency.
    fn scope<'b>(&'b self, package: &'b Package, warnings: &mut Warnings) -> Vec<&'b Package> {
        let mut seen = BTreeSet::new();
        let mut queue = VecDeque::from([package]);
        let mut packages = Vec::new();
        while let Some(p) = queue.pop_front() {
            let m = &p.manifest;
            if !seen.insert((&m.name, &m.version)) {
                continue;
            }
            packages.push(p);
            let mut dependencies: Vec<_> = m.dependencies.iter().collect();
            dependencies.sort();
            for (name, version) in dependencies {
                if name == self.core {
                    continue;
                }
                if let Some(dep) = self.packages.get(&(name.clone(), version.clone())) {
                    queue.push_back(dep)
                } else {
                    warnings.insert(format!(
                        "Missing dependency for FHIR {}: {name}#{version}",
                        self.release
                    ));
                }
            }
        }
        packages
    }

    fn parent<'b>(
        &'b self,
        owner: &'b Package,
        base: &str,
        warnings: &mut Warnings,
    ) -> Result<(&'b Package, Value), String> {
        let target = CanonicalWithVersion::parse(base);
        let core = self
            .packages
            .get(&(self.core.to_string(), self.release.to_string()));
        // Core constraints such as vitalsigns can also occur in the examples
        // package. Keep the actual owner to avoid duplicating an embedded SD.
        if target.canonical.starts_with(HL7)
            && let Some(core) = core
            && let Some(sd) = core.find(SD, &target)?
        {
            return Ok((core, sd));
        }
        for package in self.scope(owner, warnings) {
            if let Some(sd) = package.find(SD, &target)? {
                return Ok((package, sd));
            }
        }
        Err(format!(
            "Cannot resolve baseDefinition {base} in installed dependencies of {}#{}",
            owner.manifest.name, owner.manifest.version
        ))
    }

    fn resolve(&self, package: &Package, url: &str) -> Result<Value, String> {
        let target = CanonicalWithVersion::parse(url);
        let mut current = package
            .find(SD, &target)?
            .ok_or_else(|| format!("Profile not found in selected package: {url}"))?;
        let mut owner = package;
        let mut warnings = Warnings::new();
        let mut profiles = Vec::new();
        let mut core_urls = Vec::new();
        let mut dependencies = BTreeMap::new();
        let mut seen = BTreeSet::new();
        let type_name = current["type"]
            .as_str()
            .ok_or("Missing profile type")?
            .to_owned();
        let root = format!("{HL7}{type_name}");
        let scope = self.scope(package, &mut warnings);
        loop {
            let canonical = current["url"]
                .as_str()
                .ok_or("Missing profile URL")?
                .to_owned();
            if !seen.insert(canonical.clone()) || seen.len() > 64 {
                return Err(format!(
                    "Cyclic or excessively deep baseDefinition at {canonical}"
                ));
            }
            if current["type"] != type_name
                || current["derivation"] != "constraint"
                || (current["kind"] != "resource" && type_name != "Extension")
                || !current["differential"]["element"].is_array()
                || current
                    .get("fhirVersion")
                    .is_some_and(|v| v != self.release)
            {
                return Err(format!(
                    "Expected a FHIR {} resource or Extension constraint with a differential: {canonical}",
                    self.release
                ));
            }
            if current["version"].is_null() {
                warnings.insert(format!(
                    "No business version on {canonical}. Only the package version is pinned."
                ));
            }
            let core = owner.manifest.name == self.core;
            dependencies.insert(
                canonical.clone(),
                json!({"name":owner.manifest.name,"version":owner.manifest.version,"core":core}),
            );
            if core {
                core_urls.push(canonical)
            }
            let base = current["baseDefinition"]
                .as_str()
                .ok_or("Missing baseDefinition")?
                .to_owned();
            current
                .as_object_mut()
                .ok_or("Expected a StructureDefinition")?
                .remove("snapshot");
            current["fhirVersion"] = json!(self.release);
            profiles.push(current);
            if base == root || base == format!("{root}|{}", self.release) {
                break;
            }
            (owner, current) = self.parent(owner, &base, &mut warnings)?;
        }
        profiles.reverse();
        core_urls.reverse();
        let terminology = terminology(&scope, &profiles, &mut warnings);
        Ok(
            json!({"profiles":profiles,"coreUrls":core_urls,"dependencies":dependencies,"terminology":terminology,"warnings":warnings}),
        )
    }
}

fn terminology(scope: &[&Package], profiles: &[Value], warnings: &mut Warnings) -> Vec<Value> {
    let mut pending = VecDeque::new();
    for element in profiles
        .iter()
        .filter_map(|sd| sd["differential"]["element"].as_array())
        .flatten()
    {
        if let Some(url) = element["binding"]["valueSet"].as_str() {
            pending.push_back(("ValueSet", url.to_string(), None))
        }
    }
    let mut resources = Vec::new();
    let mut seen = BTreeSet::new();
    let mut bytes = 0;
    let mut included = BTreeMap::new();
    while let Some((kind, url, source)) = pending.pop_front() {
        if url.starts_with("http://hl7.org/fhir/ValueSet/") || !seen.insert((kind, url.clone())) {
            continue;
        }
        let target = CanonicalWithVersion::parse(&url);
        // Avoid scanning unrelated offline terminology archives for external
        // systems. Check the declaring package and matching namespaces.
        let Some((owner, value)) = scope
            .iter()
            .copied()
            .filter(|p| {
                kind == "ValueSet"
                    || source == Some(p.manifest.name.as_str())
                    || p.manifest
                        .canonical
                        .as_ref()
                        .is_some_and(|ns| target.canonical.starts_with(ns))
            })
            .find_map(|p| p.find(kind, &target).transpose().map(|value| (p, value)))
        else {
            warnings.insert(format!("{kind} unavailable locally: {url}"));
            continue;
        };
        let Ok(resource) = value else {
            warnings.insert(format!("Cannot read {kind} {url}"));
            continue;
        };
        let resource_id = (kind, target.canonical);
        if let Some(previous) = included.get(&resource_id) {
            if previous != &resource["version"] {
                warnings.insert(format!(
                    "Multiple versions of {kind} requested. Skipping {url}"
                ));
            }
            continue;
        }
        included.insert(resource_id, resource["version"].clone());
        bytes += resource.to_string().len();
        if bytes > MAX_TERMS {
            warnings.insert(
                "Linked terminology exceeds 1 MiB. Import additional resources separately.".into(),
            );
            break;
        }
        if kind == "ValueSet" {
            for key in ["include", "exclude"] {
                for clause in resource["compose"][key].as_array().into_iter().flatten() {
                    if let Some(system) = clause["system"].as_str() {
                        let id = match clause["version"].as_str() {
                            Some(v) => format!("{system}|{v}"),
                            None => system.to_string(),
                        };
                        pending.push_back(("CodeSystem", id, Some(owner.manifest.name.as_str())));
                    }
                    for imported in clause["valueSet"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                    {
                        pending.push_back(("ValueSet", imported.to_string(), None))
                    }
                }
            }
        } else if !resource["concept"].is_array() {
            continue;
        }
        resources.push(resource);
    }
    resources
}

fn run(request: Request) -> Result<Value, String> {
    let catalog = Catalog::open(&request.fhir_version)?;
    if request.action == "list" {
        return Ok(catalog.list());
    }
    let package = catalog
        .packages
        .get(&(request.name.clone(), request.version.clone()))
        .ok_or_else(|| {
            format!(
                "Package not installed for FHIR {}: {}#{}",
                request.fhir_version, request.name, request.version
            )
        })?;
    match request.action.as_str() {
        "search" => {
            let mut result = package.search(catalog.release, &request.query);
            let mut missing = BTreeSet::new();
            for owner in catalog.scope(package, &mut Warnings::new()) {
                for (name, version) in &owner.manifest.dependencies {
                    if name != catalog.core
                        && !catalog
                            .packages
                            .contains_key(&(name.clone(), version.clone()))
                    {
                        missing.insert((name, version));
                    }
                }
            }
            result["missing"] = Value::Array(
                missing
                    .into_iter()
                    .map(|(name, version)| json!({"name":name,"version":version}))
                    .collect(),
            );
            Ok(result)
        }
        "snapshot" if !request.url.is_empty() => {
            let mut resolved = catalog.resolve(package, &request.url)?;
            let target = CanonicalWithVersion::parse(&request.url);
            let sd = package
                .find(SD, &target)?
                .ok_or("Missing package profile")?;
            resolved["snapshot"] = sd["snapshot"].clone();
            Ok(resolved)
        }
        "resolve" if !request.url.is_empty() => catalog.resolve(package, &request.url),
        _ => Err("Expected list, search or resolve with a canonical URL".into()),
    }
}

// The parent process supplies an empty staging directory. No paths from the
// archive are extracted. Copy only direct, regular JSON files with fresh modes.
fn unpack(dir: &Path, release: &str) -> Result<Value, String> {
    use std::io::Write;
    let catalog = Catalog::open(release)?;
    let dest = dir.join("package");
    fs::create_dir(&dest).map_err(|_| "Cannot create package directory")?;
    let compressed = io::stdin().lock().take(32 * 1024 * 1024);
    let decoder = flate2::read::GzDecoder::new(compressed);
    let limit = 192 * 1024 * 1024;
    let mut archive = tar::Archive::new(decoder.take(limit));
    let invalid = "Invalid or oversized FHIR package archive";
    for (i, item) in archive.entries().map_err(|_| invalid)?.enumerate() {
        if i >= 25000 {
            return Err(invalid.into());
        }
        let mut entry = item.map_err(|_| invalid)?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path().map_err(|_| invalid)?;
        let Some(name) = path.strip_prefix("package").ok().and_then(Path::to_str) else {
            continue;
        };
        if !name.ends_with(".json")
            || name.contains(['/', '\\', ':'])
            || name.starts_with("..")
            || name.len() > 240
            || name.chars().any(char::is_control)
        {
            continue;
        }
        if entry.size() > MAX_FILE {
            return Err("A package JSON file exceeds 16 MiB".into());
        }
        let mut output = fs::File::create_new(dest.join(name))
            .map_err(|_| "Duplicate or unwritable package file")?;
        if io::copy(&mut entry, &mut output).map_err(|_| invalid)? != entry.size() {
            return Err(invalid.into());
        }
        output.flush().map_err(|_| invalid)?;
    }
    let mut stream = archive.into_inner();
    io::copy(&mut stream, &mut io::sink()).map_err(|_| invalid)?;
    if stream.limit() == 0 {
        return Err(invalid.into());
    }
    let pkg = Package::open(dest, release, catalog.core)
        .ok_or("Missing package.json or incompatible FHIR release")?;
    let m = &pkg.manifest;
    Ok(json!({"name":m.name,"version":m.version}))
}

pub(crate) fn main() {
    let mut args = std::env::args_os().skip(1).peekable();
    args.next_if(|arg| arg == "--worker-packages");
    let args: Vec<_> = args.collect();
    if args.len() == 1 && args[0] == "--pack" {
        if let Err(e) = pack() {
            eprintln!("{e}");
            std::process::exit(1)
        }
        return;
    }
    if args.len() == 3 && args[0] == "--unpack" {
        let response = unpack(Path::new(&args[1]), &args[2].to_string_lossy())
            .unwrap_or_else(|error| json!({"error":error}));
        println!("{response}");
        return;
    }
    let response = serde_json::from_reader(io::stdin().lock().take(65537))
        .map_err(|e| format!("Invalid package request: {e}"))
        .and_then(run)
        .unwrap_or_else(|error| json!({"error":error}));
    println!("{response}");
}

// Emit an in-memory, reproducible archive. The caller supplies JSON, never a
// filesystem path. Only the fixed example/ subdirectory is allowed.
fn pack() -> Result<(), String> {
    use std::io::Write;
    let files: BTreeMap<String, Value> =
        serde_json::from_reader(io::stdin().lock().take(64 * 1024 * 1024))
            .map_err(|_| "Invalid package or package larger than 64 MiB")?;
    let bytes = pack_files(files)?;
    io::stdout()
        .lock()
        .write_all(&bytes)
        .map_err(|_| "Cannot write archive".into())
}

pub(crate) fn pack_files(files: BTreeMap<String, Value>) -> Result<Vec<u8>, String> {
    if !files.contains_key("package.json")
        || !files.contains_key(".index.json")
        || files.len() > 25000
    {
        return Err("Invalid package manifest".into());
    }
    let enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    let mut archive = tar::Builder::new(enc);
    for (name, resource) in files {
        let leaf = name.strip_prefix("example/").unwrap_or(&name);
        if !leaf.ends_with(".json")
            || leaf.starts_with("..")
            || name.len() > 240
            || !leaf
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
        {
            return Err("Invalid package entry name".into());
        }
        let bytes = serde_json::to_vec(&resource).map_err(|_| "Invalid resource")?;
        if bytes.len() as u64 > MAX_FILE {
            return Err("Resource exceeds 16 MiB".into());
        }
        let mut header = tar::Header::new_gnu();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o644);
        header.set_mtime(0);
        header.set_cksum();
        archive
            .append_data(&mut header, format!("package/{name}"), bytes.as_slice())
            .map_err(|_| "Cannot pack resource")?;
    }
    let bytes = archive
        .into_inner()
        .and_then(|a| a.finish())
        .map_err(|_| "Cannot finish package")?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("Compressed package exceeds 32 MiB".into());
    }
    Ok(bytes)
}

// Limit offline guide verification to exact manifest pins. Never let an
// unrelated installed package satisfy a missing reference.
#[cfg(feature = "standalone")]
pub struct GuidePackages {
    pinned: BTreeMap<String, Package>,
}

#[cfg(feature = "standalone")]
impl GuidePackages {
    pub fn open(fhir: &str, pins: &Value) -> Result<Self, String> {
        let catalog = Catalog::open(fhir)?;
        let pinned = catalog
            .packages
            .into_iter()
            .filter(|((name, version), _)| pins[name] == *version)
            .map(|((name, _), pkg)| (name, pkg))
            .collect();
        Ok(Self { pinned })
    }

    pub fn installed(&self, name: &str) -> bool {
        self.pinned.contains_key(name)
    }

    // The package's canonical base and the ImplementationGuide.url are
    // different identifiers. Only a unique, matching guide can supply the URL.
    pub fn guide_url(&self, name: &str) -> Option<String> {
        let p = self.pinned.get(name)?;
        let mut guides = p
            .index("ImplementationGuide")
            .files
            .iter()
            .filter(|(_, e)| e.resource_type.as_deref() == Some("ImplementationGuide"))
            .filter_map(|(filename, e)| {
                let r: Value = serde_json::from_slice(&file(&p.dir, filename)?).ok()?;
                let url = r["url"].as_str()?;
                (r["resourceType"] == "ImplementationGuide"
                    && r["packageId"] == name
                    && r["version"] == p.manifest.version
                    && e.url.as_deref() == Some(url)
                    && (url.starts_with("http://") || url.starts_with("https://"))
                    && !url.contains(['|', '#'])
                    && !url.chars().any(char::is_whitespace))
                .then(|| url.to_owned())
            });
        let url = guides.next()?;
        guides.next().is_none().then_some(url)
    }

    pub fn resolve(&self, kind: &str, canonical: &str) -> Result<Option<Value>, String> {
        let target = CanonicalWithVersion::parse(canonical);
        let mut found = None;
        for pkg in self.pinned.values() {
            if let Some(resource) = pkg.find(kind, &target)? {
                if found.as_ref().is_some_and(|r| *r != resource) {
                    return Err(format!(
                        "Multiple dependencies supply different copies of {canonical}."
                    ));
                }
                found = Some(resource);
            }
        }
        Ok(found)
    }
}
