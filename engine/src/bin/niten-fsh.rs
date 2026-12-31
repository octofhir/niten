//! JSON bridge to the offline Maki profile compiler.
use maki_core::export::profile_compiler::{ProfileRequest, compile_profiles};
use serde_json::{Value, json};
use std::io;

fn run() -> Result<Value, Box<dyn std::error::Error>> {
    let request: ProfileRequest = serde_json::from_reader(io::stdin().lock())?;
    let version = &request.fhir_version;
    let release = match version.as_str() {
        "4.0.1" => "r4",
        "5.0.0" => "r5",
        "6.0.0-ballot5" => "r6",
        _ => return Err("Choose a supported FHIR release.".into()),
    };
    let core = std::env::home_dir()
        .ok_or("Missing home directory")?
        .join(".fhir/packages")
        .join(format!("hl7.fhir.{release}.core#{version}/package"));
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    Ok(match runtime.block_on(compile_profiles(request, &core)) {
        Ok(profiles) => json!({"profiles":profiles,"warnings":[]}),
        Err(error) => json!({"diagnostics":[error]}),
    })
}

pub(crate) fn main() {
    let result = run().unwrap_or_else(|e| json!({"diagnostics":[{"message":e.to_string()}]}));
    println!("{result}");
}
