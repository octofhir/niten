//! Match the parsed JSON revision in src/entities/workspace/model/agentReview.ts, including JavaScript's
//! numeric object keys, UTF-16 key order and shortest decimal representation.
use serde_json::Value;
use sha2::{Digest, Sha256};

fn index(key: &str) -> u32 {
    if key.starts_with('0') && key.len() > 1 || key.starts_with('+') {
        return u32::MAX;
    }
    key.parse().unwrap_or(u32::MAX)
}

fn append(value: &Value, out: &mut Vec<u8>) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<_> = map.keys().collect();
            keys.sort_unstable_by(|a, b| {
                index(a)
                    .cmp(&index(b))
                    .then_with(|| a.encode_utf16().cmp(b.encode_utf16()))
            });
            out.push(b'{');
            for (i, k) in keys.into_iter().enumerate() {
                if i > 0 {
                    out.push(b',')
                }
                serde_json::to_writer(&mut *out, k).unwrap();
                out.push(b':');
                append(&map[k], out);
            }
            out.push(b'}');
        }
        Value::Array(values) => {
            out.push(b'[');
            for (i, v) in values.iter().enumerate() {
                if i > 0 {
                    out.push(b',')
                }
                append(v, out);
            }
            out.push(b']');
        }
        Value::Number(n) => out.extend_from_slice(
            ryu_js::Buffer::new()
                .format_finite(n.as_f64().unwrap())
                .as_bytes(),
        ),
        _ => serde_json::to_writer(out, value).unwrap(),
    }
}
pub fn revision(value: &Value) -> String {
    let mut bytes = Vec::new();
    append(value, &mut bytes);
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_browser_object_keys_and_decimals() {
        let v = serde_json::json!({"z":[1.0,1e-6,1e-7,-0.0],"10":true,"2":false,"🎯":null,"\u{e000}":"a","01":0});
        let mut bytes = Vec::new();
        append(&v, &mut bytes);
        assert_eq!(
            String::from_utf8(bytes).unwrap(),
            r#"{"2":false,"10":true,"01":0,"z":[1,0.000001,1e-7,0],"🎯":null,"":"a"}"#
        );
    }
}
