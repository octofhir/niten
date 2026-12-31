//! Reuse source bytes only after compiling the whole group. Plain cardinality
//! and MS edits are candidates, never a substitute for that second check.
use super::*;
use regex::Regex;
use std::sync::LazyLock;

use crate::writer::path_of;

struct Edit<'a> {
    element: &'a Value,
    only_ms: bool,
}

impl Edit<'_> {
    fn rule(&self, previous: Option<&str>) -> Option<String> {
        let mut parts = vec![];
        if self.only_ms
            && let Some(prior) = previous
        {
            // Preserve explicit inherited bounds when changing just MS.
            let card = prior.strip_suffix("MS").unwrap_or(prior).trim_end();
            if !card.is_empty() {
                parts.push(card.to_owned())
            }
        } else if !self.element["min"].is_null() || !self.element["max"].is_null() {
            let min = self.element["min"]
                .as_u64()
                .map(|n| n.to_string())
                .unwrap_or_default();
            parts.push(format!("{min}..{}", text(&self.element["max"])));
        }
        if self.element["mustSupport"] == true {
            parts.push("MS".into())
        }
        (!parts.is_empty()).then(|| parts.join(" "))
    }
}

pub(super) fn patch(files: &[Value], changes: &[Value], profiles: &[Value]) -> Option<Vec<Value>> {
    static HEADER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\s*(?:Profile|Extension):\s*([a-zA-Z0-9_]+)\s*(?://.*)?\s*$").unwrap()
    });
    static END: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^\s*(?:Profile|Extension|Invariant|Instance|Alias|ValueSet|CodeSystem|RuleSet|Mapping|Logical|Resource):"
    ).unwrap()
    });
    static LINE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^\*[ \t]+(\S+)[ \t]+([0-9]*\.\.(?:[0-9]+|\*)?(?:[ \t]+MS)?|MS)[ \t]*(?://[^\r\n]*)?\r?\n?$"
    ).unwrap()
    });

    let mut edits: HashMap<&str, Vec<Edit>> = HashMap::new();
    for c in changes.iter().filter(|c| c["layer"] == "definition") {
        let field = text(&c["field"]);
        if !matches!(field, "min" | "max" | "mustSupport" | "element") {
            return None;
        }
        let profile = profiles.iter().find(|p| p["url"] == c["url"])?;
        let element = entries(profile).iter().find(|e| e["id"] == c["id"])?;
        if field == "element"
            && (c.get("after").is_some()
                || element
                    .as_object()?
                    .keys()
                    .any(|k| !matches!(k.as_str(), "id" | "path" | "min" | "max" | "mustSupport")))
        {
            return None;
        }
        let rows = edits.entry(profile["name"].as_str()?).or_default();
        if let Some(row) = rows.iter_mut().find(|r| r.element["id"] == element["id"]) {
            row.only_ms &= field == "mustSupport";
        } else {
            rows.push(Edit {
                element,
                only_ms: field == "mustSupport",
            });
        }
    }
    if edits.is_empty() {
        return None;
    }
    let mut result = files.to_vec();
    for file in &mut result {
        let source = file["text"].as_str()?;
        if source.contains("\"\"\"") || source.contains("/*") {
            return None;
        }
        let newline = if source.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut lines: Vec<String> = source.split_inclusive('\n').map(str::to_owned).collect();
        // Walk backwards so appended rules cannot shift unprocessed headers.
        for i in (0..lines.len()).rev() {
            let Some(header) = HEADER.captures(lines[i].trim_start_matches('\u{feff}')) else {
                continue;
            };
            let Some(rows) = edits.remove(&header[1]) else {
                continue;
            };
            let mut end = i + 1;
            while end < lines.len() && !END.is_match(&lines[end]) {
                end += 1
            }
            while end > i + 1 && lines[end - 1].trim().is_empty() {
                end -= 1
            }
            let mut extra = vec![];
            for edit in rows {
                let path = path_of(edit.element["id"].as_str()?);
                let mut hit = false;
                for line in &mut lines[i + 1..end] {
                    let Some(caps) = LINE.captures(line) else {
                        continue;
                    };
                    if caps[1] != path {
                        continue;
                    }
                    if hit {
                        return None;
                    }
                    let prior = caps.get(2)?;
                    let range = prior.range();
                    let rule = edit.rule(Some(prior.as_str()))?;
                    line.replace_range(range, &rule);
                    hit = true;
                }
                if !hit {
                    extra.push(format!("* {path} {}", edit.rule(None)?))
                }
            }
            if !extra.is_empty() {
                let prefix = if lines[end - 1].ends_with('\n') {
                    ""
                } else {
                    newline
                };
                lines.insert(end, format!("{prefix}{}{newline}", extra.join(newline)));
            }
        }
        file["text"] = lines.concat().into();
    }
    edits.is_empty().then_some(result)
}

pub fn review(input: &Value) -> Result<Value, String> {
    review_with(input, crate::desktop::compile_fsh)
}

pub(super) fn review_with(
    input: &Value,
    compile: impl Fn(&Value) -> Result<Value, String>,
) -> Result<Value, String> {
    let desired = list(&input["profiles"]);
    if desired.is_empty() {
        return Err("Choose a profile to check.".into());
    }
    let version = input["fhirVersion"].as_str().unwrap_or("4.0.1");
    let check = |files: &Value, canonical: &Value, mode: &str| -> Result<Value, String> {
        let output = compile(&json!({"files":files,"canonical":canonical,"fhirVersion":version}))?;
        if output["needsCore"] == true || !list(&output["diagnostics"]).is_empty() {
            return Ok(output);
        }
        let profiles = list(&output["profiles"]);
        if profiles.is_empty() {
            return Err("No profiles or extensions were found.".into());
        }
        let report = fsh::check(desired, profiles, version);
        Ok(
            json!({"mode":mode,"files":files,"warnings":list(&output["warnings"]),
                  "changes":report.changes,"notes":report.notes}),
        )
    };
    let original = &input["original"];
    let files = &original["files"];
    let canonical = &original["canonical"];
    // A backup may contain older sources, missing dependencies, or invalid FSH.
    // Never claim that an unchecked edit has been incorporated.
    if files.is_array()
        && let Ok(saved) = check(files, canonical, "original")
        && saved["mode"] == "original"
    {
        let changes = list(&saved["changes"]);
        if changes.is_empty() {
            return Ok(saved);
        }
        if let Some(candidate) = patch(list(files), changes, desired)
            && let Ok(updated) = check(&Value::Array(candidate), canonical, "updated")
            && updated["mode"] == "updated"
            && ["changes", "notes", "warnings"]
                .iter()
                .all(|k| list(&updated[*k]).is_empty())
        {
            return Ok(updated);
        }
    }
    check(&input["files"], &input["canonical"], "generated")
}
