use super::*;
use pages::Targets;
use std::io::{Cursor, Write};

const SITE_STYLE: &str = r#"
*{box-sizing:border-box}body{margin:0;color:#24263b;background:#fafaff;font:16px/1.6 system-ui;overflow-wrap:anywhere}
a{color:#5438b8;text-underline-offset:3px}a:hover{color:#281b64}
header{background:#24203f;color:white;padding:20px 5%;display:flex;gap:18px;align-items:center;justify-content:space-between;flex-wrap:wrap}
header a,header a:hover{color:white;font-weight:700;font-size:19px;text-decoration:none}
header span{font:13px monospace;color:#d3cafc}
.layout{margin:auto;max-width:1200px;display:grid;grid-template-columns:minmax(190px,24%) minmax(0,1fr);gap:4%;padding:40px 4%}
aside{position:sticky;top:24px;max-height:90vh;overflow:auto;align-self:start}
small{color:#655596;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.1em}
nav{display:grid;gap:3px;margin:10px 0 24px}
nav a{border-radius:7px;padding:7px 10px;color:#454264;text-decoration:none;font-size:14px}
nav a:hover,nav [aria-current]{background:#eae5ff;color:#492baf}
nav [aria-current]{font-weight:650}
main{min-width:0}h1,h2,h3,h4{letter-spacing:-.025em;line-height:1.2}h1{font-size:clamp(28px,4vw,40px);margin:.4em 0 .7em}
h3{margin:1.7em 0 .4em;font-size:22px}h4{font-size:19px}h5{font-size:16px}
article{padding:clamp(18px,3vw,40px);background:white;border:1px solid #e3e2ec;border-radius:16px}
footer{display:flex;justify-content:space-between;gap:16px;padding-top:26px}
code,pre{font:13px/1.6 ui-monospace,monospace;color:#4c4185}pre{white-space:pre-wrap;padding:16px;background:#f6f5fb}
table{border-collapse:collapse;width:100%;font-size:14px;table-layout:fixed}
caption,td,th{text-align:left;border-bottom:1px solid #ddd;padding:10px;vertical-align:top}
th{background:#f4f2ff}th:nth-child(2){width:16%}
summary{cursor:pointer;color:#5438b8}details{margin-top:20px}
.card{display:block;border-top:1px solid #ecebf4;padding:15px 0;text-decoration:none}
.card strong,.card code{display:block}
@media(max-width:760px){.layout{display:block;padding:20px 4%}aside{position:static;max-height:14rem;margin-bottom:20px}td,th{padding:4px;font-size:12px}}
"#;
const SINGLE_STYLE: &str = r#"body{margin:auto;max-width:68rem;padding:3vw;color:#22243c;background:#faf9ff;font:16px/1.5 system-ui;overflow-wrap:anywhere}header,article{padding:clamp(1rem,4vw,3rem);margin:1rem 0;background:white;border:1px solid #e5e4f2;border-radius:14px}header{background:#262044;color:white}small{letter-spacing:.06em}h1,h2{margin:.3rem 0}a,summary,article small{color:#5640ae}nav{display:flex;flex-wrap:wrap;gap:.8rem}summary{cursor:pointer}details{margin:1.5rem 0}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:.9rem}caption,th,td{text-align:left;padding:.65rem;vertical-align:top;border-bottom:1px solid #ddd}th{background:#eeebff}th:nth-child(2){width:13%}pre{white-space:pre-wrap;padding:1rem;background:#f6f5fb}"#;
pub(super) fn limit(size: usize) -> Result<(), String> {
    if size > 64 * MIB {
        return Err("Guide output exceeds 64 MiB.".into());
    }
    Ok(())
}

fn head(title: &str, style: &str) -> String {
    format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>{title}</title><style>{style}</style></head>"#
    )
}
fn pretty(v: &Value) -> Result<String, String> {
    serde_json::to_string_pretty(v).map_err(|e| e.to_string())
}
fn deps(m: &Value) -> String {
    m["dependencies"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(id, v)| format!("<code>{}#{}</code>", esc(id), e(v)))
        .collect::<Vec<_>>()
        .join(" · ")
}
pub(super) fn row(out: &mut String, cells: [String; 4]) -> Result<(), String> {
    out.push_str("<tr>");
    for c in cells {
        out.push_str("<td>");
        out.push_str(&c);
        out.push_str("</td>");
    }
    out.push_str("</tr>");
    limit(out.len())
}
pub(super) fn table(caption: &str, headers: [&str; 4], rows: String) -> String {
    if rows.is_empty() {
        return rows;
    }
    format!(
        "<table><caption>{caption}</caption><thead><tr><th>{}</th></tr></thead><tbody>{rows}</tbody></table>",
        headers.join("</th><th>")
    )
}
fn rules(r: &Value) -> Result<String, String> {
    let effective: HashMap<_, _> = list(&r["snapshot"]["element"])
        .iter()
        .map(|el| (text(&el["id"]), el))
        .collect();
    let mut rows = String::new();
    for delta in list(&r["differential"]["element"]) {
        let id = text(&delta["id"]);
        let el = effective
            .get(id)
            .ok_or_else(|| format!("Missing snapshot element {id}."))?;
        let types = list(&el["type"])
            .iter()
            .map(|ty| {
                let mut names = vec![e(&ty["code"])];
                for key in ["profile", "targetProfile"] {
                    names.extend(list(&ty[key]).iter().map(e))
                }
                names.join(" ")
            })
            .collect::<Vec<_>>()
            .join(", ");
        let mut details = vec![e(&delta["short"]), e(&delta["definition"])];
        if delta["mustSupport"] == true {
            details.push("Must support".into())
        }
        if let Some(b) = delta.get("binding") {
            details.push(format!("{} {}", e(&b["strength"]), e(&b["valueSet"])))
        }
        for (key, value) in delta.as_object().into_iter().flatten() {
            if matches_re!(key, r"^(fixed|pattern)[A-Z]") {
                details.push(esc(&format!("{key} {value}")))
            }
        }
        for c in list(&delta["constraint"]) {
            details.push(format!(
                "{} · {}",
                e(&c["key"]),
                e(c.get("expression").unwrap_or(&c["human"]))
            ));
        }
        details.retain(|s| !s.is_empty());
        row(
            &mut rows,
            [
                format!("<code>{}</code>", esc(id)),
                format!("{}..{}", e(&el["min"]), e(&el["max"])),
                types,
                details.join("<br>"),
            ],
        )?;
    }
    Ok(table(
        "Local rules with effective cardinalities",
        ["Element", "Range", "Type", "Constraints"],
        rows,
    ))
}
fn content(r: &Value, links: &Targets, download: Option<&str>) -> Result<String, String> {
    let mut body = format!(
        "<code>{}</code><p>{}</p>",
        e(&r["url"]),
        e(&r["description"])
    );
    if let Some(base) = r["baseDefinition"].as_str() {
        let parent = links
            .get(&format!("resource:{base}"))
            .map(|t| format!("<a href=\"{}\">{}</a>", t.href, esc(&t.title)))
            .unwrap_or_else(|| esc(base));
        body.push_str(&format!("<p>Base · {parent}</p>"));
    }
    if let Some(path) = download {
        body.push_str(&format!(
            "<a href=\"{path}\" download>Download FHIR JSON</a>"
        ))
    }
    if r["resourceType"] == "StructureDefinition" {
        body.push_str(&rules(r)?)
    } else {
        body.push_str(&terminology::tables(r, links)?)
    }
    body.push_str(&format!(
        "<details><summary>FHIR JSON</summary><pre>{}</pre></details>",
        esc(&pretty(r)?)
    ));
    Ok(body)
}
const BACK: &str = r##"<a href="#top">Back to contents ↑</a></article>"##;
pub(super) fn html(
    m: &Value,
    pages: &[Value],
    items: &[&Value],
    samples: &[Example],
) -> Result<String, String> {
    let links = pages::targets(pages, items, true);
    let mut out = head(&e(&m["title"]), SINGLE_STYLE);
    let description = if m["description"] == m["title"] {
        String::new()
    } else {
        e(&m["description"])
    };
    out.push_str(&format!(r#"<body id="top"><header><small>FHIR {} · DRAFT · {}#{}</small><h1>{}</h1>{}<p>{description}</p>{}</header><h2>Contents</h2>"#,e(&m["fhirVersions"][0]),e(&m["name"]),e(&m["version"]),e(&m["title"]),e(&m["author"]),e(&m["canonical"])));
    if !pages.is_empty() {
        out.push_str(r#"<nav aria-label="Guide pages" style="display:grid">"#);
        for p in pages {
            out.push_str(&format!(
                r##"<a style="margin-left:{}em" href="#page-{}">{}</a>"##,
                e(&p["depth"]),
                e(&p["slug"]),
                e(&p["title"])
            ))
        }
        out.push_str("</nav><h3>Artifacts</h3>");
    }
    out.push_str("<nav>");
    for (i, r) in items.iter().enumerate() {
        out.push_str(&format!(r##"<a href="#r{i}">{}</a>"##, esc(title(r))))
    }
    out.push_str(&format!("</nav><h3>Dependencies</h3>{}", deps(m)));
    for p in pages {
        out.push_str(&format!(
            r#"<article id="page-{}"><h2>{}</h2>{}{BACK}"#,
            e(&p["slug"]),
            e(&p["title"]),
            pages::body(p, &links)?
        ));
        limit(out.len())?;
    }
    for (i, r) in items.iter().enumerate() {
        out.push_str(&format!(
            r#"<article id="r{i}"><small>{} · {}</small><h2>{}</h2>{}{BACK}"#,
            e(&r["resourceType"]),
            e(&r["version"]),
            esc(title(r)),
            content(r, &links, None)?
        ));
        limit(out.len())?;
    }
    if !samples.is_empty() {
        out.push_str("<h2>Examples</h2>")
    }
    for sample in samples {
        let r = &sample.resource;
        out.push_str(&format!(
            "<article><small>{}</small><h3>{}/{}</h3><pre>{}</pre></article>",
            e(&sample.check["name"]),
            e(&r["resourceType"]),
            e(&r["id"]),
            esc(&pretty(r)?)
        ));
        limit(out.len())?;
    }
    out.push_str("</body></html>");
    Ok(out)
}

struct Site {
    names: HashSet<String>,
    size: usize,
    zip: zip::ZipWriter<Cursor<Vec<u8>>>,
}
impl Site {
    fn write(&mut self, name: &str, s: &str) -> Result<(), String> {
        if !matches_re!(name, r"^[a-zA-Z0-9.-]+$")
            || matches_re!(name, r"(?i)^(con|nul|prn|aux|com[1-9]|lpt[1-9])\.")
            || !self.names.insert(name.to_ascii_lowercase())
        {
            return Err(format!("Invalid or reserved site filename: {name}"));
        }
        self.size += s.len();
        if self.size > 64 * MIB || self.names.len() > 4096 {
            return Err("Site exceeds 64 MiB or 4096 files.".into());
        }
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .last_modified_time(zip::DateTime::default());
        self.zip
            .start_file(name, options)
            .map_err(|e| e.to_string())?;
        self.zip.write_all(s.as_bytes()).map_err(|e| e.to_string())
    }
}
struct Doc {
    title: String,
    kind: String,
    href: String,
    depth: u64,
}
impl Doc {
    fn nav(&self, current: &str) -> String {
        let active = if self.href == current {
            " aria-current=\"page\""
        } else {
            ""
        };
        format!(
            r#"<a href="{}" style="padding-left:{}px"{active}>{}</a>"#,
            self.href,
            10 + self.depth * 14,
            esc(&self.title)
        )
    }
}
pub(super) fn site(
    m: &Value,
    pages: &[Value],
    items: &[&Value],
    samples: &[Example],
    links: &Targets,
) -> Result<Vec<u8>, String> {
    let mut site = Site {
        names: HashSet::new(),
        size: 0,
        zip: zip::ZipWriter::new(Cursor::new(vec![])),
    };
    let mut docs: Vec<_> = pages
        .iter()
        .map(|p| Doc {
            kind: "Guide".into(),
            title: text(&p["title"]).into(),
            href: format!("{}.html", text(&p["slug"])),
            depth: p["depth"].as_u64().unwrap_or_default(),
        })
        .collect();
    if docs.is_empty() {
        docs.push(Doc {
            kind: "Guide".into(),
            title: "Overview".into(),
            href: "index.html".into(),
            depth: 0,
        })
    }
    let catalog = docs.len();
    docs.push(Doc {
        kind: "Reference".into(),
        title: "Artifacts".into(),
        href: "artifacts.index.html".into(),
        depth: 0,
    });
    for r in items {
        let target = &links[&format!("resource:{}", text(&r["url"]))];
        docs.push(Doc {
            kind: text(&r["resourceType"]).into(),
            title: target.title.clone(),
            href: target.href.clone(),
            depth: 0,
        });
    }
    let start_examples = docs.len();
    for (i, s) in samples.iter().enumerate() {
        docs.push(Doc {
            kind: "Example".into(),
            title: format!(
                "{}/{}",
                text(&s.resource["resourceType"]),
                text(&s.resource["id"])
            ),
            href: format!("example.{}.html", i + 1),
            depth: 0,
        });
    }
    let guide = e(&m["title"]);
    for (i, d) in docs.iter().enumerate() {
        let title = esc(&d.title);
        let mut out = head(&format!("{title} · {guide}"), SITE_STYLE);
        out.push_str(&format!(r#"<body><header><a href="index.html">{guide}</a><span>FHIR {} · {} · DRAFT</span></header><div class="layout"><aside><small>Contents</small><nav>"#,e(&m["fhirVersions"][0]),e(&m["version"])));
        let nav = |docs: &[Doc]| docs.iter().map(|doc| doc.nav(&d.href)).collect::<String>();
        out.push_str(&nav(&docs[..catalog]));
        out.push_str("</nav><small>Reference</small><nav>");
        out.push_str(&docs[catalog].nav(&d.href));
        if items.len() <= 24 {
            out.push_str(&nav(&docs[catalog + 1..start_examples]))
        }
        out.push_str("</nav>");
        if !samples.is_empty() && samples.len() <= 12 {
            out.push_str(&format!(
                "<small>Examples</small><nav>{}</nav>",
                nav(&docs[start_examples..])
            ))
        }
        out.push_str(&format!(
            "</aside><main><article><small>{}</small><h1>{title}</h1>",
            esc(&d.kind)
        ));
        if i == 0 && m["description"] != m["title"] {
            out.push_str(&format!("<p>{}</p>", e(&m["description"])))
        }
        if i < catalog {
            if let Some(p) = pages.get(i) {
                out.push_str(&pages::body(p, links)?)
            }
        } else if i == catalog {
            for entry in &docs[catalog + 1..] {
                out.push_str(&format!(
                    r#"<a class="card" href="{}"><small>{}</small><strong>{}</strong></a>"#,
                    entry.href,
                    esc(&entry.kind),
                    esc(&entry.title)
                ));
            }
        } else {
            let path = d.href.replace(".html", ".json");
            if i < start_examples {
                let r = items[i - catalog - 1];
                site.write(&path, &pretty(r)?)?;
                out.push_str(&content(r, links, Some(&path))?);
            } else {
                let sample = &samples[i - start_examples];
                let json = pretty(&sample.resource)?;
                site.write(&path, &json)?;
                let profile = links
                    .get(&format!("resource:{}", text(&sample.check["url"])))
                    .ok_or("Unknown example profile.")?;
                out.push_str(&format!(r#"<p>Profile · <a href="{}">{}</a></p><a href="{path}" download>Download FHIR JSON</a><pre>{}</pre>"#,profile.href,esc(&profile.title),esc(&json)));
            }
        }
        if i == 0 {
            out.push_str(&format!("<h3>Package</h3><code>{}#{}</code><p>{}</p><details><summary>Dependencies</summary>{}</details>",e(&m["name"]),e(&m["version"]),e(&m["author"]),deps(m)))
        }
        out.push_str("</article><footer><span>");
        if i > 0 {
            out.push_str(&format!("← {}", docs[i - 1].nav(&d.href)))
        }
        out.push_str("</span><span>");
        if let Some(next) = docs.get(i + 1) {
            out.push_str(&format!("{} →", next.nav(&d.href)))
        }
        out.push_str("</span></footer></main></div></body></html>");
        site.write(&d.href, &out)?;
    }
    site.zip
        .finish()
        .map(Cursor::into_inner)
        .map_err(|e| e.to_string())
}
