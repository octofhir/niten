//! Rebuild snapshots from the release catalogue and ordered differential layers.
//! Imported snapshots can be stale after an edit to any local ancestor.
use flate2::read::GzDecoder;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

const HL7: &str = "http://hl7.org/fhir/StructureDefinition/";
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn rows(p: &Value) -> &[Value] {
    list(&p["differential"]["element"])
}
fn parent(id: &str) -> &str {
    id.rsplit_once(['.', ':', '/']).map_or("", |p| p.0)
}
fn slice(id: &str) -> Option<&str> {
    id.rsplit('.').next()?.split_once(':').map(|s| s.1)
}
pub(crate) fn path(id: &str) -> String {
    id.split('.')
        .map(|s| s.split(':').next().unwrap())
        .collect::<Vec<_>>()
        .join(".")
}
pub(crate) fn core(profiles: &[Value]) -> Result<&'static Value, String> {
    static DATA: [OnceLock<Value>; 3] = [const { OnceLock::new() }; 3];
    fn version(p: &Value) -> &str {
        p["fhirVersion"].as_str().unwrap_or("4.0.1")
    }
    let v = profiles.first().map(version).unwrap_or("4.0.1");
    if profiles.iter().any(|p| version(p) != v) {
        return Err("Profiles from different releases cannot share a snapshot.".into());
    }
    let (idx, data): (usize, &[u8]) = match v {
        "4.0.1" => (0, include_bytes!("../../catalogs/r4.json.gz")),
        "5.0.0" => (1, include_bytes!("../../catalogs/r5.json.gz")),
        "6.0.0-ballot5" => (2, include_bytes!("../../catalogs/r6.json.gz")),
        _ => return Err("Unsupported FHIR release".into()),
    };
    Ok(DATA[idx].get_or_init(|| {
        serde_json::from_reader(std::io::BufReader::new(GzDecoder::new(data)))
            .expect("compiled FHIR catalogue")
    }))
}
fn resolve<'a>(url: &str, profiles: &'a [Value]) -> Option<&'a Value> {
    let (url, v) = url.split_once('|').unwrap_or((url, ""));
    profiles
        .iter()
        .find(|p| p["url"] == url && (v.is_empty() || p["version"] == v))
}
pub(crate) fn lineage<'a>(
    profile: &'a Value,
    profiles: &'a [Value],
) -> Result<Vec<&'a Value>, String> {
    let mut chain = vec![];
    let mut seen = HashSet::new();
    let mut current = Some(profile);
    while let Some(p) = current {
        if !seen.insert(text(&p["url"])) {
            return Err("Circular profile inheritance".into());
        }
        chain.push(p);
        current = resolve(text(&p["baseDefinition"]), profiles);
    }
    chain.reverse();
    Ok(chain)
}
fn overlay(base: &mut Value, patch: &Value) {
    for (field, delta) in patch.as_object().into_iter().flatten() {
        let value = &mut base[field];
        match field.as_str() {
            "binding" | "slicing" if value.is_object() && delta.is_object() => value
                .as_object_mut()
                .unwrap()
                .extend(delta.as_object().unwrap().clone()),
            "constraint" if value.is_array() && delta.is_array() => {
                let items = value.as_array_mut().unwrap();
                for c in list(delta) {
                    if let Some(found) = items.iter_mut().find(|v| v["key"] == c["key"]) {
                        *found = c.clone()
                    } else {
                        items.push(c.clone())
                    }
                }
            }
            "type" if value.is_array() && delta.is_array() => {
                *value = Value::Array(
                    list(delta)
                        .iter()
                        .map(|t| {
                            let mut allowed = list(value).iter().filter(|b| b["code"] == t["code"]);
                            if let (Some(b), None) = (allowed.next(), allowed.next())
                                && b.is_object()
                            {
                                let mut entry = b.clone();
                                overlay(&mut entry, t);
                                entry
                            } else {
                                t.clone()
                            }
                        })
                        .collect(),
                );
            }
            _ => *value = delta.clone(),
        }
    }
}
fn datatype(t: &Value) -> &str {
    let code = text(&t["code"]);
    if code.starts_with("http://hl7.org/fhirpath/System.")
        && let Some(actual) = list(&t["extension"]).iter().find(|e| {
            e["url"] == "http://hl7.org/fhir/StructureDefinition/structuredefinition-fhir-type"
        })
    {
        return text(&actual["valueUrl"]);
    }
    code
}

#[derive(Default)]
struct Tree<'a> {
    authoring: bool,
    core: &'a Value,
    profiles: &'a [Value],
    elements: HashMap<String, Value>,
    before: HashMap<String, Value>,
    children: HashMap<String, Vec<String>>,
    origins: HashMap<String, String>,
    expanded: HashSet<String>,
    constrained: HashSet<String>,
    layers: HashMap<&'a str, Vec<(&'a Value, bool)>>,
    missing: Vec<String>,
    order: Vec<String>,
}
impl<'a> Tree<'a> {
    // Keep the compact fields from scripts/generate-core.mjs for editor
    // operations. Authored overlays must retain every field, including invariants.
    fn core_row(&self, row: &Value) -> Value {
        if !self.authoring {
            return row.clone();
        }
        let mut projected = json!({});
        for k in [
            "id",
            "path",
            "min",
            "max",
            "type",
            "contentReference",
            "short",
            "definition",
            "binding",
            "isModifier",
            "mustSupport",
        ] {
            if let Some(v) = row.get(k) {
                projected[k] = v.clone()
            }
        }
        projected
    }

    fn add(&mut self, id: &str, mut base: Value, source: Option<&str>) -> Result<(), String> {
        if self.elements.contains_key(id) {
            return Ok(());
        }
        if !base.is_object()
            || id.is_empty()
            || id.len() > 600
            || id.matches(['.', ':', '/']).count() > 64
            || self.elements.len() >= 50000
        {
            return Err("Invalid or oversized snapshot tree.".into());
        }
        if let Some(src) = source {
            self.origins.insert(id.into(), src.into());
        }
        self.children
            .entry(parent(id).into())
            .or_default()
            .push(id.into());
        base["id"] = json!(id);
        base["path"] = json!(path(id));
        if self.authoring
            && let Some(types) = base.get_mut("type").and_then(Value::as_array_mut)
        {
            for ty in types {
                let code = datatype(ty);
                if code != text(&ty["code"]) {
                    *ty = json!({"code":code})
                }
            }
        }
        for (delta, local) in self.layers.get(id).into_iter().flatten() {
            if *local {
                self.before.insert(id.into(), base.clone());
            }
            overlay(&mut base, delta);
        }
        if let Some(name) = slice(id)
            && base["sliceName"].is_null()
        {
            base["sliceName"] = json!(name);
        }
        self.elements.insert(id.into(), base);
        Ok(())
    }
    fn expand(&mut self, id: &str) -> Result<(), String> {
        if !self.expanded.insert(id.into()) {
            return Ok(());
        }
        let Some(element) = self.elements.get(id) else {
            return Ok(());
        };
        let ty = match list(&element["type"]) {
            [one] => one.clone(),
            _ => Value::Null,
        };
        let code = datatype(&ty);
        let source = text(&element["contentReference"])
            .strip_prefix('#')
            .map(str::to_owned)
            .or_else(|| self.origins.get(id).cloned());
        let extension = if code == "Extension" && list(&ty["profile"]).len() == 1 {
            resolve(text(&ty["profile"][0]), self.profiles)
        } else {
            None
        };
        let mut patches = HashMap::<&str, Vec<&Value>>::new();
        if let Some(ext) = extension.filter(|v| v["type"] == "Extension") {
            for p in lineage(ext, self.profiles)? {
                for row in rows(p) {
                    patches.entry(text(&row["id"])).or_default().push(row);
                }
            }
        }
        let project = |tree: &mut Self, mut base: Value, suffix: &str, origin: Option<&str>| {
            let key = format!("{id}{suffix}");
            if tree.elements.contains_key(&key) {
                return Ok(());
            }
            for patch in patches
                .get(format!("Extension{suffix}").as_str())
                .into_iter()
                .flatten()
            {
                overlay(&mut base, patch);
            }
            tree.add(&key, base, origin)
        };
        if let Some(src) = source.filter(|s| s != id) {
            if self.authoring
                || code != "Extension"
                || slice(id).is_none()
                || self.constrained.contains(&src)
            {
                self.expand(&src)?;
            }
            for child in self.children.get(&src).cloned().unwrap_or_default() {
                if child.starts_with(&format!("{src}.")) {
                    project(
                        self,
                        self.elements[&child].clone(),
                        &child[src.len()..],
                        Some(&child),
                    )?;
                }
            }
        }
        let shape = &self.core[code];
        if code != "BackboneElement"
            && matches!(text(&shape["kind"]), "complex-type" | "primitive-type")
        {
            for item in list(&shape["elements"]) {
                let field = text(&item["id"]);
                if field == code
                    || shape["kind"] == "primitive-type" && field != format!("{code}.extension")
                {
                    continue;
                }
                if let Some(suffix) = field.strip_prefix(code) {
                    project(self, self.core_row(item), suffix, None)?;
                }
            }
        }
        Ok(())
    }
    fn ensure(&mut self, id: &str) -> Result<(), String> {
        if id.is_empty() || self.elements.contains_key(id) {
            return Ok(());
        }
        let pid = parent(id);
        self.ensure(pid)?;
        if slice(id).is_some()
            && let Some(base) = self.elements.get(pid)
        {
            let mut base = base.clone();
            base["min"] = json!(0);
            for field in ["slicing", "sliceName"] {
                base.as_object_mut().unwrap().remove(field);
            }
            self.add(id, base, Some(pid))?;
        } else {
            self.expand(pid)?;
            if !self.elements.contains_key(id) {
                self.missing.push(id.to_owned());
                self.add(id, json!({"min":0,"max":"*"}), None)?;
            }
        }
        Ok(())
    }
    fn walk(&mut self, id: &str) {
        self.order.push(id.into());
        let mut children = self.children.get(id).cloned().unwrap_or_default();
        children.sort_by_key(|s| slice(s).is_some());
        for child in children {
            self.walk(&child)
        }
    }
    fn build(
        chain: &[&'a Value],
        profiles: &'a [Value],
        published: Option<&[Value]>,
    ) -> Result<Self, String> {
        Self::assemble(chain, profiles, published, None)
    }

    fn assemble(
        chain: &[&'a Value],
        profiles: &'a [Value],
        published: Option<&[Value]>,
        open: Option<&str>,
    ) -> Result<Self, String> {
        let root = text(&chain.last().ok_or("No profile")?["type"]);
        let core = core(profiles)?;
        let mut tree = Self {
            authoring: open.is_some(),
            core,
            profiles,
            ..Self::default()
        };
        let mut ids = vec![];
        for (i, p) in chain.iter().enumerate() {
            for row in rows(p) {
                let id = text(&row["id"]);
                if id.is_empty() || id.len() > 600 || id.matches(['.', ':', '/']).count() > 64 {
                    return Err("Invalid element ID.".into());
                }
                if !tree.layers.contains_key(id) {
                    ids.push(id);
                }
                tree.layers
                    .entry(id)
                    .or_default()
                    .push((row, i + 1 == chain.len()));
                for (index, _) in id.match_indices('.') {
                    tree.constrained.insert(id[..index].into());
                }
            }
        }
        for item in published.unwrap_or_else(|| list(&core[root]["elements"])) {
            tree.add(text(&item["id"]), tree.core_row(item), None)?;
        }
        if !tree.elements.contains_key(root) {
            return Err(format!("Missing core definition for {root}"));
        }
        ids.sort_by_key(|s| s.matches(['.', ':', '/']).count());
        for id in ids {
            tree.ensure(id)?;
        }
        if let Some(open) = open {
            // Open an existing branch from the outside in. ensure() would
            // synthesize unknown fields and let an edit create a misspelled path.
            let mut branch = vec![];
            let mut id = open;
            while !id.is_empty() && id != root {
                branch.push(id);
                id = parent(id);
            }
            for id in branch.into_iter().rev() {
                if tree.elements.contains_key(id) {
                    tree.expand(id)?
                }
            }
            for children in tree.children.values_mut() {
                children.sort_by_key(|s| slice(s).is_some())
            }
            return Ok(tree);
        }
        let mut pending: Vec<_> = tree.origins.keys().cloned().collect();
        while let Some(id) = pending.pop() {
            let src = &tree.origins[&id];
            let base = &tree.elements[src];
            if base["contentReference"].is_null()
                && base["type"][0]["code"] == "BackboneElement"
                && !tree.expanded.contains(&id)
            {
                tree.expand(&id)?;
                if let Some(children) = tree.children.get(&id) {
                    pending.extend(
                        children
                            .iter()
                            .filter(|s| tree.origins.contains_key(*s))
                            .cloned(),
                    );
                }
            }
        }
        tree.walk(root);
        Ok(tree)
    }
}

fn max(v: &Value) -> Option<u64> {
    match v.as_str()? {
        "*" => Some(u64::MAX),
        s => s.parse().ok(),
    }
}
fn fixed(s: &str) -> bool {
    s.strip_prefix("fixed")
        .or_else(|| s.strip_prefix("pattern"))
        .is_some_and(|k| k.starts_with(|c: char| c.is_ascii_uppercase()))
}
fn allowed(url: &str, targets: &[Value], profiles: &[Value]) -> bool {
    let matches = |s: &str| {
        targets.iter().any(|v| {
            v == s
                || v == s.split('|').next().unwrap()
                || v == "http://hl7.org/fhir/StructureDefinition/Resource"
        })
    };
    if matches(url) {
        return true;
    }
    let Some(p) = resolve(url, profiles) else {
        return !url.starts_with(HL7);
    };
    lineage(p, profiles).is_ok_and(|chain| {
        chain
            .iter()
            .any(|v| matches(text(&v["url"])) || matches(text(&v["baseDefinition"])))
    })
}
fn problems(chain: &[&Value], tree: &Tree) -> Vec<Value> {
    let profile = chain.last().unwrap();
    let root = chain[0];
    let ty = text(&profile["type"]);
    let mut out = vec![];
    let mut report = |id: &str, msg: &str| out.push(json!({"id":id,"message":msg}));
    let canonical = format!("{HL7}{ty}");
    if root["baseDefinition"] != canonical
        && root["baseDefinition"]
            != format!(
                "{canonical}|{}",
                root["fhirVersion"].as_str().unwrap_or("4.0.1")
            )
    {
        report(
            ty,
            &format!(
                "Missing parent profile or version: {}",
                text(&root["baseDefinition"])
            ),
        );
    }
    if chain.iter().any(|p| p["type"] != ty) {
        report(ty, "Parent profile has a different resource type.")
    }
    let mut checked = HashSet::new();
    let mut groups = std::collections::BTreeSet::new();
    for e in rows(profile) {
        let id = text(&e["id"]);
        let mut issue = |msg: &str| report(id, msg);
        if !checked.insert(id) {
            issue("Duplicate element ID.")
        }
        if tree.missing.iter().any(|s| s == id) || !tree.before.contains_key(id) {
            issue("Element path is unavailable in this base.");
            continue;
        }
        let b = &tree.before[id];
        let full = &tree.elements[id];
        if e["path"] != path(id) {
            issue("Path does not match the element ID.")
        }
        if let Some(name) = e["sliceName"].as_str()
            && Some(name) != slice(id)
        {
            issue("Slice name does not match the element ID.")
        }
        if full["min"].as_u64() < b["min"].as_u64() || max(&full["max"]) > max(&b["max"]) {
            issue("Cannot loosen inherited cardinality.")
        }
        if full["min"]
            .as_u64()
            .zip(max(&full["max"]))
            .is_none_or(|(min, max)| min > max)
        {
            issue("Invalid cardinality.")
        }
        if b["mustSupport"] == true && e["mustSupport"] == false {
            issue("Must Support is inherited.")
        }
        let types = list(&b["type"]);
        if !e["type"].is_null() && list(&e["type"]).is_empty() {
            issue("Type is not allowed by the base.")
        }
        for t in list(&e["type"]) {
            let Some(base) = types.iter().find(|x| datatype(x) == datatype(t)) else {
                if !types.is_empty() {
                    issue("Type is not allowed by the base.")
                }
                continue;
            };
            for key in ["profile", "targetProfile"] {
                let targets = list(&base[key]);
                if !targets.is_empty()
                    && list(&t[key])
                        .iter()
                        .any(|v| !allowed(text(v), targets, tree.profiles))
                {
                    issue(&format!(
                        "The {key} is outside the inherited type restriction."
                    ))
                }
            }
        }
        if !e["binding"].is_null() {
            if !list(&full["type"]).iter().any(|t| {
                matches!(
                    datatype(t),
                    "code"
                        | "Coding"
                        | "CodeableConcept"
                        | "CodeableReference"
                        | "Quantity"
                        | "string"
                        | "uri"
                )
            }) {
                issue("Select a coded element for the value set binding.")
            }
            let strength = |v: &Value| {
                ["example", "preferred", "extensible", "required"]
                    .iter()
                    .position(|s| v["binding"]["strength"] == *s)
            };
            if strength(full) < strength(b) {
                issue("Cannot weaken the inherited binding strength.")
            }
        }
        if let Some(n) = b["maxLength"].as_u64()
            && e["maxLength"].as_u64().is_some_and(|m| m > n)
        {
            issue("Cannot increase the inherited maximum length.")
        }
        let mut values = 0;
        for (key, v) in full
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(k, _)| fixed(k))
        {
            values += 1;
            if b.get(key).is_some_and(|old| old != v) {
                issue(&format!("Value conflicts with the inherited {key}."))
            }
            let suffix = key
                .trim_start_matches("fixed")
                .trim_start_matches("pattern");
            if !list(&full["type"]).is_empty()
                && !list(&full["type"])
                    .iter()
                    .any(|t| datatype(t).eq_ignore_ascii_case(suffix))
            {
                issue(&format!("{key} does not match the selected type."))
            }
        }
        if values > 1 {
            issue("Only one fixed or pattern value is allowed.")
        }
        let mut keys = HashSet::new();
        for constraint in list(&e["constraint"]) {
            let key = text(&constraint["key"]);
            if !keys.insert(key) {
                issue(&format!("Duplicate invariant key {key}."))
            }
            if list(&b["constraint"]).iter().any(|v| {
                v["key"] == key
                    && (v["severity"] != constraint["severity"]
                        || v["expression"] != constraint["expression"])
            }) {
                issue(&format!(
                    "Invariant {key} conflicts with the inherited definition."
                ))
            } else if tree
                .profiles
                .iter()
                .flat_map(rows)
                .flat_map(|row| list(&row["constraint"]))
                .any(|v| {
                    v["key"] == key
                        && ["severity", "human", "expression", "xpath"]
                            .iter()
                            .any(|k| v[k] != constraint[k])
                })
            {
                issue(&format!(
                    "Invariant {key} has conflicting FSH definitions in this project."
                ))
            }
        }
        if !full["slicing"].is_null() {
            groups.insert(id);
            if !e["slicing"].is_null() && !b["slicing"].is_null() {
                let old = &b["slicing"];
                let new = &full["slicing"];
                if old["discriminator"] != new["discriminator"] {
                    issue("Cannot change inherited slicing discriminators.")
                }
                if (old["rules"] == "closed" && new["rules"] != "closed")
                    || (old["rules"] == "openAtEnd" && new["rules"] == "open")
                {
                    issue("Cannot reopen an inherited slice group.")
                }
                if old["ordered"] == true && new["ordered"] != true {
                    issue("Inherited slicing order must be preserved.")
                }
            }
        }
        if slice(id).is_some() {
            let pid = parent(id);
            if tree
                .elements
                .get(pid)
                .is_none_or(|g| g["slicing"].is_null())
            {
                issue("Missing slicing definition.")
            }
            if b["sliceName"].is_null()
                && chain[..chain.len() - 1].iter().any(|p| {
                    rows(p)
                        .iter()
                        .any(|v| v["id"] == pid && v["slicing"]["rules"] == "closed")
                })
            {
                issue("Cannot add a slice to a closed inherited group.")
            }
        }
        let mut pid = parent(id);
        while !pid.is_empty() {
            if tree
                .elements
                .get(pid)
                .is_some_and(|v| !v["slicing"].is_null())
            {
                groups.insert(pid);
            }
            pid = parent(pid);
        }
    }
    for id in groups {
        let group = &tree.elements[id];
        let slices = tree
            .children
            .get(id)
            .into_iter()
            .flatten()
            .filter(|s| slice(s).is_some())
            .map(|s| &tree.elements[s])
            .collect::<Vec<_>>();
        let total = |key: &str| {
            slices
                .iter()
                .map(|s| s[key].as_u64().or_else(|| max(&s[key])).unwrap_or_default())
                .fold(0u64, u64::saturating_add)
        };
        if total("min") > max(&group["max"]).unwrap_or_default() {
            report(id, "Slice minima exceed the maximum.")
        }
        if group["slicing"]["rules"] == "closed"
            && total("max") < group["min"].as_u64().unwrap_or_default()
        {
            report(id, "Closed slices cannot meet the minimum.")
        }
        let ds = list(&group["slicing"]["discriminator"]);
        if ds.is_empty() || !ds.iter().all(|d| d["type"] == "value") {
            continue;
        }
        let mut seen = HashMap::new();
        for s in slices {
            let key = text(&s["id"]);
            let values = ds
                .iter()
                .map(|d| {
                    let discriminator = text(&d["path"]);
                    let field = if discriminator == "$this" {
                        Some(s)
                    } else {
                        tree.elements.get(&format!("{key}.{discriminator}"))
                    };
                    field
                        .and_then(Value::as_object)
                        .and_then(|o| o.iter().find(|(k, _)| fixed(k)))
                        .map(|(_, v)| v)
                        .or_else(|| {
                            (discriminator == "url" && s["type"][0]["code"] == "Extension")
                                .then_some(&s["type"][0]["profile"][0])
                        })
                })
                .collect::<Option<Vec<_>>>();
            if let Some(items) = values
                && items
                    .iter()
                    .all(|v| v.is_string() || v.is_number() || v.is_boolean())
                && let Some(prior) = seen.insert(json!(items).to_string(), key)
            {
                report(key, &format!("Duplicate discriminator value with {prior}."))
            }
        }
    }
    out
}

/// Element view shared with agent inspection, differential comparisons and
/// edit previews. An empty open path expands only authored elements.
pub(crate) struct Model {
    pub elements: HashMap<String, Value>,
    pub inherited: HashMap<String, Value>,
    pub children: HashMap<String, Vec<String>>,
    pub lineage: Vec<Value>,
    pub issues: Vec<Value>,
}
impl Model {
    pub fn base(&self, id: &str) -> &Value {
        self.inherited
            .get(id)
            .or_else(|| self.elements.get(id))
            .unwrap_or(&Value::Null)
    }
}

pub(crate) fn model(profile: &Value, profiles: &[Value], open: &str) -> Result<Model, String> {
    let chain = lineage(profile, profiles)?;
    let tree = Tree::assemble(&chain, profiles, None, Some(open))?;
    Ok(Model {
        issues: problems(&chain, &tree),
        elements: tree.elements,
        inherited: tree.before,
        children: tree.children,
        lineage: chain.iter().map(|p| p["url"].clone()).collect(),
    })
}

pub fn issues(profile: &Value, profiles: &[Value]) -> Vec<Value> {
    let check = || {
        let chain = lineage(profile, profiles)?;
        let tree = Tree::build(&chain, profiles, None)?;
        Ok::<_, String>(problems(&chain, &tree))
    };
    check().unwrap_or_else(|message| vec![json!({"id":profile["type"],"message":message})])
}

pub fn ordered(profile: &Value, profiles: &[Value]) -> Value {
    let mut result = profile.clone();
    if let Ok(tree) =
        lineage(profile, profiles).and_then(|chain| Tree::build(&chain, profiles, None))
        && let Some(items) = result
            .get_mut("differential")
            .and_then(|v| v.get_mut("element"))
            .and_then(Value::as_array_mut)
    {
        let rank: HashMap<_, _> = tree
            .order
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), i))
            .collect();
        items.sort_by_key(|v| rank.get(text(&v["id"])).copied().unwrap_or(usize::MAX));
        for row in items {
            if row["sliceName"].is_null()
                && let Some(name) = slice(text(&row["id"]))
            {
                row["sliceName"] = json!(name);
            }
        }
    }
    result
}

fn published(parents: &[&Value], pins: &Value) -> Result<Value, String> {
    let base = parents.last().ok_or("Missing parent.")?;
    let url = text(&base["url"]);
    let pin = &pins[url];
    let canonical = match base["version"].as_str() {
        Some(v) if !v.is_empty() => format!("{url}|{v}"),
        _ => url.into(),
    };
    let result = crate::desktop::worker(
        "packages",
        &json!({"action":"snapshot","name":pin["name"],"version":pin["version"],"url":canonical,"fhirVersion":base["fhirVersion"].as_str().unwrap_or("4.0.1")}),
    )?;
    if let Some(err) = result["error"].as_str() {
        return Err(err.into());
    }
    if result["profiles"] != json!(parents)
        || parents.iter().any(|p| {
            let key = text(&p["url"]);
            result["dependencies"][key] != pins[key]
        })
    {
        return Err("Installed package differs from the pinned parent chain.".into());
    }
    let mut unique = HashSet::new();
    let items = &result["snapshot"]["element"];
    if items[0]["id"] != base["type"]
        || list(items)
            .iter()
            .any(|row| !unique.insert(text(&row["id"])) || text(&row["path"]).is_empty())
    {
        return Err("No usable published parent snapshot.".into());
    }
    Ok(items.clone())
}

pub fn expand(profile: &Value, profiles: &[Value]) -> Result<Value, String> {
    expand_pinned(profile, profiles, &Value::Null)
}
pub fn expand_pinned(profile: &Value, profiles: &[Value], pins: &Value) -> Result<Value, String> {
    let chain = lineage(profile, profiles)?;
    let first_local = chain
        .iter()
        .position(|p| pins[text(&p["url"])].is_null())
        .unwrap_or(0);
    let mut tree = Tree::build(&chain, profiles, None)?;
    let published = if !tree.missing.is_empty() && first_local > 0 {
        Some(published(&chain[..first_local], pins)?)
    } else {
        None
    };
    let start = if published.is_some() { first_local } else { 0 };
    if let Some(base) = published.as_ref() {
        tree = Tree::build(&chain[start..], profiles, Some(list(base)))?;
        if list(base)
            .iter()
            .any(|row| !tree.order.iter().any(|id| row["id"] == id.as_str()))
        {
            return Err("Incomplete parent snapshot tree.".into());
        }
    }
    for (idx, p) in chain.iter().enumerate() {
        if idx + 1 != chain.len() && !pins[text(&p["url"])].is_null() {
            continue;
        }
        let own;
        let layer = if idx + 1 == chain.len() {
            &tree
        } else {
            own = Tree::build(&chain[start..=idx], profiles, published.as_ref().map(list))?;
            &own
        };
        if let Some(problem) = problems(&chain[..=idx], layer).first() {
            return Err(format!(
                "Resolve {} in {} before generating a snapshot. {}",
                text(&problem["id"]),
                text(&p["name"]),
                text(&problem["message"])
            ));
        }
    }
    if let Some(id) = tree.missing.first() {
        return Err(format!("Cannot expand {id} in this release."));
    }
    let mut items = vec![];
    for id in &tree.order {
        let e = tree.elements.remove(id).ok_or("Missing snapshot row")?;
        if e["base"].is_null() || !e["min"].is_u64() || !e["max"].is_string() {
            return Err(format!("Incomplete base element {id}"));
        }
        items.push(e);
    }
    for id in tree.layers.keys() {
        if tree.elements.contains_key(*id) {
            return Err(format!("Unresolved differential element {id}"));
        }
    }
    let mut result = profile.clone();
    result["snapshot"] = json!({"element":items});
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patient(id: &str, release: &str) -> Value {
        json!({"resourceType":"StructureDefinition","id":id,"name":id,"kind":"resource","derivation":"constraint",
          "type":"Patient","fhirVersion":release,"url":format!("https://example.org/StructureDefinition/{id}"),
          "baseDefinition":format!("{HL7}Patient"),"differential":{"element":[]}})
    }

    #[test]
    fn inherits_edited_rules_and_discards_stale_snapshots() {
        for release in ["4.0.1", "5.0.0", "6.0.0-ballot5"] {
            let mut base = patient("Base", release);
            base["version"] = "1".into();
            base["differential"]["element"] =
                json!([{"id":"Patient.name","path":"Patient.name","min":1}]);
            let mut child = patient("Child", release);
            child["baseDefinition"] = format!("{}|1", text(&base["url"])).into();
            child["snapshot"] = json!({"element":[{"id":"Patient.name","min":0}]});
            child["differential"]["element"] =
                json!([{"id":"Patient.name","path":"Patient.name","mustSupport":true}]);
            let profiles = [base, child];
            let actual = expand(&profiles[1], &profiles).unwrap();
            let row = list(&actual["snapshot"]["element"])
                .iter()
                .find(|v| v["id"] == "Patient.name")
                .unwrap();
            assert_eq!(row["min"], 1);
            assert_eq!(row["mustSupport"], true);
            assert_eq!(profiles[1]["snapshot"]["element"][0]["min"], 0);
        }
    }

    #[test]
    fn cycles_and_mixed_releases_are_not_expandable() {
        let mut first = patient("Base", "4.0.1");
        let mut second = patient("Child", "5.0.0");
        assert!(core(&[first.clone(), second.clone()]).is_err());
        second["fhirVersion"] = "4.0.1".into();
        first["baseDefinition"] = second["url"].clone();
        second["baseDefinition"] = first["url"].clone();
        let profiles = [first, second];
        assert!(
            expand(&profiles[1], &profiles)
                .unwrap_err()
                .contains("Circular")
        );
    }
}
