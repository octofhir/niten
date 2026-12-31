use super::*;

const FIELDS: &[&str] = &[
    "short",
    "definition",
    "comment",
    "requirements",
    "meaningWhenMissing",
    "orderMeaning",
    "label",
    "sliceIsConstraining",
    "maxLength",
    "isSummary",
    "isModifier",
    "isModifierReason",
];
const REFERENCE_TYPES: &[&str] = &["Reference", "canonical", "CodeableReference"];

fn element_id(e: &Value) -> String {
    if present(&e["id"]) {
        return text(&e["id"]).into();
    }
    let mut id = text(&e["path"]).to_owned();
    if !id.is_empty() && present(&e["sliceName"]) {
        id.push(':');
        id.push_str(text(&e["sliceName"]));
    }
    id
}
fn card_value(v: &Value, default: &str) -> String {
    if v.is_null() {
        default.into()
    } else {
        v.as_str()
            .map(str::to_owned)
            .or_else(|| literal(v, false))
            .unwrap_or_default()
    }
}

impl Writer<'_> {
    pub(super) fn elements(&mut self, sd: &Value, inherited: &HashSet<&str>) {
        static ID: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
                r"^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_-]+(?:\[x\])?",
                r"(?::[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*)?)*$"
            ))
            .unwrap()
        });
        // Match snapshot expansion bounds before walking nested reslices.
        let valid_id = |id: &str| {
            id.len() <= 600
                && id.matches(['.', ':', '/']).count() <= 64
                && ID.is_match(id)
                && id.split('.').next() == sd["type"].as_str()
        };
        let rows = self.records("differential.element", sd["differential"].get("element"));
        let mut elements: Vec<_> = rows.iter().map(|e| (element_id(e), e)).collect();
        // A slice inherits flags at materialization. Emit explicit flags on
        // its children first, then apply the corresponding shared flags.
        let mut shared = HashSet::new();
        let mut deferred = vec![];
        for (id, e) in &elements {
            if e["mustSupport"] != true || !valid_id(id) {
                continue;
            }
            let mut base = id.clone();
            while let Some(start) = base.rfind([':', '/']) {
                let end = base[start..].find('.').map_or(base.len(), |n| start + n);
                base.replace_range(start..end, "");
                shared.insert(base.clone());
            }
        }
        // Stable order for siblings is significant in ordered slicing.
        elements.sort_by_cached_key(|(id, _)| id.matches(['.', ':', '/']).count());
        for (id, e) in elements {
            self.current = if id.is_empty() {
                text(&sd["type"]).to_owned()
            } else {
                id.clone()
            };
            if !valid_id(&id) {
                self.unsupported("element", e);
                continue;
            }
            let expected = id
                .split('.')
                .map(|s| s.split(':').next().unwrap_or_default())
                .collect::<Vec<_>>()
                .join(".");
            if present(&e["path"]) && e["path"] != expected {
                self.unsupported(&format!("{id}.path"), &e["path"])
            }
            let path = path_of(&id);
            let last = id.rsplit('.').next().unwrap_or_default();
            let slice = last.split_once(':').map(|(_, s)| s);
            let declare = slice.is_some_and(|s| !last.contains("[x]") || s.contains('/'))
                && !inherited.contains(id.as_str());
            let types = self.records(&format!("{id}.type"), e.get("type"));
            let ms = if e["mustSupport"] == true {
                if shared.contains(&id) {
                    deferred.push(format!("* {path} MS"));
                    ""
                } else {
                    " MS"
                }
            } else {
                ""
            };
            let min = &e["min"];
            let max = &e["max"];
            let valid = (min.is_null()
                || min.as_f64().is_some_and(|v| v.fract() == 0.0 && v >= 0.0))
                && (max.is_null()
                    || max == "*"
                    || max.is_u64()
                    || (!text(max).is_empty() && text(max).bytes().all(|b| b.is_ascii_digit())));
            if !valid {
                let mut bounds = json!({});
                for field in ["min", "max"] {
                    if let Some(v) = e.get(field) {
                        bounds[field] = v.clone()
                    }
                }
                self.unsupported(&format!("{id}.cardinality"), &bounds);
            }
            if present(&e["sliceName"]) && e["sliceName"].as_str() != slice {
                self.unsupported(&format!("{id}.sliceName"), &e["sliceName"]);
            }
            let mut named = false;
            if declare {
                let (group, label) = id.rsplit_once([':', '/']).unwrap();
                let mut entry = label.to_owned();
                if let [t] = types
                    && t["code"] == "Extension"
                    && let [profile] = list(&t["profile"])
                    && token(text(profile))
                {
                    named = true;
                    entry = format!("{} named {label}", self.reference(text(profile)));
                }
                if valid {
                    self.rule(
                        &path_of(group),
                        format!(
                            "contains {entry} {}..{}{ms}",
                            card_value(min, "0"),
                            card_value(max, "*")
                        ),
                    );
                }
            } else if valid && (!min.is_null() || !max.is_null()) {
                self.rule(
                    &path,
                    format!("{}..{}{ms}", card_value(min, ""), card_value(max, "")),
                );
            } else if !ms.is_empty() {
                self.rule(&path, "MS")
            }
            if e["mustSupport"] == false {
                self.rule(&path, "^mustSupport = false")
            }
            if !e["mustSupport"].is_null() && !e["mustSupport"].is_boolean() {
                self.unsupported(&format!("{id}.mustSupport"), &e["mustSupport"]);
            }
            if let Some(s) = e.get("slicing") {
                self.slicing(&id, &path, s)
            }
            self.types(&id, &path, types, named);
            if present(&e["binding"]) {
                self.binding(&id, &path, &e["binding"])
            }
            for &key in FIELDS {
                let v = &e[key];
                if v.is_null() {
                    continue;
                }
                if let Some(value) = literal(v, false) {
                    self.rule(&path, format!("^{key} = {value}"))
                } else {
                    self.unsupported(&format!("{id}.{key}"), v)
                }
            }
            for c in self.records(&format!("{id}.constraint"), e.get("constraint")) {
                self.invariant(&id, &path, c);
            }
            for (key, v) in e.as_object().unwrap() {
                if FIELDS.contains(&key.as_str())
                    || matches!(
                        key.as_str(),
                        "id" | "path"
                            | "sliceName"
                            | "min"
                            | "max"
                            | "mustSupport"
                            | "type"
                            | "slicing"
                            | "constraint"
                            | "binding"
                    )
                {
                    continue;
                }
                self.value(&id, &path, key, v);
            }
        }
        self.lines.extend(deferred.into_iter().rev());
    }

    fn slicing(&mut self, id: &str, path: &str, s: &Value) {
        let prefix = format!("{id}.slicing");
        if !s.is_object() {
            self.unsupported(&prefix, s);
            return;
        }
        let discriminators =
            self.records(&format!("{prefix}.discriminator"), s.get("discriminator"));
        for (i, d) in discriminators.iter().enumerate() {
            let key = format!("slicing.discriminator[{i}]");
            if text(&d["type"]).is_empty() || text(&d["path"]).is_empty() {
                self.unsupported(&format!("{id}.{key}"), d);
                continue;
            }
            self.rule(path, format!("^{key}.type = {}", code(text(&d["type"]))));
            self.rule(path, format!("^{key}.path = {}", quote(text(&d["path"]))));
            self.extras(d, &["type", "path"], &format!("{id}.{key}"));
        }
        if let Some(ordered) = s["ordered"].as_bool() {
            self.rule(path, format!("^slicing.ordered = {ordered}"));
        } else if !s["ordered"].is_null() {
            self.unsupported(&format!("{prefix}.ordered"), &s["ordered"]);
        }
        if present(&s["description"]) {
            self.rule(
                path,
                format!("^slicing.description = {}", quote(text(&s["description"]))),
            )
        }
        if present(&s["rules"]) {
            self.rule(
                path,
                format!("^slicing.rules = {}", code(text(&s["rules"]))),
            )
        }
        self.extras(
            s,
            &["discriminator", "rules", "ordered", "description"],
            &prefix,
        );
    }

    fn types(&mut self, id: &str, path: &str, types: &[Value], named: bool) {
        let mut options = vec![];
        for t in types {
            let code = text(&t["code"]);
            let reference = REFERENCE_TYPES.contains(&code);
            let profiles = list(&t["profile"]);
            let targets = list(&t["targetProfile"]);
            let mut fields = vec!["code", "profile", "targetProfile", "extension"];
            if reference {
                fields.extend(["aggregation", "versioning"])
            }
            for k in ["profile", "targetProfile"] {
                if !t[k].is_null() && !t[k].is_array() {
                    self.unsupported(&format!("{id}.type.{k}"), &t[k])
                }
            }
            self.extras(t, &fields, &format!("{id}.type"));
            if named {
                if !targets.is_empty() {
                    self.unsupported(&format!("{id}.type.targetProfile"), &t["targetProfile"])
                }
                continue;
            }
            if !token(code)
                || !profiles.iter().chain(targets).all(|u| token(text(u)))
                || (!reference && !targets.is_empty())
            {
                self.unsupported(&format!("{id}.type"), t);
            } else if !targets.is_empty() {
                let names = targets
                    .iter()
                    .map(|u| self.reference(text(u)))
                    .collect::<Vec<_>>();
                options.push(format!("{code}({})", names.join(" or ")));
                if !profiles.is_empty() {
                    self.unsupported(&format!("{id}.type.profile"), &t["profile"])
                }
            } else if profiles.is_empty() {
                options.push(code.to_owned());
            } else {
                options.extend(profiles.iter().map(|u| self.reference(text(u))));
            }
        }
        if !options.is_empty() {
            self.rule(path, format!("only {}", options.join(" or ")))
        }
        // FSH resolves names to bare URLs. Restore the version pins after
        // selecting the types, including pins on named extensions.
        for (i, t) in types.iter().enumerate() {
            for key in ["extension", "aggregation", "versioning"] {
                if key != "extension" && !REFERENCE_TYPES.contains(&text(&t["code"])) {
                    continue;
                }
                if let Some(v) = t.get(key) {
                    self.caret(path, &format!("type[{i}].{key}"), v)
                }
            }
            for field in ["profile", "targetProfile"] {
                for (j, u) in list(&t[field]).iter().enumerate() {
                    let url = text(u);
                    if token(url) && url.contains('|') && self.reference(url) != url {
                        self.rule(path, format!("^type[{i}].{field}[{j}] = {}", quote(url)));
                    }
                }
            }
        }
    }

    fn binding(&mut self, id: &str, path: &str, b: &Value) {
        let url = text(&b["valueSet"]);
        let strength = text(&b["strength"]);
        if !token(url)
            || !matches!(
                strength,
                "required" | "extensible" | "preferred" | "example"
            )
        {
            self.unsupported(&format!("{id}.binding"), b);
            return;
        }
        self.rule(path, format!("from {url} ({strength})"));
        if present(&b["description"]) {
            self.rule(
                path,
                format!("^binding.description = {}", quote(text(&b["description"]))),
            );
        }
        let mut fields = vec!["valueSet", "strength", "description"];
        for key in ["extension", "additional"] {
            if key == "additional" && self.release == R4 {
                continue;
            }
            fields.push(key);
            if !b[key].is_null() {
                self.caret(path, &format!("binding.{key}"), &b[key])
            }
        }
        self.extras(b, &fields, &format!("{id}.binding"));
    }

    fn invariant(&mut self, id: &str, path: &str, c: &Value) {
        let key = text(&c["key"]);
        let severity = text(&c["severity"]);
        let human = text(&c["human"]);
        if !valid_id(key) || human.is_empty() || !matches!(severity, "error" | "warning") {
            self.unsupported(&format!("{id}.constraint"), c);
            return;
        }
        let mut declaration = format!(
            "Invariant: {key}\nDescription: {}\nSeverity: #{}",
            quote(human),
            severity
        );
        for (field, keyword) in [("expression", "Expression"), ("xpath", "XPath")] {
            if present(&c[field]) {
                declaration.push_str(&format!("\n{keyword}: {}", quote(text(&c[field]))))
            }
        }
        if let Some(i) = self.invariant_index.get(key) {
            if self.invariants[*i] != declaration {
                self.unsupported(&format!("{id}.constraint"), c);
                return;
            }
        } else {
            self.invariant_index
                .insert(key.into(), self.invariants.len());
            self.invariants.push(declaration);
        }
        if path == "." {
            self.lines.push(format!("* obeys {key}"))
        } else {
            self.rule(path, format!("obeys {key}"))
        }
        let mut fields = vec!["key", "human", "severity", "expression", "xpath"];
        if c["source"] == *self.url {
            fields.push("source")
        }
        self.extras(c, &fields, &format!("{id}.constraint"));
    }

    fn value(&mut self, id: &str, path: &str, key: &str, v: &Value) {
        let limit = key
            .strip_prefix("minValue")
            .or_else(|| key.strip_prefix("maxValue"));
        if matches!(
            key,
            "extension" | "mapping" | "example" | "code" | "condition"
        ) || (key == "alias"
            && v.is_array()
            && list(v)
                .iter()
                .all(|s| s.as_str().is_some_and(|s| !s.contains(['\r', '\n']))))
            || matches!(
                limit,
                Some(
                    "Date"
                        | "DateTime"
                        | "Instant"
                        | "Time"
                        | "Decimal"
                        | "Integer"
                        | "PositiveInt"
                        | "UnsignedInt"
                        | "Quantity"
                )
            )
            || (self.release != R4 && limit == Some("Integer64"))
        {
            self.caret(path, key, v);
            return;
        }
        let kind = key
            .strip_prefix("fixed")
            .or_else(|| key.strip_prefix("pattern"));
        match kind {
            Some(
                "Base64Binary" | "Boolean" | "Canonical" | "Code" | "Date" | "DateTime" | "Decimal"
                | "Id" | "Instant" | "Integer" | "Markdown" | "Oid" | "PositiveInt" | "String"
                | "Time" | "UnsignedInt" | "Uri" | "Url" | "Uuid",
            ) => {
                if let Some(value) = literal(v, key.ends_with("Code")) {
                    if path.ends_with("[x]") {
                        self.rule(path, format!("^{key} = {value}"));
                    } else {
                        let suffix = if key.starts_with("fixed") {
                            " (exactly)"
                        } else {
                            ""
                        };
                        self.rule(path, format!("= {value}{suffix}"));
                    }
                    return;
                }
            }
            Some(
                "Coding" | "CodeableConcept" | "CodeableReference" | "Quantity" | "Identifier"
                | "Reference",
            ) => {
                self.caret(path, key, v);
                return;
            }
            _ => {}
        }
        self.unsupported(&format!("{id}.{key}"), v);
    }
}
