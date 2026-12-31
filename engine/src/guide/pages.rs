use super::*;

pub(super) fn validate(pages: &Value) -> Result<(), String> {
    let rows = list(pages);
    if !pages.is_array() || rows.len() > 100 {
        return Err("Use a list of up to 100 guide pages.".into());
    }
    let mut slugs = HashSet::new();
    let mut total = 0;
    let mut previous = 0;
    for (i, p) in rows.iter().enumerate() {
        let n = i + 1;
        let (slug, title, body) = (text(&p["slug"]), text(&p["title"]), text(&p["body"]));
        if !p.as_object().is_some_and(|o| {
            o.keys()
                .all(|k| matches!(k.as_str(), "title" | "body" | "slug" | "depth"))
        }) || title.trim().is_empty()
            || title.encode_utf16().count() > 160
            || !p["body"].is_string()
            || title
                .chars()
                .chain(body.chars())
                .any(|c| c < ' ' && !matches!(c, '\t' | '\r' | '\n'))
        {
            return Err(format!("Check title and body of page {n}."));
        }
        if !matches_re!(slug, r"^[a-z][a-z0-9-]{0,53}$")
            || !slugs.insert(slug)
            || i == 0 && slug != "index"
        {
            return Err(format!(
                "Page {n} needs a unique lowercase slug. Start with index."
            ));
        }
        let depth = p["depth"].as_u64().unwrap_or(u64::MAX);
        if (i == 0) != (depth == 0) || depth > 5 || depth > previous + 1 {
            return Err(format!("Invalid nesting at page {n}."));
        }
        previous = depth;
        total += body.encode_utf16().count();
    }
    if total > 500000 {
        return Err("Guide pages exceed 500,000 characters.".into());
    }
    Ok(())
}

pub(super) struct Target {
    pub(super) href: String,
    pub(super) title: String,
    pub(super) version: String,
}
pub(super) type Targets = HashMap<String, Target>;

pub(super) fn targets(pages: &[Value], items: &[&Value], single: bool) -> Targets {
    let mut links = Targets::new();
    for p in pages {
        let slug = text(&p["slug"]);
        let href = if single {
            format!("#page-{slug}")
        } else {
            format!("{slug}.html")
        };
        links.insert(
            format!("page:{slug}"),
            Target {
                title: text(&p["title"]).to_owned(),
                href,
                version: String::new(),
            },
        );
    }
    for (i, r) in items.iter().enumerate() {
        let href = if single {
            format!("#r{i}")
        } else {
            format!("{}-{}.html", text(&r["resourceType"]), text(&r["id"]))
        };
        links.insert(
            format!("resource:{}", text(&r["url"])),
            Target {
                href,
                title: title(r).chars().take(512).collect(),
                version: text(&r["version"]).to_owned(),
            },
        );
    }
    links
}

// Link markup can only resolve to an internal target, never to an authored href.
fn inline(mut line: &str, links: &Targets, slug: &str, out: &mut String) -> Result<(), String> {
    while let Some(pos) = line.find("[[") {
        out.push_str(&esc(&line[..pos]));
        line = &line[pos + 2..];
        if !line.starts_with("page:") && !line.starts_with("resource:") {
            out.push('[');
            line = &line[1..];
            continue;
        }
        let (key, rest) = line
            .split_once("]]")
            .filter(|(key, _)| !key.contains([']', '\r']))
            .ok_or_else(|| format!("Incomplete link on page {slug}."))?;
        let target = links.get(key).ok_or_else(|| {
            format!(
                "Unresolved link on page {slug}: {}. Check page slugs and included terminology.",
                key.chars().take(200).collect::<String>()
            )
        })?;
        out.push_str(&format!(
            "<a href=\"{}\">{}</a>",
            target.href,
            esc(&target.title)
        ));
        line = rest;
    }
    out.push_str(&esc(line));
    Ok(())
}

pub(super) fn body(p: &Value, links: &Targets) -> Result<String, String> {
    let mut out = String::new();
    let mut bullets = false;
    for line in text(&p["body"]).lines().filter(|l| !l.trim().is_empty()) {
        let (tag, content) = match line.split_once(' ') {
            Some((marker @ ("#" | "##" | "###" | "-"), rest)) if !rest.is_empty() => (
                match marker {
                    "#" => "h3",
                    "##" => "h4",
                    "###" => "h5",
                    _ => "li",
                },
                rest.trim_start_matches(' '),
            ),
            _ => ("p", line),
        };
        if bullets && tag != "li" {
            out.push_str("</ul>")
        }
        if !bullets && tag == "li" {
            out.push_str("<ul>")
        }
        bullets = tag == "li";
        out.push_str(&format!("<{tag}>"));
        inline(content, links, text(&p["slug"]), &mut out)?;
        out.push_str(&format!("</{tag}>"));
    }
    if bullets {
        out.push_str("</ul>")
    }
    Ok(out)
}

pub(super) fn attach(
    ig: &mut Value,
    pages: &[Value],
    r4: bool,
    links: &Targets,
) -> Result<(), String> {
    if pages.is_empty() {
        return Ok(());
    }
    let mut contained = vec![];
    // Pages are in validated preorder and depth is limited to five.
    fn level(
        input: &mut &[Value],
        depth: u64,
        r4: bool,
        links: &Targets,
        contained: &mut Vec<Value>,
    ) -> Result<Vec<Value>, String> {
        let mut children = vec![];
        while let Some((p, rest)) = input.split_first() {
            if p["depth"] != depth {
                break;
            }
            *input = rest;
            let slug = text(&p["slug"]);
            let mut html = body(p, links)?;
            if html.is_empty() {
                html = format!("<p>{}</p>", e(&p["title"]))
            }
            let mut node = json!({"title":p["title"],"generation":"html"});
            if r4 {
                let id = format!("page-{slug}");
                contained.push(json!({"resourceType":"Binary","id":id,"contentType":"text/html","data":STANDARD.encode(html)}));
                node["nameReference"] = json!({"reference":format!("#{id}")});
            } else {
                node["name"] = json!(format!("{slug}.html"));
                node["sourceString"] = json!(html);
            }
            let sub = level(input, depth + 1, r4, links, contained)?;
            if !sub.is_empty() {
                node["page"] = Value::Array(sub)
            }
            children.push(node);
        }
        Ok(children)
    }
    let mut input = pages;
    let mut root = level(&mut input, 0, r4, links, &mut contained)?;
    ig["definition"]["page"] = root.pop().ok_or("Missing guide home page.")?;
    if r4 {
        ig["contained"] = Value::Array(contained)
    }
    Ok(())
}
