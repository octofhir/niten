use super::{Schemas, lineage};
use octofhir_fhirschema::FhirSchemaElement;
use serde_json::{Value, json};
use std::collections::HashMap;

type Fields = HashMap<String, FhirSchemaElement>;
pub type Rules = HashMap<String, Vec<Fields>>;

// Retain URL-sliced extension definitions only. Each inherited constraint
// applies to the same instance, including any further narrowing by a child.
pub fn collect(schemas: &Schemas) -> Result<Rules, String> {
    let mut rules = Rules::new();
    for (url, s) in schemas {
        if s.type_name != "Extension" {
            continue;
        }
        for layer in lineage(schemas, url)? {
            if let Some(fields) = &layer.elements
                && fields.get("extension").is_some_and(|e| e.slicing.is_some())
            {
                rules.entry(url.clone()).or_default().push(fields.clone());
            }
        }
    }
    Ok(rules)
}

fn violation(path: &[String], errors: &mut Vec<Value>, message: String) {
    errors.push(json!({"type":"extension-component","path":path,"message":message}))
}

pub fn validate(
    node: &Value,
    url: &str,
    rules: &Rules,
    path: &mut Vec<String>,
    errors: &mut Vec<Value>,
) {
    if let Some(layers) = rules.get(url) {
        for fields in layers {
            check(node, fields, path, errors)
        }
    }
}

fn check(node: &Value, fields: &Fields, path: &mut Vec<String>, errors: &mut Vec<Value>) {
    let Some(object) = node.as_object() else {
        return;
    };
    let items = node["extension"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let values: std::collections::HashSet<_> = object
        .iter()
        .filter(|(_, v)| !v.is_null())
        .map(|(k, _)| k.strip_prefix('_').unwrap_or(k))
        .filter(|k| {
            k.strip_prefix("value")
                .is_some_and(|s| s.starts_with(char::is_uppercase))
        })
        .collect();
    if (values.is_empty() && items.is_empty())
        || values.len() > 1
        || (!values.is_empty() && !items.is_empty())
    {
        violation(
            path,
            errors,
            "An extension must have a single value or child extensions.".into(),
        )
    }
    if let Some(value) = fields.get("value") {
        if value.max == Some(0) && !values.is_empty() {
            violation(path, errors, "This component forbids value[x].".into())
        }
        if let Some(choices) = &value.choices
            && values.iter().any(|v| !choices.iter().any(|c| c == v))
        {
            violation(path, errors, format!("Expected {}.", choices.join(" or ")))
        }
    }
    let Some(group) = fields.get("extension") else {
        return;
    };
    if group.max == Some(0) && !items.is_empty() {
        violation(path, errors, "This component forbids children.".into())
    }
    let Some(slicing) = &group.slicing else {
        return;
    };
    let Some(slices) = &slicing.slices else {
        return;
    };
    if slices.is_empty()
        || !slices.values().all(|s| {
            s.match_value
                .as_ref()
                .and_then(Value::as_object)
                .is_some_and(|m| m.len() == 1 && m.get("url").is_some_and(Value::is_string))
        })
    {
        return;
    }
    let mut sorted: Vec<_> = slices.iter().collect();
    sorted.sort_by_key(|(name, _)| *name);
    if slicing.rules.as_deref() == Some("closed") {
        for (i, item) in items.iter().enumerate() {
            if !sorted
                .iter()
                .any(|(_, s)| s.match_value.as_ref().unwrap()["url"] == item["url"])
            {
                path.push(format!("extension[{i}]"));
                violation(
                    path,
                    errors,
                    "Unknown component in a closed extension.".into(),
                );
                path.pop();
            }
        }
    }
    for (name, slice) in sorted {
        let url = &slice.match_value.as_ref().unwrap()["url"];
        let mut count = 0;
        for (i, item) in items
            .iter()
            .enumerate()
            .filter(|(_, item)| item["url"] == *url)
        {
            count += 1;
            let Some(schema) = &slice.schema else {
                continue;
            };
            path.push(format!("extension[{i}]"));
            if let Some(required) = &schema.required {
                for key in required {
                    let present = if key == "value" {
                        item.as_object().is_some_and(|o| {
                            o.iter().any(|(k, v)| {
                                k.trim_start_matches('_').starts_with("value") && !v.is_null()
                            })
                        })
                    } else {
                        !item[key].is_null() && item[key].as_array().is_none_or(|v| !v.is_empty())
                    };
                    if !present {
                        violation(path, errors, format!("Component {name} requires {key}."))
                    }
                }
            }
            if let Some(children) = &schema.elements {
                check(item, children, path, errors)
            }
            path.pop();
        }
        if count < slice.min.unwrap_or(0) || slice.max.is_some_and(|max| count > max) {
            violation(
                path,
                errors,
                format!(
                    "Component {name} occurs {count} times, expected {}..{}.",
                    slice.min.unwrap_or(0),
                    slice.max.map_or("*".to_string(), |n| n.to_string())
                ),
            )
        }
    }
}
