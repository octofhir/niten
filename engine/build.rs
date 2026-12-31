//! Ship only the compiled frontend. No checkout, JS runtime or writable
//! installation directory is needed on the user's computer.
use std::{env, fs, path::Path};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var_os("CARGO_FEATURE_STANDALONE").is_none() {
        return;
    }
    #[cfg(windows)]
    if env::var_os("CARGO_CFG_WINDOWS").is_some() {
        windows_resources();
    }
    let dist = Path::new("../dist");
    println!("cargo:rerun-if-changed=../dist");
    let html = fs::read_to_string(dist.join("index.html"))
        .expect("Build the frontend first with npm run build");
    let mut assets = String::from(
        "fn asset(path: &str) -> Option<(&'static str, &'static [u8])> {match path {\n",
    );
    let output = Path::new(&env::var_os("OUT_DIR").unwrap()).join("web");
    fs::create_dir_all(output.join("assets")).unwrap();
    let mut paths = vec![
        "index.html".to_string(),
        "favicon.svg".into(),
        "favicon.ico".into(),
        "apple-touch-icon.png".into(),
    ];
    for file in fs::read_dir(dist.join("assets")).unwrap() {
        let item = file.unwrap();
        let name = item.file_name().into_string().unwrap();
        if (name.starts_with("core-") && name.ends_with(".js"))
            || html.contains(&format!("/assets/{name}\""))
        {
            paths.push(format!("assets/{name}"));
        }
    }
    paths.sort();
    for path in paths {
        let mime = match path.rsplit('.').next().unwrap() {
            "html" => "text/html; charset=utf-8",
            "svg" => "image/svg+xml",
            "ico" => "image/x-icon",
            "png" => "image/png",
            "js" => "text/javascript",
            "css" => "text/css",
            _ => continue,
        };
        let file = dist.join(&path);
        assert!(file.symlink_metadata().unwrap().is_file());
        let url = if path == "index.html" {
            "/".into()
        } else {
            format!("/{path}")
        };
        // Vite can replace the source directory while Cargo is building dependencies.
        let bytes = output.join(&path);
        fs::copy(file, &bytes).unwrap();
        assets.push_str(&format!(
            "{url:?} => Some(({mime:?}, include_bytes!({bytes:?}))),\n"
        ));
    }
    assets.push_str("_=>None,}}");
    fs::write(
        Path::new(&env::var_os("OUT_DIR").unwrap()).join("assets.rs"),
        assets,
    )
    .unwrap();
}

// Link the launcher, icon and visual styles directly into the native executable.
#[cfg(windows)]
fn windows_resources() {
    use std::process::Command;

    println!("cargo:rerun-if-changed=windows.rc");
    println!("cargo:rerun-if-changed=windows.manifest");
    println!("cargo:rerun-if-changed=../public/favicon.ico");
    let out = env::var_os("OUT_DIR").unwrap();
    let msvc = env::var("CARGO_CFG_TARGET_ENV").unwrap() == "msvc";
    let file = Path::new(&out).join(if msvc { "niten.res" } else { "niten.o" });
    let status = if msvc {
        find_msvc_tools::find(&env::var("TARGET").unwrap(), "rc.exe")
            .unwrap_or_else(|| Command::new("rc.exe"))
            .args(["/nologo", "/fo"])
            .arg(&file)
            .arg("windows.rc")
            .status()
    } else {
        Command::new("windres")
            .args(["windows.rc", "-O", "coff", "-o"])
            .arg(&file)
            .status()
    };
    assert!(
        status
            .expect("Windows resource compiler required")
            .success()
    );
    println!("cargo:rustc-link-arg-bin=niten={}", file.display());
}
