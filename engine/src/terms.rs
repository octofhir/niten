use crate::remote::Remote;
use async_trait::async_trait;
use octofhir_fhir_model::{
    error::{ModelError, Result as ModelResult},
    terminology::*,
};
use octofhir_fhirschema::{
    ValidationError,
    terminology::{CodeValidationResult, TerminologyError, TerminologyResult, TerminologyService},
};
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashMap},
    sync::Mutex,
};
use term_squid_core::{Canonical, Compose, PreparedSystem, Snapshot};

type Key = (String, Option<String>, String);
pub struct Catalog {
    sets: HashMap<String, Value>,
    systems: HashMap<String, Value>,
    remote: Option<Remote>,
    cache: Mutex<HashMap<Key, Option<bool>>>,
    skipped: Mutex<BTreeSet<String>>,
}
impl std::fmt::Debug for Catalog {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Niten terminology")
    }
}
fn resolve<'a>(map: &'a HashMap<String, Value>, id: &Canonical) -> Option<&'a Value> {
    let r = map.get(&id.url)?;
    if id.version.as_deref().is_some_and(|v| r["version"] != v) {
        return None;
    }
    Some(r)
}
fn expanded(
    entries: &[Value],
    system: Option<&str>,
    code: &str,
    total: &mut usize,
) -> Option<bool> {
    let mut found = false;
    for c in entries {
        if let Some(value) = c["code"].as_str() {
            *total += 1;
            found |=
                value == code && system.is_none_or(|s| c["system"] == s) && c["abstract"] != true;
        }
        if let Some(children) = c["contains"].as_array() {
            found |= expanded(children, system, code, total)?;
        }
    }
    Some(found)
}
impl Catalog {
    pub fn new(embedded: &str, resources: Vec<Value>, server: &str) -> Result<Self, String> {
        let mut sets = HashMap::new();
        let mut systems = HashMap::new();
        let core: Vec<Value> = serde_json::from_str(embedded)
            .map_err(|e| format!("Invalid embedded terminology catalog: {e}"))?;
        // A workspace may provide a full replacement for a compact core projection.
        let mut seen = BTreeSet::new();
        let core_len = core.len();
        for (index, r) in core.into_iter().chain(resources).enumerate() {
            let url = r["url"]
                .as_str()
                .filter(|u| !u.is_empty() && !u.contains('|'))
                .ok_or("Invalid terminology URL")?
                .to_string();
            let map = match r["resourceType"].as_str() {
                Some("ValueSet") => &mut sets,
                Some("CodeSystem") => &mut systems,
                _ => return Err("Expected ValueSet or CodeSystem".into()),
            };
            if index >= core_len
                && !seen.insert((r["resourceType"].as_str().unwrap().to_string(), url.clone()))
            {
                return Err(format!("Duplicate terminology resource {url}"));
            }
            map.insert(url, r);
        }
        Ok(Self {
            sets,
            systems,
            remote: if server.is_empty() {
                None
            } else {
                Some(Remote::new(server)?)
            },
            cache: Mutex::default(),
            skipped: Mutex::default(),
        })
    }
    pub fn drain(&self, warnings: &[ValidationError]) -> BTreeSet<String> {
        let mut skipped = std::mem::take(&mut *self.skipped.lock().unwrap());
        // FHIRPath reports an unavailable lookup immediately. For bindings
        // only a final service warning means the concept remains unresolved.
        for issue in warnings {
            if issue.error_type == "VS1008"
                && let Some(url) = issue.expected.as_ref().and_then(Value::as_str)
            {
                skipped.insert(url.to_owned());
            }
        }
        skipped
    }
    fn local(&self, id: &Canonical, system: Option<&str>, code: &str) -> Option<bool> {
        let vs = resolve(&self.sets, id)?;
        if let Some(items) = vs["expansion"]["contains"].as_array() {
            let mut total = 0;
            let found = expanded(items, system, code, &mut total)?;
            let exp = &vs["expansion"];
            if found {
                return Some(true);
            }
            let reported = exp["total"].as_u64();
            let partial = exp["offset"].as_u64().unwrap_or(0) != 0
                || reported.is_some_and(|n| n != total as u64)
                || exp["parameter"].as_array().is_some_and(|params| {
                    params.iter().any(|p| match p["name"].as_str() {
                        Some("filter") => true,
                        Some("offset") => p["valueInteger"] != 0,
                        Some("count") => reported.is_none(),
                        _ => false,
                    })
                });
            return (!partial).then_some(false);
        }
        let compose: Compose = serde_json::from_value(vs["compose"].clone()).ok()?;
        let (_, imports) = compose.references().ok()?;
        // A finite, explicit list can stand alone without a local copy of the entire code system.
        if compose.exclude.is_empty()
            && compose.inactive.is_none()
            && imports.is_empty()
            && compose.include.iter().all(|s| {
                !s.concept.is_empty()
                    && s.filter.is_empty()
                    && s.system
                        .as_ref()
                        .is_some_and(|u| !self.systems.contains_key(u))
            })
        {
            return Some(compose.include.iter().any(|s| {
                system.is_none_or(|u| s.system.as_deref() == Some(u))
                    && s.concept.iter().any(|c| c.code == code)
            }));
        }
        let members = self.snapshot(id, compose)?.expand(id).ok()?;
        Some(members.values().any(|m| {
            !m.abstract_code
                && system.is_none_or(|s| m.system == s)
                && (m.code == code
                    || !m.case_sensitive && m.code.to_lowercase() == code.to_lowercase())
        }))
    }
    fn snapshot(&self, id: &Canonical, root: Compose) -> Option<Snapshot> {
        let mut snapshot = Snapshot::default();
        let mut pending = vec![id.clone()];
        let mut first = Some(root);
        while let Some(key) = pending.pop() {
            if snapshot.value_sets.contains_key(&key) {
                continue;
            }
            if snapshot.value_sets.len() >= term_squid_core::MAX_RESOURCES {
                return None;
            }
            let compose: Compose = match first.take() {
                Some(root) => root,
                None => {
                    serde_json::from_value(resolve(&self.sets, &key)?["compose"].clone()).ok()?
                }
            };
            let (systems, imports) = compose.references().ok()?;
            for cs in systems {
                if snapshot.systems.len() + snapshot.value_sets.len()
                    >= term_squid_core::MAX_RESOURCES
                {
                    return None;
                }
                if snapshot.systems.contains_key(&cs) {
                    continue;
                }
                let raw = resolve(&self.systems, &cs)?;
                if raw["content"] != "complete" {
                    return None;
                }
                let sys = PreparedSystem::prepare_for_r4(serde_json::from_value(raw.clone()).ok()?)
                    .ok()?;
                snapshot.systems.insert(cs, sys);
            }
            pending.extend(imports);
            snapshot.value_sets.insert(key, compose);
        }
        Some(snapshot)
    }

    pub fn preview(&self, url: &str) -> Result<Value, String> {
        let id = Canonical::parse(url, None).map_err(|_| "Invalid value set URL")?;
        let vs = resolve(&self.sets, &id).ok_or("Unknown value set")?;
        let compose: Compose = serde_json::from_value(vs["compose"].clone())
            .map_err(|_| "Expected a supported composition")?;
        let snapshot = self.snapshot(&id, compose).ok_or("Cannot expand locally. Check versions, filters and availability of complete code systems and referenced value sets.")?;
        let members = snapshot
            .expand(&id)
            .map_err(|e| format!("Local expansion failed: {e}"))?;
        Ok(
            serde_json::json!({"total":members.len(),"members":members.values().take(500).collect::<Vec<_>>() }),
        )
    }
    async fn lookup(&self, url: &str, system: Option<&str>, code: &str) -> Option<bool> {
        let key = (url.to_string(), system.map(str::to_owned), code.to_string());
        if let Some(cached) = self.cache.lock().unwrap().get(&key) {
            return *cached;
        }
        let id = Canonical::parse(url, None).ok()?;
        let mut answer = self.local(&id, system, code);
        if answer.is_none()
            && let Some(server) = &self.remote
        {
            answer = server.validate(&id, system, code).await
        }
        self.cache.lock().unwrap().insert(key, answer);
        answer
    }
}
fn unavailable() -> ModelError {
    ModelError::ValidationError {
        message: "Terminology operation unavailable".into(),
    }
}
// Both adapters share the same lookup cache and optional remote fallback.
// A binding may try several codings before finding a member, so an individual
// inconclusive lookup must not mark the entire example incomplete.
#[async_trait]
impl TerminologyService for Catalog {
    async fn validate_code(
        &self,
        url: &str,
        code: &str,
        system: Option<&str>,
    ) -> TerminologyResult<CodeValidationResult> {
        match self.lookup(url, system, code).await {
            Some(true) => Ok(CodeValidationResult::valid()),
            Some(false) => Ok(CodeValidationResult::invalid()),
            None => Err(TerminologyError::ServiceUnavailable {
                message: unavailable().to_string(),
            }),
        }
    }
}

#[async_trait]
impl TerminologyProvider for Catalog {
    async fn validate_code_vs(
        &self,
        url: &str,
        system: Option<&str>,
        code: &str,
        _: Option<&str>,
    ) -> ModelResult<ValidationResult> {
        let Some(result) = self.lookup(url, system, code).await else {
            self.skipped.lock().unwrap().insert(url.to_string());
            return Err(unavailable());
        };
        Ok(ValidationResult {
            result,
            display: None,
            message: None,
        })
    }
    async fn validate_code(
        &self,
        code: &str,
        system: &str,
        version: Option<&str>,
    ) -> ModelResult<bool> {
        let id = Canonical::parse(system, version).map_err(|_| unavailable())?;
        let raw = resolve(&self.systems, &id).ok_or_else(unavailable)?;
        let cs = PreparedSystem::prepare_for_r4(
            serde_json::from_value(raw.clone()).map_err(|_| unavailable())?,
        )
        .map_err(|_| unavailable())?;
        Ok(cs.concept(code).is_some())
    }
    async fn expand_valueset(
        &self,
        _: &str,
        _: Option<&ExpansionParameters>,
    ) -> ModelResult<ValueSetExpansion> {
        Err(unavailable())
    }
    async fn translate_code(
        &self,
        _: &str,
        _: &str,
        _: Option<&str>,
    ) -> ModelResult<TranslationResult> {
        Err(unavailable())
    }
    async fn lookup_code(
        &self,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: Option<Vec<&str>>,
    ) -> ModelResult<LookupResult> {
        Err(unavailable())
    }
    async fn subsumes(&self, _: &str, _: &str, _: &str) -> ModelResult<SubsumptionResult> {
        Err(unavailable())
    }
    async fn test_connection(&self) -> ModelResult<ConnectionStatus> {
        Err(unavailable())
    }
}
