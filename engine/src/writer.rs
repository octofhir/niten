//! FHIR Shorthand serialization of authored differentials. Every field the
//! writer cannot translate is retained in the loss report and a line comment.
use regex::Regex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

mod element;
#[cfg(test)]
mod tests;

const R4: &str = "4.0.1";

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn present(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false))
        && v.as_str() != Some("")
        && v.as_f64() != Some(0.0)
}
fn quote(s: &str) -> String {
    Value::String(s.into()).to_string()
}
fn token(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with("//")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:/|%+$@~?&=-".contains(&b))
}
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
}
fn code(s: &str) -> String {
    if !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:+-".contains(&b))
    {
        format!("#{s}")
    } else {
        format!("#{}", quote(s))
    }
}
fn literal(v: &Value, is_code: bool) -> Option<String> {
    match v {
        Value::String(s) => Some(if is_code { code(s) } else { quote(s) }),
        Value::Number(n) if n.is_f64() => Some(n.as_f64()?.to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn name_of(sd: &Value) -> String {
    let source = [text(&sd["name"]), text(&sd["id"]), "UnnamedProfile"]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap();
    let mut result = String::new();
    let mut capitalize = false;
    for c in source.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            result.push(if capitalize {
                c.to_ascii_uppercase()
            } else {
                c
            });
            capitalize = false;
        } else {
            capitalize = true;
        }
    }
    if !result.starts_with(|c: char| c.is_ascii_alphabetic()) {
        result.insert_str(0, "Profile")
    }
    result
}

// Type slices replace the choice segment. Other slices and reslices are
// expressed by appending one bracketed name per level.
pub(crate) fn path_of(id: &str) -> String {
    let mut path = String::new();
    for segment in id.split('.').skip(1) {
        if !path.is_empty() {
            path.push('.')
        }
        let Some((base, slice)) = segment.split_once(':') else {
            path.push_str(segment);
            continue;
        };
        let mut parts = slice.split('/');
        if base
            .strip_suffix("[x]")
            .is_some_and(|prefix| slice.starts_with(prefix))
        {
            path.push_str(parts.next().unwrap_or_default());
        } else {
            path.push_str(base);
        }
        for name in parts {
            path.push('[');
            path.push_str(name);
            path.push(']')
        }
    }
    if path.is_empty() { ".".into() } else { path }
}

// Build nested caret rules transactionally. An invalid member of a repeat
// must not leave behind a plausible-looking partial value.
fn complex(key: &str, v: &Value, rules: &mut Vec<String>) -> Option<()> {
    static IS_CODE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(^|\.)(code|use|comparator|language|valueCode|versioning)$|",
            r"\.aggregation\[[0-9]+\]$|\.telecom\[[0-9]+\]\.system$|",
            r"^context\[[0-9]+\]\.type$|^binding\.additional\[[0-9]+\]\.purpose$"
        ))
        .unwrap()
    });
    let start = rules.len();
    match v {
        Value::Object(map) => {
            for (name, child) in map {
                if !name.starts_with(|c: char| c.is_ascii_alphabetic())
                    || !name.bytes().all(|b| b.is_ascii_alphanumeric())
                {
                    return None;
                }
                complex(&format!("{key}.{name}"), child, rules)?;
            }
        }
        Value::Array(items) => {
            for (i, child) in items.iter().enumerate() {
                complex(&format!("{key}[{i}]"), child, rules)?;
            }
        }
        _ => rules.push(format!("^{key} = {}", literal(v, IS_CODE.is_match(key))?)),
    }
    (rules.len() > start).then_some(())
}

struct Writer<'a> {
    release: &'a str,
    profiles: HashMap<&'a str, &'a Value>,
    dependencies: &'a Value,
    definitions: Vec<String>,
    invariants: Vec<String>,
    invariant_index: HashMap<String, usize>,
    issues: Vec<Value>,
    url: &'a Value,
    current: String,
    lines: Vec<String>,
}

pub fn generate(
    profiles: &[Value],
    dependencies: &Value,
    url: Option<&str>,
) -> Result<Value, String> {
    let selected = profiles
        .iter()
        .filter(|p| match url {
            Some(u) => p["url"] == u,
            None => dependencies.get(text(&p["url"])).is_none(),
        })
        .collect::<Vec<_>>();
    if let Some(url) = url
        && selected.is_empty()
    {
        return Err(format!("Profile not found: {url}"));
    }
    fn version(profile: &Value) -> &str {
        match &profile["fhirVersion"] {
            Value::Null => R4,
            v => text(v),
        }
    }
    let release = selected
        .first()
        .copied()
        .or(profiles.first())
        .map_or(R4, version);
    if !matches!(release, R4 | "5.0.0" | "6.0.0-ballot5") {
        return Err("Unsupported FHIR version. Use R4 4.0.1, R5 5.0.0 or R6 6.0.0-ballot5.".into());
    }
    if profiles.iter().any(|p| version(p) != release) {
        return Err("Profiles from different FHIR releases cannot share a workspace. Create a workspace for the other release.".into());
    }
    let mut writer = Writer {
        release,
        profiles: profiles.iter().map(|p| (text(&p["url"]), p)).collect(),
        dependencies,
        definitions: vec![],
        invariants: vec![],
        invariant_index: HashMap::new(),
        issues: vec![],
        url: &Value::Null,
        current: String::new(),
        lines: vec![],
    };
    for sd in selected {
        writer.definition(sd)
    }
    writer.definitions.extend(writer.invariants);
    Ok(json!({"text":writer.definitions.join("\n\n")+"\n","issues":writer.issues}))
}

impl<'a> Writer<'a> {
    fn unsupported(&mut self, key: &str, value: &Value) {
        let field = key
            .strip_prefix(&format!("{}.", self.current))
            .or_else(|| key.strip_prefix("StructureDefinition."))
            .unwrap_or(key);
        self.issues
            .push(json!({"url":self.url,"id":self.current,"field":field,"value":value}));
        self.lines.push(format!(
            "// Unsupported {} = {value}",
            key.replace(['\r', '\n'], " ")
        ));
    }
    fn extras(&mut self, obj: &Value, handled: &[&str], path: &str) {
        if let Some(fields) = obj.as_object() {
            for (key, value) in fields {
                if !handled.contains(&key.as_str()) {
                    self.unsupported(&format!("{path}.{key}"), value)
                }
            }
        }
    }
    fn records<'b>(&mut self, key: &str, value: Option<&'b Value>) -> &'b [Value] {
        let Some(v) = value else { return &[] };
        if let Some(items) = v.as_array()
            && items.iter().all(Value::is_object)
        {
            return items;
        }
        self.unsupported(key, v);
        &[]
    }
    fn rule(&mut self, path: &str, value: impl std::fmt::Display) {
        self.lines.push(format!("* {path} {value}"));
    }
    fn caret(&mut self, path: &str, key: &str, v: &Value) {
        let mut rules = vec![];
        if complex(key, v, &mut rules).is_none() {
            let id = if path.is_empty() {
                "StructureDefinition"
            } else {
                &self.current
            };
            self.unsupported(&format!("{id}.{key}"), v);
        } else {
            for rule in rules {
                if path.is_empty() {
                    self.lines.push(format!("* {rule}"))
                } else {
                    self.rule(path, rule)
                }
            }
        }
    }
    fn local(&self, canonical: &str) -> Option<&'a Value> {
        let (url, pin) = canonical.split_once('|').unwrap_or((canonical, ""));
        self.profiles
            .get(url)
            .copied()
            .filter(|p| pin.is_empty() || p["version"] == pin)
    }
    fn reference(&self, url: &str) -> String {
        if let Some(known) = self.local(url) {
            let canonical = text(&known["url"]);
            return if self.dependencies.get(canonical).is_some() {
                canonical.into()
            } else {
                name_of(known)
            };
        }
        let canonical = url
            .split_once('|')
            .filter(|(_, v)| *v == self.release)
            .map_or(url, |(s, _)| s);
        static CORE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^https?://hl7\.org/fhir/StructureDefinition/([A-Za-z][A-Za-z0-9]*)$")
                .unwrap()
        });
        CORE.captures(canonical)
            .map_or_else(|| url.into(), |m| m[1].to_owned())
    }
    fn contexts(&mut self, sd: &Value) {
        let contexts = self.records("context", sd.get("context"));
        if contexts.iter().any(|ctx| {
            ctx["type"] == "extension"
                || (ctx["type"] == "element" && !token(text(&ctx["expression"])))
        }) {
            self.caret("", "context", &sd["context"]);
            return;
        }
        let mut expressions = vec![];
        for c in contexts {
            let expression = text(&c["expression"]);
            match text(&c["type"]) {
                "element" if token(expression) => expressions.push(expression.into()),
                "fhirpath" if !expression.is_empty() => expressions.push(quote(expression)),
                _ => {
                    self.unsupported("context", c);
                    continue;
                }
            }
            self.extras(c, &["type", "expression"], "context");
        }
        if !expressions.is_empty() {
            self.lines
                .push(format!("Context: {}", expressions.join(", ")))
        }
    }

    fn definition(&mut self, sd: &'a Value) {
        self.current = text(&sd["type"]).to_owned();
        self.url = &sd["url"];
        let extension = sd["type"] == "Extension";
        let keyword = if extension { "Extension" } else { "Profile" };
        let name = name_of(sd);
        self.lines.push(format!("{keyword}: {name}"));
        let base = if present(&sd["baseDefinition"]) {
            &sd["baseDefinition"]
        } else {
            &sd["type"]
        };
        let parent = text(base);
        if token(parent) {
            self.lines
                .push(format!("Parent: {}", self.reference(parent)))
        } else {
            self.unsupported("baseDefinition", base)
        }
        if present(&sd["id"]) {
            let id = text(&sd["id"]);
            if valid_id(id) {
                self.lines.push(format!("Id: {id}"))
            } else {
                self.unsupported("id", &sd["id"])
            }
        }
        if present(&sd["name"]) && sd["name"] != name {
            self.unsupported("name", &sd["name"])
        }
        for (key, title) in [("title", "Title"), ("description", "Description")] {
            if let Some(value) = sd[key].as_str() {
                if !value.is_empty() {
                    self.lines.push(format!("{title}: {}", quote(value)));
                }
            } else if !sd[key].is_null() {
                self.unsupported(key, &sd[key]);
            }
        }
        if extension {
            self.contexts(sd)
        }
        if self.release != R4 {
            self.lines
                .push(format!("* ^fhirVersion = #{}", self.release))
        }
        if token(parent) && parent.contains('|') && self.reference(parent) != parent {
            self.lines
                .push(format!("* ^baseDefinition = {}", quote(parent)));
        }
        let mut handled = vec![
            "resourceType",
            "name",
            "type",
            "kind",
            "derivation",
            "id",
            "title",
            "description",
            "baseDefinition",
            "differential",
            "snapshot",
            "fhirVersion",
        ];
        if extension {
            handled.push("context")
        }
        for key in [
            "url",
            "version",
            "status",
            "publisher",
            "purpose",
            "copyright",
            "experimental",
            "abstract",
            "date",
        ] {
            handled.push(key);
            let v = &sd[key];
            if v.is_null() {
                continue;
            }
            if let Some(value) = literal(v, key == "status") {
                self.lines.push(format!("* ^{key} = {value}"))
            } else {
                self.unsupported(key, v)
            }
        }
        for key in [
            "language",
            "extension",
            "identifier",
            "contact",
            "useContext",
            "jurisdiction",
            "keyword",
            "mapping",
            "contextInvariant",
        ] {
            if sd[key].is_null() || (key == "contextInvariant" && !extension) {
                continue;
            }
            self.caret("", key, &sd[key]);
            handled.push(key);
        }
        self.extras(sd, &handled, "StructureDefinition");
        if present(&sd["derivation"]) && sd["derivation"] != "constraint" {
            self.unsupported("derivation", &sd["derivation"])
        }
        let kind = if extension {
            "complex-type"
        } else {
            "resource"
        };
        if present(&sd["kind"]) && sd["kind"] != kind {
            self.unsupported("kind", &sd["kind"])
        }
        self.extras(&sd["differential"], &["element"], "differential");
        if !present(&sd["differential"]["element"]) {
            self.lines.push(
                "// No differential elements supplied. Snapshot rules are not exported.".into(),
            );
            if present(&sd["snapshot"]) {
                self.unsupported("snapshot", &sd["snapshot"])
            }
        }
        let mut inherited = HashSet::new();
        let mut visited = HashSet::from([text(self.url)]);
        let mut base = self.local(parent);
        while let Some(p) = base {
            if !visited.insert(text(&p["url"])) {
                break;
            }
            inherited.extend(
                list(&p["differential"]["element"])
                    .iter()
                    .filter_map(|e| e["id"].as_str()),
            );
            base = self.local(text(&p["baseDefinition"]));
        }
        self.elements(sd, &inherited);
        self.definitions.push(self.lines.join("\n"));
        self.lines.clear();
    }
}
