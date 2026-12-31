//! Local desktop storage. Schema and revision behavior are shared with storage.mjs.
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, TransactionBehavior, config::DbConfig, params,
};
use serde_json::{Value, json};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::{
    collections::HashSet,
    fs,
    io::ErrorKind,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const APPLICATION_ID: i64 = 0x4e49544e;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_REVISIONS: usize = 50;

type Problem = (String, String);
type StoreResult<T> = Result<T, Problem>;

fn problem(code: &str, message: &str) -> Problem {
    (code.to_owned(), message.to_owned())
}
fn store_error(_: impl std::fmt::Display) -> Problem {
    problem(
        "invalid_store",
        "Could not access the local workspace database.",
    )
}

fn check_file(path: &Path, protect: bool) -> StoreResult<bool> {
    let stat = match fs::symlink_metadata(path) {
        Ok(s) => s,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(store_error(e)),
    };
    let unsafe_file = || {
        problem(
            "unsafe_file",
            "The database and its sidecars must be regular, privately owned files.",
        )
    };
    if !stat.is_file() {
        return Err(unsafe_file());
    }
    #[cfg(unix)]
    {
        if stat.nlink() != 1 || stat.uid() != rustix::process::getuid().as_raw() {
            return Err(unsafe_file());
        }
        // Opening and closing a second descriptor could release POSIX locks
        // held by a live SQLite connection in this process.
        if protect && stat.mode() & 0o777 != 0o600 {
            fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(store_error)?;
        }
    }
    #[cfg(windows)]
    {
        let file = fs::File::open(path).map_err(store_error)?;
        if winapi_util::file::information(&file)
            .map_err(store_error)?
            .number_of_links()
            != 1
        {
            return Err(unsafe_file());
        }
    }
    #[cfg(not(unix))]
    let _ = protect;
    Ok(true)
}

fn open(path: &Path) -> StoreResult<Connection> {
    let name = path.to_string_lossy();
    if name.trim().is_empty() || name.contains('\0') {
        return Err(problem("invalid", "Expected a database filename."));
    }
    let path = std::path::absolute(path).map_err(store_error)?;
    let parent = path
        .parent()
        .ok_or_else(|| problem("invalid", "Expected a database filename."))?;
    let mut dirs = fs::DirBuilder::new();
    dirs.recursive(true);
    #[cfg(unix)]
    dirs.mode(0o700);
    dirs.create(parent).map_err(store_error)?;
    // NOFOLLOW should reject the file itself even when /tmp is a directory symlink.
    let path = parent.canonicalize().map_err(store_error)?.join(
        path.file_name()
            .ok_or_else(|| problem("invalid", "Expected a database filename."))?,
    );
    let sidecars = ["-wal", "-shm", "-journal"].map(|suffix| {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        name
    });
    for s in &sidecars {
        check_file(Path::new(s), false)?;
    }
    if !check_file(&path, false)? {
        let mut file = fs::OpenOptions::new();
        file.create_new(true).write(true);
        #[cfg(unix)]
        file.mode(0o600);
        if let Err(e) = file.open(&path)
            && (e.kind() != ErrorKind::AlreadyExists || !check_file(&path, false)?)
        {
            return Err(store_error(e));
        }
    }

    let mut db = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(store_error)?;
    db.busy_timeout(Duration::from_secs(5))
        .map_err(store_error)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(store_error)?;
    db.execute_batch(
        "PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL; PRAGMA temp_store = MEMORY;",
    )
    .map_err(store_error)?;
    migrate(&mut db)?;
    check_file(&path, true)?;
    for s in &sidecars {
        check_file(Path::new(s), true)?;
    }
    let mode: String = db
        .query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))
        .map_err(store_error)?;
    if mode != "wal" {
        return Err(problem(
            "invalid_store",
            "WAL mode is unavailable for this database.",
        ));
    }
    db.execute_batch("PRAGMA wal_autocheckpoint = 512; PRAGMA journal_size_limit = 4194304;")
        .map_err(store_error)?;
    Ok(db)
}

fn migrate(db: &mut Connection) -> StoreResult<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(store_error)?;
    let id: i64 = tx
        .query_row("PRAGMA application_id", [], |r| r.get(0))
        .map_err(store_error)?;
    let version: i64 = tx
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(store_error)?;
    let (count, revisions): (i64, i64) = tx
        .query_row(
            "SELECT count(*), count(*) FILTER (WHERE name='revisions' AND type='table')
         FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(store_error)?;
    if (id, version, count) == (0, 0, 0) {
        tx.execute_batch(&format!(
            "
            CREATE TABLE revisions (
              revision INTEGER PRIMARY KEY CHECK (revision > 0),
              updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
              workspace TEXT NOT NULL CHECK (json_valid(workspace)),
              profiles INTEGER GENERATED ALWAYS AS (json_array_length(workspace, '$.profiles'))
                STORED NOT NULL CHECK (profiles > 0),
              bytes INTEGER GENERATED ALWAYS AS (length(CAST(workspace AS BLOB)))
                STORED NOT NULL CHECK (bytes BETWEEN 1 AND {MAX_BYTES})
            ) STRICT;
            PRAGMA application_id = {APPLICATION_ID};
            PRAGMA user_version = 1;
        "
        ))
        .map_err(store_error)?;
    } else if (id, version, count, revisions) != (APPLICATION_ID, 1, 1, 1) {
        return Err(problem(
            "unsupported_schema",
            "Unrecognized Niten database or unsupported schema version.",
        ));
    }
    tx.commit().map_err(store_error)
}

fn valid_keys(v: &Value, allowed: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
}

// JavaScript limits string length in UTF-16 code units and trims a leading BOM.
fn nonempty(v: &Value) -> bool {
    v.as_str()
        .is_some_and(|s| !s.trim_matches(js_space).is_empty())
}
fn js_space(c: char) -> bool {
    c == '\u{feff}' || c.is_whitespace() && c != '\u{85}'
}
fn canonical(s: &str) -> bool {
    s.strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .is_some_and(|r| !r.is_empty() && !r.contains(['?', '#', '|']) && !r.contains(js_space))
}

pub(crate) fn valid_sources(groups: &Value) -> bool {
    let Some(groups) = groups.as_array() else {
        return false;
    };
    let mut urls = HashSet::new();
    for group in groups {
        if !group["canonical"].as_str().is_some_and(canonical) {
            return false;
        }
        let Some(list) = group["urls"].as_array() else {
            return false;
        };
        if list.is_empty()
            || !list
                .iter()
                .all(|v| v.as_str().is_some_and(|s| canonical(s) && urls.insert(s)))
        {
            return false;
        }
        let Some(files) = group["files"].as_array() else {
            return false;
        };
        if !(1..=100).contains(&files.len()) {
            return false;
        }
        let mut names = HashSet::new();
        let mut size = 0;
        for file in files {
            let (Some(name), Some(text)) = (file["name"].as_str(), file["text"].as_str()) else {
                return false;
            };
            if !(5..=244).contains(&name.encode_utf16().count())
                || name
                    .chars()
                    .any(|c| matches!(c, '/' | '\\' | ':') || c < ' ')
                || !name.to_ascii_lowercase().ends_with(".fsh")
                || !names.insert(name.to_lowercase())
            {
                return false;
            }
            size += text.encode_utf16().count();
        }
        if size > 500_000 || !files.iter().any(|f| nonempty(&f["text"])) {
            return false;
        }
    }
    true
}

fn numeric(s: &str) -> bool {
    !s.is_empty() && (s == "0" || !s.starts_with('0')) && s.bytes().all(|c| c.is_ascii_digit())
}
fn exact_version(value: &Value) -> bool {
    let Some(v) = value.as_str() else {
        return false;
    };
    let (version, tag) = v.split_once('-').map_or((v, None), |(v, t)| (v, Some(t)));
    v.len() <= 120
        && version.split('.').count() == 3
        && version.split('.').all(numeric)
        && tag.is_none_or(|s| {
            s.split('.').all(|part| {
                !part.is_empty()
                    && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    && (!part.bytes().all(|c| c.is_ascii_digit()) || numeric(part))
            })
        })
}

fn slug(s: &str, first_letter: bool) -> bool {
    s.as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_lowercase() || !first_letter && b.is_ascii_digit())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_pages(pages: &Value) -> bool {
    let Some(pages) = pages.as_array() else {
        return false;
    };
    if pages.len() > 100 {
        return false;
    }
    let mut seen = HashSet::new();
    let mut depth = 0;
    let mut size = 0;
    for (i, page) in pages.iter().enumerate() {
        let (Some(id), Some(title), Some(body), Some(d)) = (
            page["slug"].as_str(),
            page["title"].as_str(),
            page["body"].as_str(),
            integer(&page["depth"]),
        ) else {
            return false;
        };
        if !valid_keys(page, &["slug", "title", "depth", "body"])
            || !nonempty(&page["title"])
            || title.encode_utf16().count() > 160
            || title
                .bytes()
                .chain(body.bytes())
                .any(|b| b < 32 && !matches!(b, b'\t' | b'\n' | b'\r'))
            || id.len() > 54
            || !slug(id, true)
            || !seen.insert(id)
            || if i == 0 {
                id != "index" || d != 0
            } else {
                !(1..=5).contains(&d) || d > depth + 1
            }
        {
            return false;
        }
        depth = d;
        size += body.encode_utf16().count();
    }
    size <= 500_000
}

pub(crate) fn valid_guide(guide: &Value) -> bool {
    if !valid_keys(
        guide,
        &[
            "pages",
            "packageId",
            "version",
            "title",
            "publisher",
            "canonical",
            "terminology",
            "packages",
            "description",
        ],
    ) || guide.get("pages").is_some_and(|pages| !valid_pages(pages))
        || ["description", "publisher"]
            .into_iter()
            .any(|k| guide.get(k).is_some_and(|v| !v.is_string()))
        || !nonempty(&guide["title"])
        || !exact_version(&guide["version"])
    {
        return false;
    }
    let (Some(id), Some(url)) = (guide["packageId"].as_str(), guide["canonical"].as_str()) else {
        return false;
    };
    if id.len() > 64
        || !id.contains('.')
        || !id.split('.').enumerate().all(|(i, s)| slug(s, i == 0))
        || !canonical(url)
        || !reqwest::Url::parse(url)
            .is_ok_and(|u| u.username().is_empty() && u.password().is_none())
    {
        return false;
    }
    if let Some(terms) = guide.get("terminology") {
        let mut keys = HashSet::new();
        if !terms
            .as_array()
            .is_some_and(|a| a.iter().all(|t| nonempty(t) && keys.insert(t.as_str())))
        {
            return false;
        }
    }
    guide.get("packages").is_none_or(|v| {
        v.as_object().is_some_and(|pins| {
            pins.iter().all(|(name, version)| {
                name != id
                    && name.len() <= 120
                    && name
                        .as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_alphanumeric)
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
                    && exact_version(version)
            })
        })
    })
}

fn valid_workspace(w: &Value) -> bool {
    if !valid_keys(
        w,
        &[
            "niten",
            "profiles",
            "samples",
            "terminology",
            "dependencies",
            "guide",
            "fshSources",
            "folderFingerprint",
        ],
    ) || w["niten"].as_f64() != Some(1.0)
        || w.get("guide").is_some_and(|g| !valid_guide(g))
        || w.get("folderFingerprint").is_some_and(|v| {
            !v.as_str()
                .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        })
        || w.get("fshSources").is_some_and(|s| !valid_sources(s))
        || !w["samples"]
            .as_object()
            .is_some_and(|m| m.values().all(Value::is_array))
        || !w["terminology"].as_array().is_some_and(|a| {
            a.iter().all(|t| {
                matches!(
                    t["resourceType"].as_str(),
                    Some("ValueSet" | "CodeSystem" | "ConceptMap")
                )
            })
        })
    {
        return false;
    }
    let Some(profiles) = w["profiles"].as_array() else {
        return false;
    };
    if profiles.is_empty()
        || profiles
            .iter()
            .any(|p| p["resourceType"] != "StructureDefinition")
    {
        return false;
    }
    if let Some(deps) = w.get("dependencies") {
        let Some(deps) = deps.as_object() else {
            return false;
        };
        let urls = profiles
            .iter()
            .filter_map(|p| p["url"].as_str())
            .collect::<HashSet<_>>();
        if !deps.iter().all(|(url, pin)| {
            profiles[0]["url"] != *url
                && urls.contains(url.as_str())
                && nonempty(&pin["name"])
                && nonempty(&pin["version"])
                && pin["core"].is_boolean()
        }) {
            return false;
        }
    }
    true
}

fn integer(input: &Value) -> Option<i64> {
    input
        .as_f64()
        .filter(|n| n.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(n))
        .map(|n| n as i64)
}

fn row(db: &Connection, revision: Option<i64>) -> StoreResult<Option<(i64, i64, String)>> {
    let decode = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
    match revision {
        Some(rev) => db.query_row(
            "SELECT revision, updated_at, workspace FROM revisions WHERE revision=?1",
            [rev],
            decode,
        ),
        None => db.query_row(
            "SELECT revision, updated_at, workspace FROM revisions ORDER BY revision DESC LIMIT 1",
            [],
            decode,
        ),
    }
    .optional()
    .map_err(store_error)
}

fn record(revision: i64, time: i64, workspace: Value) -> Value {
    let mut output = json!({"revision":revision,"updatedAt":time});
    output["workspace"] = workspace;
    output
}

fn read(db: &Connection, revision: Option<i64>) -> StoreResult<Value> {
    let Some((rev, time, data)) = row(db, revision)? else {
        return match revision {
            Some(r) => Err(problem(
                "not_found",
                &format!("Revision {r} is no longer available. Reopen history."),
            )),
            None => Ok(record(0, 0, Value::Null)),
        };
    };
    let workspace = serde_json::from_str(&data).map_err(store_error)?;
    if !valid_workspace(&workspace) {
        return Err(problem("invalid_store", "Invalid stored workspace."));
    }
    Ok(record(rev, time, workspace))
}

fn history(db: &Connection) -> StoreResult<Value> {
    let mut stmt = db
        .prepare(
            "SELECT revision, updated_at, profiles, bytes,
        json_extract(workspace,'$.dependencies') FROM revisions ORDER BY revision DESC",
        )
        .map_err(store_error)?;
    let mut rows = stmt.query([]).map_err(store_error)?;
    let mut items = vec![];
    let mut newer = Value::Null;
    while let Some(row) = rows.next().map_err(store_error)? {
        let mut item = json!({
            "revision":row.get::<_,i64>(0).map_err(store_error)?,
            "updatedAt":row.get::<_,i64>(1).map_err(store_error)?,
            "profiles":row.get::<_,i64>(2).map_err(store_error)?,
            "bytes":row.get::<_,i64>(3).map_err(store_error)?
        });
        let pins: Value = row
            .get::<_, Option<String>>(4)
            .map_err(store_error)?
            .map(|s| serde_json::from_str(&s))
            .transpose()
            .map_err(store_error)?
            .unwrap_or(Value::Null);
        if let (Some(before), Some(after)) = (pins.as_object(), newer.as_object()) {
            let mut seen = HashSet::new();
            let mut changes = vec![];
            for (url, pin) in before {
                let Some(next) = after.get(url) else { continue };
                if next["version"] != pin["version"] {
                    let text = format!(
                        "{} {} → {}",
                        pin["name"].as_str().unwrap_or_default(),
                        pin["version"].as_str().unwrap_or_default(),
                        next["version"].as_str().unwrap_or_default()
                    );
                    if seen.insert(text.clone()) {
                        changes.push(text)
                    }
                }
            }
            if !changes.is_empty() {
                item["beforeUpdate"] = json!(changes)
            }
        }
        newer = pins;
        items.push(item);
    }
    Ok(Value::Array(items))
}

fn write(db: &mut Connection, input: &Value, restore: bool) -> StoreResult<Value> {
    let base = integer(&input["baseRevision"])
        .ok_or_else(|| problem("invalid", "Expected a non-negative base revision."))?;
    // Take the writer lock before checking the head, including duplicate saves.
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(store_error)?;
    let current = read(&tx, None)?;
    if current["revision"] != base {
        return Err(problem(
            "conflict",
            "The workspace has changed. Reload it before saving.",
        ));
    }
    let data = if restore {
        let r = integer(&input["revision"])
            .filter(|&r| r > 0)
            .ok_or_else(|| problem("invalid", "Expected a positive revision to restore."))?;
        row(&tx, Some(r))?
            .ok_or_else(|| problem("not_found", "This revision is no longer available."))?
            .2
    } else {
        let w = input
            .get("workspace")
            .ok_or_else(|| problem("invalid", "Expected a Niten workspace."))?;
        serde_json::to_string(w)
            .map_err(|_| problem("invalid", "Workspace must contain JSON data."))?
    };
    if data.len() > MAX_BYTES {
        return Err(problem("too_large", "Workspace exceeds 32 MiB."));
    }
    let workspace = serde_json::from_str(&data).map_err(store_error)?;
    if !valid_workspace(&workspace) {
        return Err(problem(
            "invalid",
            "Expected a version 1 workspace with at least one StructureDefinition.",
        ));
    }
    if !restore && current["workspace"] == workspace {
        return Ok(current);
    }
    drop(current);
    let revision = base + 1;
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(store_error)?
        .as_millis() as i64;
    // Budget the incoming row before inserting. Transaction drop rolls back
    // pruning as well as the insert on a conflict or failed migration.
    tx.execute(
        "DELETE FROM revisions WHERE revision <= (
          SELECT max(revision) FROM (
            SELECT revision, row_number() OVER recent AS pos, sum(bytes) OVER recent AS total
            FROM revisions WINDOW recent AS (ORDER BY revision DESC)
          ) WHERE pos >= ?1 OR total > ?2
        )",
        params![MAX_REVISIONS, MAX_BYTES - data.len()],
    )
    .map_err(store_error)?;
    if input["requireRollback"] == true
        && !tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM revisions WHERE revision=?1)",
                [base],
                |r| r.get::<_, bool>(0),
            )
            .map_err(store_error)?
    {
        return Err(problem(
            "too_large",
            "Migration would evict the rollback revision. Reduce the workspace size first.",
        ));
    }
    tx.execute(
        "INSERT INTO revisions (revision, updated_at, workspace) VALUES (?1,?2,?3)",
        params![revision, time, data],
    )
    .map_err(store_error)?;
    tx.commit().map_err(store_error)?;
    Ok(record(revision, time, workspace))
}

pub fn handle(db_path: &Path, action: &str, input: &Value) -> Result<Value, (String, String)> {
    let mut db = open(db_path)?;
    match action {
        "read" => read(&db, None),
        "readRevision" => {
            let rev = integer(&input["from"])
                .filter(|&n| n > 0)
                .ok_or_else(|| problem("invalid", "Expected a positive revision number."))?;
            read(&db, Some(rev))
        }
        "history" => history(&db),
        "save" | "restore" => write(&mut db, input, action == "restore"),
        _ => Err(problem("invalid", "Unknown workspace action.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::PathBuf, thread};

    fn sandbox() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("private/niten.sqlite");
        (dir, path)
    }
    fn example(title: &str) -> Value {
        json!({
            "niten":1,
            "profiles":[{"resourceType":"StructureDefinition","type":"Patient","name":"ExamplePatient","title":title,"url":"https://test/Patient"}],
            "samples":{"https://test/Patient":[{"resourceType":"Patient","id":"synthetic"}]},
            "terminology":[{"resourceType":"ValueSet","url":"https://test/status"}]
        })
    }
    fn save(path: &Path, base: i64, title: &str) -> StoreResult<Value> {
        handle(
            path,
            "save",
            &json!({"baseRevision":base,"workspace":example(title)}),
        )
    }
    fn call(path: &Path, action: &str) -> Value {
        handle(path, action, &Value::Null).unwrap()
    }

    #[test]
    fn private_v1_store_preserves_utf8_and_coalesces_only_current_duplicates() {
        let (_dir, path) = sandbox();
        assert_eq!(
            call(&path, "read"),
            json!({"workspace":null,"updatedAt":0,"revision":0})
        );
        assert_eq!(call(&path, "history"), json!([]));
        let saved = save(&path, 0, "Patient 👩🏻").unwrap();
        assert_eq!(saved, call(&path, "read"));
        let bytes = saved["workspace"].to_string().len();
        assert_eq!(
            call(&path, "history"),
            json!([{"revision":1,"updatedAt":saved["updatedAt"],"profiles":1,"bytes":bytes}])
        );
        let mut duplicate = example("Patient 👩🏻");
        duplicate.as_object_mut().unwrap().remove("niten");
        duplicate["niten"] = json!(1);
        assert_eq!(
            handle(
                &path,
                "save",
                &json!({"workspace":duplicate,"baseRevision":1})
            )
            .unwrap(),
            saved
        );
        let db = open(&path).unwrap();
        let magic: i64 = db
            .query_row("PRAGMA application_id", [], |r| r.get(0))
            .unwrap();
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        let mode: String = db
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!((magic, version, mode), (0x4e49544e, 1, "wal".to_owned()));
        #[cfg(unix)]
        {
            assert_eq!(
                fs::metadata(path.parent().unwrap()).unwrap().mode() & 0o777,
                0o700
            );
            for suffix in ["", "-wal", "-shm"] {
                assert_eq!(
                    fs::metadata(format!("{}{suffix}", path.display()))
                        .unwrap()
                        .mode()
                        & 0o777,
                    0o600
                )
            }
            drop(db);
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert_eq!(call(&path, "read"), saved);
            assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn optimistic_conflicts_cover_duplicates_and_restore_and_history_is_immutable() {
        let (_dir, path) = sandbox();
        let first = save(&path, 0, "One").unwrap();
        assert_eq!(save(&path, 0, "One").unwrap_err().0, "conflict");
        let second = save(&path, 1, "Two").unwrap();
        assert_eq!(
            handle(&path, "restore", &json!({"baseRevision":1,"revision":1}))
                .unwrap_err()
                .0,
            "conflict"
        );
        assert_eq!(
            handle(&path, "restore", &json!({"baseRevision":2,"revision":3}))
                .unwrap_err()
                .0,
            "not_found"
        );
        assert_eq!(
            handle(&path, "readRevision", &json!({"from":1})).unwrap(),
            first
        );
        assert_eq!(call(&path, "read"), second);
        let restored = handle(&path, "restore", &json!({"baseRevision":2,"revision":1})).unwrap();
        assert_eq!(restored["revision"], 3);
        assert_eq!(restored["workspace"], first["workspace"]);
        assert_eq!(
            handle(&path, "restore", &json!({"baseRevision":3,"revision":3})).unwrap()["revision"],
            4
        );
    }

    #[test]
    fn concurrent_writer_checks_head_after_the_lock_is_released() {
        let (_dir, path) = sandbox();
        let mut db = open(&path).unwrap();
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        tx.execute(
            "INSERT INTO revisions (revision,updated_at,workspace) VALUES (1, 42, ?)",
            [example("winner").to_string()],
        )
        .unwrap();
        let result = thread::scope(|scope| {
            let losing = scope.spawn(|| save(&path, 0, "loser"));
            thread::sleep(Duration::from_millis(80));
            tx.commit().unwrap();
            losing.join().unwrap()
        });
        assert_eq!(result.unwrap_err().0, "conflict");
        assert_eq!(
            call(&path, "read"),
            json!({"revision":1,"updatedAt":42,"workspace":example("winner")})
        );
    }

    #[test]
    fn invalid_inputs_do_not_change_head_or_save_session_settings() {
        let (_dir, path) = sandbox();
        let saved = save(&path, 0, "Valid").unwrap();
        for value in [
            json!(null),
            json!(-1),
            json!(1.5),
            json!("1"),
            json!(9007199254740992_i64),
        ] {
            for (action, input) in [
                (
                    "save",
                    json!({"baseRevision":value,"workspace":example("Rejected")}),
                ),
                ("restore", json!({"baseRevision":1,"revision":value})),
                ("readRevision", json!({"from":value})),
            ] {
                assert_eq!(handle(&path, action, &input).unwrap_err().0, "invalid");
            }
        }
        for change in [
            json!({"niten":2}),
            json!({"profiles":[]}),
            json!({"profiles":[{"resourceType":"Patient"}]}),
            json!({"samples":null}),
            json!({"samples":[]}),
            json!({"samples":{"foo":"x"}}),
            json!({"terminology":[null]}),
            json!({"terminology":{}}),
            json!({"txServer":"https://test"}),
            json!({"dependencies":{"https://test/Patient":{"name":"pin","version":"1","core":true}}}),
            json!({"guide":null}),
            json!({"fshSources":null}),
        ] {
            let mut w = example("Invalid");
            w.as_object_mut()
                .unwrap()
                .extend(change.as_object().unwrap().clone());
            assert_eq!(
                handle(&path, "save", &json!({"baseRevision":1,"workspace":w}))
                    .unwrap_err()
                    .0,
                "invalid"
            );
        }
        assert_eq!(call(&path, "read"), saved);
    }

    #[test]
    fn transaction_rolls_back_pruning_when_the_insert_fails() {
        let (_dir, path) = sandbox();
        for i in 0..50 {
            save(&path, i, &i.to_string()).unwrap();
        }
        let mut db = open(&path).unwrap();
        let before = history(&db).unwrap();
        db.execute_batch("CREATE TEMP TRIGGER fail BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT, 'insert failed'); END;").unwrap();
        assert!(
            write(
                &mut db,
                &json!({"baseRevision":50,"workspace":example("abort")}),
                false
            )
            .is_err()
        );
        assert_eq!(history(&db).unwrap(), before);
        drop(db);
        assert_eq!(save(&path, 50, "last").unwrap()["revision"], 51);
        let rows = call(&path, "history");
        assert_eq!(rows.as_array().unwrap().len(), 50);
        assert_eq!(rows[49]["revision"], 2);
        assert_eq!(
            handle(&path, "readRevision", &json!({"from":1}))
                .unwrap_err()
                .0,
            "not_found"
        );
        let restored = handle(&path, "restore", &json!({"baseRevision":51,"revision":2})).unwrap();
        assert_eq!(restored["workspace"], example("1"));
        assert_eq!(call(&path, "history")[49]["revision"], 3);
    }

    #[test]
    fn byte_budget_and_migration_guard_both_restore_or_evict_whole_rows() {
        let (_dir, path) = sandbox();
        let mut input = json!({"baseRevision":0,"workspace":example("small")});
        input["workspace"]["profiles"][0]["title"] = Value::String("x".repeat(MAX_BYTES / 2));
        handle(&path, "save", &input).unwrap();
        input["baseRevision"] = json!(1);
        input["workspace"]["profiles"][0]["name"] = json!("Updated");
        input["requireRollback"] = json!(true);
        assert_eq!(handle(&path, "save", &input).unwrap_err().0, "too_large");
        assert_eq!(call(&path, "history")[0]["revision"], 1);
        input["requireRollback"] = json!(false);
        handle(&path, "save", &input).unwrap();
        let after = call(&path, "history");
        assert_eq!(after.as_array().unwrap().len(), 1);
        assert_eq!(after[0]["revision"], 2);
        input["baseRevision"] = json!(2);
        input["workspace"]["profiles"][0]["title"] = Value::String("x".repeat(MAX_BYTES));
        assert_eq!(handle(&path, "save", &input).unwrap_err().0, "too_large");
        assert_eq!(call(&path, "history"), after);
    }

    #[test]
    fn refuses_foreign_and_newer_schemas_without_replacing_them() {
        let (dir, path) = sandbox();
        open(&path)
            .unwrap()
            .execute_batch("PRAGMA user_version=42")
            .unwrap();
        assert_eq!(open(&path).unwrap_err().0, "unsupported_schema");
        let foreign = dir.path().join("foreign.sqlite");
        Connection::open(&foreign)
            .unwrap()
            .execute_batch(
                "CREATE TABLE foreign_data(data TEXT); INSERT INTO foreign_data VALUES (42);",
            )
            .unwrap();
        let before = fs::read(&foreign).unwrap();
        assert_eq!(open(&foreign).unwrap_err().0, "unsupported_schema");
        assert_eq!(fs::read(foreign).unwrap(), before);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_links_to_the_database_and_all_sidecars() {
        use std::os::unix::fs::symlink;
        let (dir, _path) = sandbox();
        let victim = dir.path().join("other");
        fs::write(&victim, "untouched").unwrap();
        let path = dir.path().join("db.sqlite");
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let link = dir.path().join(format!("db.sqlite{suffix}"));
            symlink(&victim, &link).unwrap();
            assert_eq!(open(&path).unwrap_err().0, "unsafe_file");
            fs::remove_file(&link).unwrap();
            fs::hard_link(&victim, &link).unwrap();
            assert_eq!(open(&path).unwrap_err().0, "unsafe_file");
            fs::remove_file(link).unwrap();
        }
        assert_eq!(fs::read_to_string(victim).unwrap(), "untouched");
    }

    #[test]
    fn history_reports_pin_updates_and_backup_restores_guide_and_exact_fsh() {
        let (_dir, path) = sandbox();
        let mut w = example("Demo");
        w["guide"] = json!({"packageId":"org.example.demo","version":"1.0.0-beta.1","title":"Demo","canonical":"https://example.org",
            "packages":{"org.example.other":"2.0.0"},"terminology":["https://test/status"],
            "pages":[{"slug":"index","depth":0,"title":"Home","body":"Welcome"}]});
        w["fshSources"] = json!([{"canonical":"https://test","urls":["https://test/Patient"],"files":[{"name":"source.fsh","text":"\u{feff}// Comment\r\nProfile: Demo\r\nParent: Patient\r\n"}]}]);
        for url in ["https://test/a", "https://test/b"] {
            w["profiles"]
                .as_array_mut()
                .unwrap()
                .push(json!({"resourceType":"StructureDefinition","url":url}));
            w["dependencies"][url] =
                json!({"name":"org.example.other","version":"2.0.0","core":false});
        }
        handle(&path, "save", &json!({"baseRevision":0,"workspace":w})).unwrap();
        let mut after = w.clone();
        for pin in after["dependencies"].as_object_mut().unwrap().values_mut() {
            pin["version"] = json!("2.1.0");
        }
        handle(&path, "save", &json!({"baseRevision":1,"workspace":after})).unwrap();
        assert_eq!(
            call(&path, "history")[1]["beforeUpdate"],
            json!(["org.example.other 2.0.0 → 2.1.0"])
        );
        let restored = handle(&path, "restore", &json!({"baseRevision":2,"revision":1})).unwrap();
        assert_eq!(restored["workspace"], w);
        for (key, value) in [
            ("/fshSources/0/files/0/name", json!("../secret.fsh")),
            ("/guide/version", json!("latest")),
            ("/guide/pages/0/depth", json!(1)),
            ("/guide/packages/org.example.other", json!("2.1")),
            ("/guide/canonical", json!("https://user:secret@test")),
        ] {
            let mut invalid = w.clone();
            *invalid.pointer_mut(key).unwrap() = value;
            assert!(!valid_workspace(&invalid), "{key}");
        }
    }
}
