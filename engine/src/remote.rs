use reqwest::{Client, Url, redirect::Policy};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use term_squid_core::Canonical;

pub struct Remote {
    client: Client,
    endpoint: Url,
    deadline: Instant,
}
impl Remote {
    pub fn new(base: &str) -> Result<Self, String> {
        let mut endpoint = Url::parse(base).map_err(|_| "Invalid terminology server URL")?;
        if !(endpoint.scheme() == "https"
            || (endpoint.scheme() == "http"
                && matches!(
                    endpoint.host_str(),
                    Some("localhost" | "127.0.0.1" | "[::1]")
                )))
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
        {
            return Err("Use HTTPS or loopback HTTP without credentials, query or fragment".into());
        }
        endpoint
            .path_segments_mut()
            .map_err(|_| "Invalid base")?
            .pop_if_empty()
            .extend(["ValueSet", "$validate-code"]);
        let client = Client::builder()
            .redirect(Policy::none())
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            client,
            endpoint,
            deadline: Instant::now() + Duration::from_secs(7),
        })
    }
    pub async fn validate(
        &self,
        set: &Canonical,
        system: Option<&str>,
        code: &str,
    ) -> Option<bool> {
        let mut params = vec![
            json!({"name":"url","valueUri":set.url}),
            json!({"name":"code","valueCode":code}),
        ];
        if let Some(v) = &set.version {
            params.push(json!({"name":"valueSetVersion","valueString":v}));
        }
        if let Some(s) = system {
            params.push(json!({"name":"system","valueUri":s}));
        } else {
            params.push(json!({"name":"inferSystem","valueBoolean":true}));
        }
        let remaining = self.deadline.checked_duration_since(Instant::now())?;
        let mut response = self
            .client
            .post(self.endpoint.clone())
            .timeout(remaining.min(Duration::from_secs(4)))
            .header("accept", "application/fhir+json")
            .header("content-type", "application/fhir+json")
            .json(&json!({"resourceType":"Parameters","parameter":params}))
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > 262144 {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        let body: Value = serde_json::from_slice(&bytes).ok()?;
        if body["resourceType"] != "Parameters" {
            return None;
        }
        let p = body["parameter"].as_array()?;
        if p.iter().any(|v| {
            v["name"] == "issues"
                && v["resource"]["issue"].as_array().is_some_and(|xs| {
                    xs.iter().any(|i| {
                        matches!(
                            i["code"].as_str(),
                            Some("not-found" | "not-supported" | "timeout" | "exception")
                        )
                    })
                })
        }) {
            return None;
        }
        p.iter().find(|v| v["name"] == "result")?["valueBoolean"].as_bool()
    }
}
