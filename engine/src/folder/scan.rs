//! Inspect only the selected guide's source tree. Do not read generated
//! resources, project scripts, unrelated files or paths supplied by the YAML.
use maki_core::{
    config::{DependencyVersion, SushiConfiguration},
    cst::{FshSyntaxKind as Kind, lex_with_trivia},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    io::{self, Read},
    path::Path,
};

const MIB: usize = 1024 * 1024;
const MAX_FILES: usize = 4096;
const MAX_FSH: usize = 500_000;
const INVALID_PATH: &str =
    "Use ordinary files and folders without symbolic links in the guide inputs.";

#[derive(Eq, PartialEq)]
enum Entry {
    Folder,
    File,
}

#[cfg(unix)]
pub(crate) fn anchored_dir(path: &Path) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    use std::path::Component;
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::DIRECTORY;
    let mut components = path.components();
    if components.next() != Some(Component::RootDir) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut dir = open("/", flags, Mode::empty())?;
    for part in components {
        let Component::Normal(name) = part else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        dir = openat(dir, name, flags, Mode::empty())?;
    }
    Ok(dir.into())
}

// Open one component at a time, anchored at an open directory. In particular,
// swapping an input subfolder for a symlink cannot redirect subsequent reads.
#[cfg(unix)]
mod local {
    use super::*;
    use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, openat, statat};
    pub(super) type Folder = File;

    pub(super) fn directory(parent: Option<&Folder>, path: &Path) -> io::Result<Folder> {
        let Some(parent) = parent else {
            return anchored_dir(path);
        };
        let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::DIRECTORY;
        Ok(openat(parent, path, flags, Mode::empty())?.into())
    }
    pub(super) fn entries(parent: &Folder) -> Result<Vec<String>, String> {
        let dir = Dir::read_from(parent).map_err(|_| INVALID_PATH)?;
        dir.take(MAX_FILES + 1)
            .map(|item| {
                item.map_err(|_| INVALID_PATH)?
                    .file_name()
                    .to_str()
                    .map(str::to_owned)
                    .map_err(|_| "Use UTF-8 file names in the guide.".into())
            })
            .collect()
    }
    pub(super) fn kind(parent: &Folder, name: &str) -> Result<Option<Entry>, String> {
        let stat = match statat(parent, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => stat,
            Err(rustix::io::Errno::NOENT) => return Ok(None),
            Err(_) => return Err(INVALID_PATH.into()),
        };
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => Ok(Some(Entry::Folder)),
            FileType::RegularFile if stat.st_nlink == 1 => Ok(Some(Entry::File)),
            _ => Err(format!("{INVALID_PATH} Check {name}.")),
        }
    }
    pub(super) fn open(parent: &Folder, name: &str) -> io::Result<File> {
        use std::os::unix::fs::MetadataExt;
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
        let file: File = openat(parent, name, flags, Mode::empty())?.into();
        if file.metadata()?.nlink() != 1 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(file)
    }
}

#[cfg(windows)]
mod local {
    use super::*;
    use std::{
        fs,
        os::windows::fs::{MetadataExt, OpenOptionsExt},
        path::PathBuf,
    };
    pub(super) struct Folder {
        path: PathBuf,
        _guard: File,
    }
    const REPARSE: u32 = 0x400;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;

    pub(super) fn directory(parent: Option<&Folder>, path: &Path) -> io::Result<Folder> {
        const BACKUP_SEMANTICS: u32 = 0x0200_0000;
        const READ_ATTRIBUTES: u32 = 0x80;
        const SHARE_READ_WRITE: u32 = 0x3;
        let path = parent.map_or_else(|| path.to_owned(), |p| p.path.join(path));
        // Keep each directory open without FILE_SHARE_DELETE during descent.
        let guard = fs::OpenOptions::new()
            .access_mode(READ_ATTRIBUTES)
            .share_mode(SHARE_READ_WRITE)
            .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
            .open(&path)?;
        let info = guard.metadata()?;
        if !info.is_dir() || info.file_attributes() & REPARSE != 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Folder {
            path,
            _guard: guard,
        })
    }
    pub(super) fn entries(parent: &Folder) -> Result<Vec<String>, String> {
        fs::read_dir(&parent.path)
            .map_err(|_| INVALID_PATH)?
            .take(MAX_FILES + 1)
            .map(|entry| {
                entry
                    .map_err(|_| INVALID_PATH)?
                    .file_name()
                    .into_string()
                    .map_err(|_| "Use UTF-8 file names in the guide.".into())
            })
            .collect()
    }
    pub(super) fn kind(parent: &Folder, name: &str) -> Result<Option<Entry>, String> {
        match parent.path.join(name).symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Ok(m) if m.file_attributes() & REPARSE == 0 && m.is_file() => Ok(Some(Entry::File)),
            Ok(m) if m.file_attributes() & REPARSE == 0 && m.is_dir() => Ok(Some(Entry::Folder)),
            _ => Err(format!("{INVALID_PATH} Check {name}.")),
        }
    }
    pub(super) fn open(parent: &Folder, name: &str) -> io::Result<File> {
        let file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(OPEN_REPARSE_POINT)
            .open(parent.path.join(name))?;
        if file.metadata()?.file_attributes() & REPARSE != 0
            || winapi_util::file::information(&file)?.number_of_links() != 1
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(file)
    }
}
use local::{Folder, directory, kind};

fn configuration(bytes: &[u8], path: &str) -> Result<SushiConfiguration, String> {
    let invalid = |err: yaml_serde::Error| {
        let location = err
            .location()
            .map(|l| format!(" at line {}", l.line()))
            .unwrap_or_default();
        format!(
            "Check {path}{location}. Provide a canonical URL, a FHIR version and valid dependencies."
        )
    };
    // Let Maki handle both release and dependency forms. Fields used only by
    // publishing tools (custom pages, groups, menu) should not block inspection.
    let mut value: yaml_serde::Value = yaml_serde::from_slice(bytes).map_err(invalid)?;
    let map = value
        .as_mapping_mut()
        .ok_or_else(|| format!("Expected guide settings in {path}."))?;
    map.retain(|key, _| {
        matches!(
            key.as_str(),
            Some(
                "canonical"
                    | "id"
                    | "packageId"
                    | "name"
                    | "title"
                    | "version"
                    | "fhirVersion"
                    | "dependencies"
            )
        )
    });
    let config: SushiConfiguration = yaml_serde::from_value(value).map_err(invalid)?;
    let url = &config.canonical;
    if url.contains(['|', '#', '?'])
        || url.chars().any(char::is_whitespace)
        || !reqwest::Url::parse(url).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.host().is_some()
                && u.username().is_empty()
                && u.password().is_none()
        })
    {
        return Err(format!(
            "Enter an HTTP or HTTPS canonical base URL in {path}."
        ));
    }
    if config.fhir_version.len() != 1 || config.fhir_version[0].trim().is_empty() {
        return Err(format!("Choose a single FHIR version in {path}."));
    }
    Ok(config)
}

// Maki's lexer preserves line positions and distinguishes comments and
// multiline strings from headers. Compilation supplies syntax diagnostics.
fn definitions(source: &str) -> Vec<Value> {
    let (tokens, _) = lex_with_trivia(source.trim_start_matches('\u{feff}'));
    let mut plain = String::with_capacity(source.len());
    for token in tokens {
        if matches!(
            token.kind,
            Kind::CommentLine | Kind::CommentBlock | Kind::String
        ) {
            plain.push(' ');
            plain.extend(token.text.chars().filter(|&c| c == '\n'));
        } else {
            plain.push_str(&token.text)
        }
    }
    let mut definitions: Vec<Value> = plain
        .lines()
        .enumerate()
        .filter_map(|(line, raw)| {
            let (header, tail) = raw.trim().split_once(':')?;
            let kind = header.trim_end();
            if !matches!(
                kind,
                "Profile"
                    | "Extension"
                    | "RuleSet"
                    | "Alias"
                    | "ValueSet"
                    | "CodeSystem"
                    | "Invariant"
                    | "Instance"
                    | "Mapping"
                    | "Logical"
                    | "Resource"
            ) {
                return None;
            }
            let name = tail
                .trim_start()
                .split(|c: char| c.is_whitespace() || matches!(c, '(' | '='))
                .next()?;
            (!name.is_empty()).then(|| json!({"name":name,"kind":kind,"line":line+1}))
        })
        .collect();
    // Link only explicit top-level bounds, flags and simple RuleSet inserts.
    // These hints are for navigation. Write ownership is independently probed.
    let mut at = 0;
    for (i, raw) in plain.lines().enumerate() {
        if definitions.get(at).is_some_and(|d| d["line"] == i + 1) {
            at += 1;
            continue;
        }
        if at == 0 || !raw.starts_with("* ") {
            continue;
        }
        let mut words = raw[2..].split_whitespace();
        let (Some(first), Some(second)) = (words.next(), words.next()) else {
            continue;
        };
        let (kind, path) = if first == "insert" && words.next().is_none() && !second.contains('(') {
            ("inserts", second)
        } else if second == "MS" || second.contains("..") {
            ("rules", first)
        } else {
            continue;
        };
        let entries = &mut definitions[at - 1][kind];
        if entries.is_null() {
            *entries = json!([]);
        }
        entries
            .as_array_mut()
            .unwrap()
            .push(json!({"path":path,"line":i+1}));
    }
    definitions
}

#[derive(Default)]
struct Inventory {
    files: Vec<Value>,
    resources: Vec<Value>,
    pages: Vec<Value>,
    notes: Vec<String>,
    digest: Sha256,
    entries: usize,
    size: usize,
    units: usize,
    names: HashSet<String>,
}
impl Inventory {
    fn read(
        &mut self,
        dir: &Folder,
        name: &str,
        path: &str,
        limit: usize,
    ) -> Result<Vec<u8>, String> {
        let file = local::open(dir, name)
            .map_err(|_| format!("Cannot read {path}. Check access and reopen the folder."))?;
        let limit = limit.min(64 * MIB - self.size);
        if !file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= limit as u64)
        {
            return Err(format!(
                "Cannot read {path}. Use regular input files up to 16 MiB each, 64 MiB in all and a configuration up to 1 MiB."
            ));
        }
        let mut bytes = vec![];
        file.take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| format!("Cannot read {path}."))?;
        if bytes.len() > limit {
            return Err(format!("The guide changed during reading. Reopen {path}."));
        }
        self.size += bytes.len();
        if !path.starts_with("input/fsh/") {
            record(&mut self.digest, path, &bytes)
        }
        Ok(bytes)
    }

    fn source(&mut self, leaf: &str, path: &str, bytes: Vec<u8>) -> Result<(), String> {
        let text = String::from_utf8(bytes)
            .map_err(|_| format!("Save {path} as UTF-8 and open the guide again."))?;
        self.units += text.encode_utf16().count();
        if self.units > MAX_FSH || self.files.len() >= 100 {
            return Err(
                "This guide exceeds Niten’s limit of 100 FSH files and 500,000 characters.".into(),
            );
        }
        // Compiler names are flat. Keep the real relative path for all UI and disk operations.
        let mut name = leaf.to_owned();
        let mut suffix = 0;
        while !(5..=244).contains(&name.encode_utf16().count())
            || !self.names.insert(name.to_lowercase())
        {
            suffix += 1;
            name = format!("source-{}-{suffix}.fsh", self.files.len() + 1);
        }
        let hash = hex(&Sha256::digest(text.as_bytes()));
        self.files.push(json!({"path":path,"name":name,"sha256":hash,"definitions":definitions(&text),"text":text}));
        Ok(())
    }

    fn resource(&mut self, path: &str, bytes: &[u8]) {
        let Ok(resource) =
            serde_json::from_slice::<Value>(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        else {
            self.notes
                .push(format!("Could not read {path} as FHIR JSON."));
            return;
        };
        let Some(ty) = resource["resourceType"].as_str() else {
            self.notes.push(format!("No FHIR resource type in {path}."));
            return;
        };
        let example = path.starts_with("input/examples/")
            || !matches!(
                ty,
                "StructureDefinition"
                    | "ImplementationGuide"
                    | "ValueSet"
                    | "CodeSystem"
                    | "ConceptMap"
                    | "SearchParameter"
                    | "StructureMap"
                    | "OperationDefinition"
                    | "CapabilityStatement"
                    | "NamingSystem"
                    | "Questionnaire"
                    | "Library"
                    | "CompartmentDefinition"
            );
        let mut item = json!({"path":path,"resourceType":ty,"id":resource["id"].as_str().unwrap_or(""),"example":example});
        if !example {
            for key in ["name", "url"] {
                if let Some(v) = resource[key].as_str() {
                    item[key] = json!(v);
                }
            }
        }
        self.resources.push(item)
    }

    fn walk(&mut self, dir: &Folder, prefix: &str, area: &str, depth: usize) -> Result<(), String> {
        if depth > 16 {
            return Err(format!("Too many nested folders under {prefix}."));
        }
        let mut names = local::entries(dir)?;
        self.entries += names.len();
        if self.entries > MAX_FILES {
            return Err("This guide has more than 4,096 input entries.".into());
        }
        names.sort();
        for name in names {
            if name.starts_with('.') {
                continue;
            }
            if name.contains([':', '\\', '/']) || name.chars().any(char::is_control) {
                return Err(format!("Unsupported file name under {prefix}."));
            }
            let path = format!("{prefix}/{name}");
            match kind(dir, &name)? {
                Some(Entry::Folder) => {
                    let child = directory(Some(dir), Path::new(&name)).map_err(|_| INVALID_PATH)?;
                    self.walk(&child, &path, area, depth + 1)?;
                }
                Some(Entry::File) => {
                    let extension = name
                        .rsplit_once('.')
                        .map(|(_, ext)| ext.to_ascii_lowercase())
                        .unwrap_or_default();
                    match (area, extension.as_str()) {
                        ("fsh", "fsh") => {
                            let bytes = self.read(dir, &name, &path, MAX_FSH * 3)?;
                            self.source(&name, &path, bytes)?;
                        }
                        ("fsh", _) => {}
                        (
                            "pages" | "pagecontent" | "intro-notes",
                            "md" | "markdown" | "xml" | "xhtml" | "html",
                        ) => {
                            let bytes = self.read(dir, &name, &path, 16 * MIB)?;
                            let mut item = json!({"path":path});
                            if let Ok(text) = std::str::from_utf8(&bytes)
                                && let Some(title) = text.lines().find_map(|line| {
                                    line.trim_start_matches('\u{feff}').strip_prefix("# ")
                                })
                            {
                                item["title"] =
                                    json!(title.trim().chars().take(160).collect::<String>());
                            }
                            self.pages.push(item);
                        }
                        (_, "json") => {
                            let bytes = self.read(dir, &name, &path, 16 * MIB)?;
                            self.resource(&path, &bytes);
                        }
                        _ => {}
                    }
                }
                None => return Err(format!("Could not find {path}. Reopen the guide folder.")),
            }
        }
        Ok(())
    }
}

pub(super) fn scan(root: &Path) -> Result<Value, String> {
    let dir = directory(None, root)
        .map_err(|_| "Choose a readable guide folder without symbolic links.")?;
    let config = match (
        kind(&dir, "sushi-config.yaml")?,
        kind(&dir, "sushi-config.yml")?,
    ) {
        (Some(Entry::File), None) => "sushi-config.yaml",
        (None, Some(Entry::File)) => "sushi-config.yml",
        (None, None) => {
            return Err(
                "Choose the guide folder containing sushi-config.yaml or sushi-config.yml.".into(),
            );
        }
        _ => {
            return Err(
                "Keep one SUSHI configuration file at the root of the guide folder.".into(),
            );
        }
    };
    let mut inv = Inventory::default();
    let cfg = configuration(&inv.read(&dir, config, config, MIB)?, config)?;
    if kind(&dir, "input")? == Some(Entry::Folder) {
        let input = directory(Some(&dir), Path::new("input")).map_err(|_| INVALID_PATH)?;
        for area in [
            "fsh",
            "resources",
            "examples",
            "profiles",
            "extensions",
            "vocabulary",
            "capabilities",
            "models",
            "operations",
            "searchparameters",
            "structuremaps",
            "pagecontent",
            "pages",
            "intro-notes",
        ] {
            if kind(&input, area)? == Some(Entry::Folder) {
                let child = directory(Some(&input), Path::new(area)).map_err(|_| INVALID_PATH)?;
                inv.walk(&child, &format!("input/{area}"), area, 1)?;
            }
        }
    }
    if inv.files.is_empty() {
        inv.notes.push(
            "No FSH files found in input/fsh. You can still review the guide contents.".into(),
        );
    }
    let mut dependencies: Vec<_> = cfg
        .dependencies
        .unwrap_or_default()
        .into_iter()
        .map(|(name, spec)| {
            let version = match spec {
                DependencyVersion::Simple(v) | DependencyVersion::Complex { version: v, .. } => v,
            };
            json!({"name":name,"version":version})
        })
        .collect();
    dependencies.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    let name = cfg.name.unwrap_or_else(|| {
        root.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    let title = cfg.title.unwrap_or_else(|| name.clone());
    let mut report = json!({
        "name":name,"title":title,"canonical":cfg.canonical,"fhirVersion":cfg.fhir_version[0],
        "version":cfg.version.unwrap_or_default(),"packageId":cfg.package_id.or(cfg.id).unwrap_or_default(),
        "config":config,"inventorySha256":hex(&inv.digest.finalize()),"dependencies":dependencies,
        "files":inv.files,"resources":inv.resources,"pages":inv.pages,"notes":inv.notes,
    });
    report["fingerprint"] = json!(fingerprint_after(&report, "", ""));
    Ok(report)
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// Length delimiters prevent distinct names/contents producing the same byte stream.
fn record(digest: &mut Sha256, path: &str, bytes: &[u8]) {
    for data in [path.as_bytes(), bytes] {
        digest.update((data.len() as u64).to_le_bytes());
        digest.update(data);
    }
}

pub(super) fn fingerprint_after(scan: &Value, path: &str, text: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(
        scan["inventorySha256"]
            .as_str()
            .unwrap_or_default()
            .as_bytes(),
    );
    let after = hex(&Sha256::digest(text.as_bytes()));
    for file in scan["files"].as_array().into_iter().flatten() {
        let key = file["path"].as_str().unwrap_or_default();
        let hash = if key == path {
            &after
        } else {
            file["sha256"].as_str().unwrap_or_default()
        };
        record(&mut digest, key, hash.as_bytes());
    }
    hex(&digest.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};
    const CONFIG: &str = "canonical: https://example.org/clinic\nfhirVersion: 4.0.1\n";
    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap().join("Clinic");
        fs::create_dir_all(root.join("input/fsh")).unwrap();
        fs::write(root.join("sushi-config.yaml"), CONFIG).unwrap();
        (home, root)
    }

    #[test]
    fn inventory_preserves_nested_sources_and_masks_example_contents() {
        let (_home, root) = fixture();
        fs::remove_file(root.join("sushi-config.yaml")).unwrap();
        fs::write(
            root.join("sushi-config.yml"),
            r#"
canonical: https://example.org/fhir
fhirVersion: [5.0.0]
title: Clinic guide
name: ClinicGuide
version: 1.1.1
id: org.example.clinic
dependencies:
  example.z: 2.1.0
  example.a:
    version: 1.0.0
    reason: local terms
pages:
  index.md:
    title: Index
"#,
        )
        .unwrap();
        for folder in [
            "input/fsh/local",
            "input/examples",
            "input/resources",
            "input/pagecontent",
            "fsh-generated/resources",
        ] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        let source = "\u{feff}// Profile: Hidden\r\nProfile: A\r\nParent: Patient\r\n";
        fs::write(root.join("input/fsh/a.fsh"), source).unwrap();
        fs::write(root.join("input/fsh/local/a.FSH"),"/*\nProfile: B\n*/\nExtension: Local\nDescription: \"\"\"\nProfile: Hidden\n\"\"\"\nRuleSet: Require(field)\n").unwrap();
        fs::write(
            root.join("input/examples/person.json"),
            r#"{"resourceType":"Patient","id":"sample","name":[{"family":"Private"}]}"#,
        )
        .unwrap();
        fs::write(root.join("input/resources/terms.json"),r#"{"resourceType":"ValueSet","name":"ClinicTerms","id":"clinic","url":"https://example.org/terms"}"#).unwrap();
        fs::write(
            root.join("input/pagecontent/index.md"),
            "# Welcome\nPage text",
        )
        .unwrap();
        fs::write(root.join("fsh-generated/resources/no.json"), "ignore").unwrap();
        let s = scan(&root).unwrap();
        assert_eq!(s["config"], "sushi-config.yml");
        assert_eq!(s["packageId"], "org.example.clinic");
        assert_eq!(s["fhirVersion"], "5.0.0");
        assert_eq!(s["title"], "Clinic guide");
        assert_eq!(
            s["dependencies"],
            json!([{"name":"example.a","version":"1.0.0"},{"name":"example.z","version":"2.1.0"}])
        );
        assert_eq!(s["files"][0]["text"], source);
        assert_eq!(
            s["files"][0]["definitions"],
            json!([{"kind":"Profile","name":"A","line":2}])
        );
        assert_eq!(
            s["files"][1]["definitions"],
            json!([{"kind":"Extension","name":"Local","line":4},{"kind":"RuleSet","name":"Require","line":8}])
        );
        assert_eq!(s["files"][1]["path"], "input/fsh/local/a.FSH");
        assert_ne!(s["files"][0]["name"], s["files"][1]["name"]);
        assert_eq!(s["resources"][0]["name"], "ClinicTerms");
        assert_eq!(s["resources"][1]["example"], true);
        assert_eq!(s["pages"][0]["title"], "Welcome");
        assert_eq!(s["notes"], json!([]));
        for private in ["Private", "Page text", "fsh-generated"] {
            assert!(!s.to_string().contains(private));
        }
    }

    #[test]
    fn line_hints_skip_comments_strings_and_nested_rules() {
        let rows = definitions(concat!(
            "Profile: Demo\nParent: Patient\n* insert Registered\n",
            "* birthDate 1..1 // checked\n* name\n  * family 1..1\n",
            "/*\n* active MS\n*/\nRuleSet: Registered\n* identifier MS"
        ));
        assert_eq!(rows[0]["rules"], json!([{"path":"birthDate","line":4}]));
        assert_eq!(rows[0]["inserts"], json!([{"path":"Registered","line":3}]));
        assert_eq!(rows[1]["rules"], json!([{"path":"identifier","line":11}]));
    }

    #[test]
    fn fingerprint_excludes_generated_files_and_detects_other_edits() {
        let (_home, root) = fixture();
        let path = "input/fsh/clinic.fsh";
        fs::write(root.join(path), "Profile: Old").unwrap();
        let before = scan(&root).unwrap();
        fs::write(root.join("README.md"), "unrelated").unwrap();
        assert_eq!(before, scan(&root).unwrap());
        let expected = fingerprint_after(&before, path, "Profile: New");
        assert_ne!(expected, before["fingerprint"]);
        fs::write(root.join(path), "Profile: New").unwrap();
        assert_eq!(expected, scan(&root).unwrap()["fingerprint"]);
        fs::write(
            root.join("input/fsh/other.fsh"),
            "Alias: $other = http://example.org",
        )
        .unwrap();
        let mut last = scan(&root).unwrap();
        assert_ne!(expected, last["fingerprint"]);
        for (path, text) in [
            ("input/pages/home.md", "# A"),
            ("input/pages/home.md", "# B"),
            ("input/resources/test.json", "{}"),
            ("input/resources/test.json", "{ }"),
            (
                "sushi-config.yaml",
                "canonical: https://example.org/other\nfhirVersion: 4.0.1\n",
            ),
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
            let next = scan(&root).unwrap();
            assert_ne!(next["fingerprint"], last["fingerprint"]);
            last = next;
        }
    }

    #[test]
    fn ambiguous_configuration_and_unsafe_sources_are_rejected() {
        let (_home, root) = fixture();
        assert!(scan(&root).unwrap()["files"].as_array().unwrap().is_empty());
        fs::write(root.join("sushi-config.yml"), CONFIG).unwrap();
        assert!(scan(&root).is_err());
        fs::remove_file(root.join("sushi-config.yml")).unwrap();
        fs::write(
            root.join("sushi-config.yaml"),
            "canonical: https://example.org\nfhirVersion: [4.0.1, 5.0.0]",
        )
        .unwrap();
        assert!(scan(&root).is_err());
        fs::write(root.join("sushi-config.yaml"), CONFIG).unwrap();
        let f = root.join("input/fsh/broken.fsh");
        fs::write(&f, [0xff, 0xfe]).unwrap();
        assert!(scan(&root).unwrap_err().contains("UTF-8"));
        fs::write(&f, " ".repeat(MAX_FSH + 1)).unwrap();
        assert!(scan(&root).unwrap_err().contains("500,000"));
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_and_hard_links_do_not_expose_other_files() {
        use std::os::unix::fs::symlink;
        let (_home, root) = fixture();
        let sibling = root.parent().unwrap().join("outside");
        fs::create_dir(&sibling).unwrap();
        let private = sibling.join("secret.fsh");
        fs::write(&private, "private").unwrap();
        let link = root.join("input/fsh/link.fsh");
        for target in [&sibling, &private] {
            symlink(target, &link).unwrap();
            assert!(scan(&root).is_err());
            fs::remove_file(&link).unwrap();
        }
        fs::hard_link(&private, &link).unwrap();
        assert!(scan(&root).is_err());
        fs::remove_file(&link).unwrap();
        let alias = sibling.join("alias");
        symlink(&root, &alias).unwrap();
        assert!(scan(&alias).is_err());
    }
}
