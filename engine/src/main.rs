mod complex;
pub(crate) mod remote;
mod terms;
use octofhir_fhirpath::{FhirPathEngine, evaluator::create_function_registry};
use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::Arc;

use octofhir_fhirschema::{
    FhirSchema, FhirSchemaErrorCode, FhirSchemaModelProvider, FhirValidator, FhirVersion,
    StructureDefinition, get_schemas, translate,
};
use serde::Deserialize;
use serde_json::{Value, json};

// The translator omits fhirVersion from its StructureDefinition type.
// Keep the release separate from each profile's own business version.
#[derive(Deserialize)]
struct Profile {
    #[serde(rename = "fhirVersion")]
    fhir_version: Option<String>,
    #[serde(flatten)]
    definition: StructureDefinition,
}

#[derive(Deserialize)]
struct Request {
    #[serde(rename = "fhirVersion")]
    fhir_version: Option<String>,
    #[serde(default)]
    expand: bool,
    profiles: Vec<Profile>,
    url: String,
    examples: Vec<Value>,
    #[serde(default)]
    terminology: Vec<Value>,
    #[serde(default, rename = "txServer")]
    tx_server: String,
}

struct Release {
    version: FhirVersion,
    terminology: &'static str,
}

fn release(request: &Request) -> Result<Release, String> {
    let mut selected = request.fhir_version.as_deref();
    for (index, profile) in request.profiles.iter().enumerate() {
        if let Some(version) = profile.fhir_version.as_deref() {
            if let Some(expected) = selected
                && expected != version
            {
                return Err(format!(
                    "Mixed FHIR versions: profiles[{index}].fhirVersion is {version}, expected {expected}"
                ));
            }
            selected = Some(version);
        }
    }
    let (version, terminology) = match selected.unwrap_or("4.0.1") {
        "4.0.1" => (FhirVersion::R4, include_str!("r4-terms.json")),
        "5.0.0" => (FhirVersion::R5, include_str!("r5-terms.json")),
        "6.0.0-ballot5" => (FhirVersion::R6, include_str!("r6-terms.json")),
        other => {
            return Err(format!(
                "Unsupported FHIR version: {other}. Expected 4.0.1, 5.0.0 or 6.0.0-ballot5"
            ));
        }
    };
    Ok(Release {
        version,
        terminology,
    })
}

type Schemas = HashMap<String, Arc<FhirSchema>>;

fn register(schemas: &mut Schemas, schema: Arc<FhirSchema>) {
    if let Some(version) = &schema.version {
        schemas.insert(format!("{}|{version}", schema.url), Arc::clone(&schema));
    }
    schemas.insert(schema.url.clone(), schema);
}

fn registry(core: &HashMap<String, FhirSchema>, profiles: Vec<Profile>) -> Result<Schemas, String> {
    let mut schemas = Schemas::new();
    for (name, schema) in core {
        let schema = Arc::new(schema.clone());
        schemas.insert(name.clone(), Arc::clone(&schema));
        register(&mut schemas, schema);
    }
    for (index, profile) in profiles.into_iter().enumerate() {
        let definition = profile.definition;
        if definition.resource_type != "StructureDefinition"
            || definition.url.trim().is_empty()
            || definition.url.contains('|')
        {
            return Err(format!(
                "profiles[{index}] must be a StructureDefinition with an unversioned URL"
            ));
        }
        if definition.snapshot.is_some() && definition.differential.is_none() {
            return Err(format!(
                "profiles[{index}] needs a differential for translation"
            ));
        }
        if definition.derivation.as_deref() == Some("constraint")
            && definition.base_definition.is_none()
        {
            return Err(format!("profiles[{index}] needs a baseDefinition"));
        }
        if schemas.contains_key(&definition.url) {
            return Err(format!("Duplicate profile URL: {}", definition.url));
        }
        let schema = translate(definition, None)
            .map_err(|err| format!("Cannot translate profiles[{index}]: {err}"))?;
        // Profiles of Patient must not replace the Patient type in the core model.
        register(&mut schemas, Arc::new(schema));
    }
    Ok(schemas)
}

fn lineage<'a>(schemas: &'a Schemas, url: &str) -> Result<Vec<&'a Arc<FhirSchema>>, String> {
    let mut current = schemas
        .get(url)
        .ok_or_else(|| format!("Unknown profile: {url}"))?;
    // The compiler stops silently at an unresolved or circular base.
    let mut chain = vec![current];
    let mut seen = HashSet::new();
    while let Some(base) = current.base.as_deref() {
        if !seen.insert(current.url.as_str()) {
            return Err(format!("Cyclic baseDefinition: {}", current.url));
        }
        let parent = schemas
            .get(base)
            .ok_or_else(|| format!("Unknown baseDefinition: {base}"))?;
        // Specializations such as Patient -> DomainResource can change type.
        if current.derivation.as_deref() == Some("constraint")
            && current.type_name != parent.type_name
        {
            return Err(format!(
                "Incompatible baseDefinition for {}: expected {}, found {} at {base}",
                current.url, current.type_name, parent.type_name
            ));
        }
        current = parent;
        chain.push(current);
    }
    Ok(chain)
}

fn required_extension_values(schemas: &Schemas) -> Result<HashSet<String>, String> {
    let mut urls = HashSet::new();
    for (url, schema) in schemas {
        if schema.type_name == "Extension"
            && lineage(schemas, url)?
                .iter()
                .any(|s| s.required.iter().flatten().any(|key| key == "value"))
        {
            urls.insert(url.clone());
        }
    }
    Ok(urls)
}

// FHIRSchema checks the type of nested extension values, but skips the
// extension when no value is present. Primitive metadata alone is allowed.
fn check_extensions(
    node: &Value,
    required: &HashSet<String>,
    components: &complex::Rules,
    path: &mut Vec<String>,
    errors: &mut Vec<Value>,
) {
    let Some(fields) = node.as_object() else {
        return;
    };
    for (name, field) in fields {
        if let Some(items) = field.as_array() {
            for (index, item) in items
                .iter()
                .enumerate()
                .filter(|(_, item)| item.is_object())
            {
                path.push(format!("{name}[{index}]"));
                if matches!(name.as_str(), "extension" | "modifierExtension")
                    && let Some(url) = item.get("url").and_then(Value::as_str)
                    && required.contains(url)
                    && let Some(extension) = item.as_object()
                    && !extension.iter().any(|(key, value)| {
                        key.strip_prefix('_').unwrap_or(key).starts_with("value")
                            && !value.is_null()
                    })
                {
                    errors.push(json!({
                        "type":FhirSchemaErrorCode::CardinalityViolation.to_string(),
                        "path":path, "message":format!("Extension {url} requires value[x]")
                    }));
                }
                if matches!(name.as_str(), "extension" | "modifierExtension")
                    && let Some(url) = item["url"].as_str()
                {
                    complex::validate(item, url, components, path, errors)
                }
                check_extensions(item, required, components, path, errors);
                path.pop();
            }
        } else if field.is_object() {
            path.push(name.clone());
            check_extensions(field, required, components, path, errors);
            path.pop();
        }
    }
}

async fn run(mut request: Request) -> Result<Value, String> {
    let release = release(&request)?;
    if request.expand {
        let catalog = terms::Catalog::new(release.terminology, request.terminology, "")?;
        return catalog.preview(&request.url);
    }
    let core = get_schemas(release.version);
    if core.is_empty() {
        return Err(format!(
            "Missing embedded {:?} schemas in this build",
            release.version
        ));
    }
    let catalog = Arc::new(terms::Catalog::new(
        release.terminology,
        request.terminology,
        &request.tx_server,
    )?);
    let model = Arc::new(FhirSchemaModelProvider::from_embedded(release.version));
    let engine = FhirPathEngine::new(Arc::new(create_function_registry()), model)
        .await
        .map_err(|e| e.to_string())?
        .with_terminology_provider(catalog.clone());
    // The schema compiler skips warning rules. Run them with unique internal keys,
    // then restore both severity and public key on the diagnostics and original export.
    let mut advisory = HashMap::new();
    let mut original = None;
    for profile in &mut request.profiles {
        let p = &mut profile.definition;
        if (p.url == request.url
            || request
                .url
                .split_once('|')
                .is_some_and(|(url, v)| url == p.url && Some(v) == p.version.as_deref()))
            && p.differential
                .iter()
                .flat_map(|d| &d.element)
                .flat_map(|e| e.constraint.iter().flatten())
                .any(|c| c.severity == "warning")
        {
            original = Some(p.clone());
        }
        for e in p.differential.iter_mut().flat_map(|d| &mut d.element) {
            for c in e.constraint.iter_mut().flatten() {
                engine
                    .compile_ast(&c.expression)
                    .map_err(|err| format!("FHIRPath {} in {}: {err}", c.key, p.url))?;
                if c.key.starts_with("__niten_warning_") {
                    return Err("Reserved invariant key".into());
                }
                if c.severity == "warning" {
                    let key = format!("__niten_warning_{}", advisory.len());
                    let public_key = std::mem::replace(&mut c.key, key.clone());
                    c.severity = "error".into();
                    // The translator prefers the snapshot root for invariants.
                    // Mirror this rule there without removing inherited rules or
                    // changing the original definition used for public export.
                    if e.path == p.type_name
                        && let Some(root) = p
                            .snapshot
                            .as_mut()
                            .and_then(|s| s.element.iter_mut().find(|el| el.path == p.type_name))
                    {
                        let constraints = root.constraint.get_or_insert_default();
                        constraints.retain(|rule| rule.key != public_key);
                        constraints.push(c.clone());
                    }
                    advisory.insert(key, public_key);
                }
            }
        }
    }
    let schemas = registry(core, request.profiles)?;
    let exported = original
        .map(|sd| translate(sd, None))
        .transpose()
        .map_err(|e| e.to_string())?;
    let schema = Arc::clone(lineage(&schemas, &request.url)?[0]);
    let required = required_extension_values(&schemas)?;
    let components = complex::collect(&schemas)?;
    let validator = FhirValidator::from_arc_schemas(schemas, Some(Arc::new(engine)))
        .with_terminology_service(catalog.clone());
    let mut results = Vec::with_capacity(request.examples.len());
    let mut base_validity = Vec::with_capacity(request.examples.len());
    for (index, example) in request.examples.iter().enumerate() {
        if !example.is_object() {
            return Err(format!("examples[{index}] must be an object"));
        }
        // Require resourceType even when absent and keep the diagnostic path
        // independent of the caller's (possibly incorrect) resource type.
        if schema.kind == "resource"
            && schema.abstract_type != Some(true)
            && example["resourceType"] != schema.type_name
        {
            results.push(json!({"valid":false,"errors":[{
                "type":FhirSchemaErrorCode::WrongType.to_string(), "path":["resourceType"],
                "message":format!("Expected resourceType {}",schema.type_name),
                "expected":schema.type_name,"got":example["resourceType"]
            }]}));
            base_validity.push(Some(false));
            continue;
        }
        let result = validator.validate(example, vec![request.url.clone()]).await;
        // A failure to compile a canonical URL is a warning in the library.
        // Here it means the only requested profile was skipped.
        if let Some(issue) = result.warnings.iter().find(|issue| {
            issue.path.is_empty()
                && issue.error_type == FhirSchemaErrorCode::UnknownSchema.to_string()
        }) {
            return Err(format!("Cannot compile {}: {issue}", request.url));
        }
        let skipped = catalog.drain(&result.warnings);
        let incomplete = !skipped.is_empty();
        let mut warnings: Vec<Value> = result.warnings.into_iter().map(|w| json!(w)).collect();
        for url in skipped {
            // Newer schema builds report a path-specific VS issue. Preserve its
            // location and code instead of adding a second copy of the warning.
            if let Some(w) = warnings.iter_mut().find(|w| {
                w["type"].as_str().is_some_and(|t| t.starts_with("VS")) && w["expected"] == url
            }) {
                w["message"] = json!(format!("Membership not checked for {url}"));
            } else {
                warnings.push(json!({"type":"terminology-unavailable","message":format!("Membership not checked for {url}")}));
            }
        }
        let mut errors = vec![];
        for mut issue in result.errors {
            if let Some(key) = issue.constraint_key.as_ref().and_then(|k| advisory.get(k)) {
                issue.message = issue
                    .message
                    .map(|m| m.replace(issue.constraint_key.as_ref().unwrap(), key));
                issue.constraint_key = Some(key.clone());
                issue.constraint_severity = Some("warning".into());
                warnings.push(json!(issue));
            } else if incomplete
                && issue.message.as_deref().is_some_and(|s| {
                    s.contains("evaluation failed:")
                        && s.contains("FP0059")
                        && s.contains("Terminology operation unavailable")
                })
            {
                warnings.push(json!(issue));
            } else {
                errors.push(json!(issue));
            }
        }
        if schema.type_name == "Extension" {
            complex::validate(
                example,
                &request.url,
                &components,
                &mut vec!["Extension".into()],
                &mut errors,
            )
        }
        // Nested extensions select their own profile by URL in both checks.
        // The root Extension instead follows the profile under evaluation.
        let before_nested = errors.len();
        if !required.is_empty() || !components.is_empty() {
            check_extensions(
                example,
                &required,
                &components,
                &mut vec![schema.type_name.clone()],
                &mut errors,
            );
        }
        // Compare the same instance against its immediate parent, not just the root resource.
        let baseline = if let Some(base) = &schema.base {
            let base_result = validator.validate(example, vec![base.clone()]).await;
            let resolved = !base_result
                .warnings
                .iter()
                .any(|w| w.error_type == FhirSchemaErrorCode::UnknownSchema.to_string());
            let complete = catalog.drain(&base_result.warnings).is_empty();
            let mut parent_components = Vec::new();
            if schema.type_name == "Extension" {
                complex::validate(
                    example,
                    base,
                    &components,
                    &mut vec!["Extension".into()],
                    &mut parent_components,
                );
            }
            (resolved && complete).then_some(
                base_result.errors.iter().all(|w| {
                    w.constraint_key
                        .as_ref()
                        .is_some_and(|k| advisory.contains_key(k))
                }) && errors.len() == before_nested
                    && parent_components.is_empty(),
            )
        } else {
            None
        };
        base_validity.push(baseline);
        let mut row = json!({"valid":errors.is_empty(),"errors":errors});
        if !warnings.is_empty() {
            row["warnings"] = json!(warnings)
        }
        if incomplete {
            row["incomplete"] = json!(true)
        }
        results.push(row);
    }
    Ok(
        json!({"schema":exported.as_ref().unwrap_or(schema.as_ref()),"results":results,"baseValidity":base_validity}),
    )
}

pub(crate) fn main() {
    let reply = serde_json::from_reader(io::stdin().lock())
        .map_err(|err| format!("Invalid request: {err}"))
        .and_then(|request| {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())?
                .block_on(run(request))
        })
        .unwrap_or_else(|error| json!({"error":error}));
    println!("{reply}");
}
