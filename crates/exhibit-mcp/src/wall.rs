//! Exhibit's wall in a chat: an MCP App view (the `io.modelcontextprotocol/ui` extension) that a
//! client such as Claude Desktop shows under a tool's answer. Works hang in a row on Exhibit's dark
//! wall; the lamp follows the pointer or the arrow keys, and the lit work's placard says what it is,
//! why it is there, and offers Play and More like this.
//!
//! The view gets its works in the answer's structured content, which a client keeps out of the
//! model's context: posters travel there as small inline images, so they cost the agent nothing.

use base64::Engine as _;
use exhibit_core::Library;
use exhibit_core::model::{Id, ItemKind};
use rmcp::model::{CallToolResult, ContentBlock, MetaObject, Resource, ResourceContents};
use serde_json::{Map, Value, json};
use std::io::Cursor;
use std::path::Path;

/// Where the view lives, for the client to read.
pub const URI: &str = "ui://exhibit/wall.html";
/// What a client needs to know it is an app view.
pub const MIME: &str = "text/html;profile=mcp-app";
/// The view: one self-contained page.
const HTML: &str = include_str!("wall.html");
/// Where an answer's `_meta` keeps the posters, by work id.
pub const POSTERS: &str = "exhibit/posters";
/// A poster's width in the view's answer, in pixels: sharp at the size it hangs, on a dense screen.
const POSTER_WIDTH: u32 = 240;

/// A tool's `_meta`, linking it to the view; ChatGPT also reads its older name for the link, and
/// says the two lines while the tool runs and once it has.
pub fn tool_meta() -> MetaObject {
    let mut m = Map::new();
    m.insert("ui".into(), json!({ "resourceUri": URI }));
    m.insert("openai/outputTemplate".into(), json!(URI));
    m.insert(
        "openai/toolInvocation/invoking".into(),
        json!("Hanging the works…"),
    );
    m.insert("openai/toolInvocation/invoked".into(), json!("On the wall"));
    MetaObject(m)
}

/// The view, as `resources/read` returns it. It asks for no border: it brings its own wall.
pub fn resource() -> ResourceContents {
    let mut meta = Map::new();
    meta.insert("ui".into(), json!({ "prefersBorder": false }));
    ResourceContents::TextResourceContents {
        uri: URI.to_string(),
        mime_type: Some(MIME.to_string()),
        text: HTML.to_string(),
        meta: Some(MetaObject(meta)),
    }
}

/// The view as `resources/list` names it.
pub fn listing() -> Resource {
    let mut r = Resource::new(URI, "wall")
        .with_title("Exhibit's wall")
        .with_description("Works from the owner's library as posters with placards, in the chat.");
    r.mime_type = Some(MIME.to_string());
    r
}

/// A tool's answer with the wall: `said` for the model, the wall's words and works for the view,
/// and the works' posters apart in the answer's `_meta`, keyed by id. ChatGPT gives the model the
/// structured content too, verbatim, so the posters (some 25 KB each) go where only the view looks.
pub fn answer(said: Value, mut wall: Value, mut works: Vec<Value>) -> CallToolResult {
    let mut posters = Map::new();
    for w in &mut works {
        if let Some(poster) = w.as_object_mut().and_then(|o| o.remove("poster")) {
            posters.insert(w["id"].to_string(), poster);
        }
    }
    wall["works"] = Value::Array(works);
    let mut r = CallToolResult::success(vec![ContentBlock::text(said.to_string())]);
    r.structured_content = Some(crate::lean(wall));
    let mut meta = Map::new();
    meta.insert(POSTERS.into(), Value::Object(posters));
    r.meta = Some(MetaObject(meta));
    r
}

/// One work as the view hangs it: its placard and, when Exhibit has one, its poster with the
/// colour the wall takes under it.
pub fn work(lib: &Library, id: Id, note: &str) -> exhibit_core::Result<Value> {
    let d = lib.item(id)?;
    let i = &d.item;
    let director: Vec<&str> = i
        .people
        .iter()
        .filter(|p| p.role == "director")
        .map(|p| p.name.as_str())
        .take(2)
        .collect();
    let started = d
        .play
        .as_ref()
        .is_some_and(|p| !p.watched && p.position_s > 0.0);
    let left_min = d
        .play
        .as_ref()
        .filter(|_| started)
        .map(|p| ((p.duration_s - p.position_s) / 60.0).round().max(1.0));
    // A show plays its next episode.
    let next = d
        .next_episode
        .as_ref()
        .map(|e| json!({ "season": e.season, "episode": e.episode, "title": e.title }));
    let poster = i
        .poster
        .as_deref()
        .and_then(|name| thumbnail(&lib.image_dir(), name));
    Ok(crate::lean(json!({
        "id": i.id,
        "kind": i.kind,
        "title": i.title,
        "year": i.year,
        "director": director,
        "runtime_min": i.runtime_min,
        "left_min": left_min,
        "note": note,
        "watched": d.activity.watched,
        "loved": d.activity.loved,
        "next": next,
        "can_play": (!d.files.is_empty() || i.kind == ItemKind::Show) && d.available,
        "offline": !d.files.is_empty() && !d.available,
        "not_owned": d.files.is_empty() && i.kind == ItemKind::Movie,
        "poster": poster.as_ref().map(|p| p.0.clone()),
        "rgb": poster.map(|p| p.1),
    })))
}

/// A poster made small for the chat, as a data URI, and its average colour. The small copy Exhibit
/// keeps (`-s.jpg`) is read when there is one.
fn thumbnail(dir: &Path, name: &str) -> Option<(String, [u8; 3])> {
    let small = name
        .strip_suffix(".jpg")
        .map(|stem| dir.join(format!("{stem}-s.jpg")))
        .filter(|p| p.exists())
        .unwrap_or_else(|| dir.join(name));
    let img = image::open(small).ok()?;
    let img = if img.width() > POSTER_WIDTH {
        img.resize(
            POSTER_WIDTH,
            u32::MAX,
            image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };
    let rgb = img.to_rgb8();
    let (mut r, mut g, mut b) = (0u64, 0u64, 0u64);
    for p in rgb.pixels() {
        r += u64::from(p[0]);
        g += u64::from(p[1]);
        b += u64::from(p[2]);
    }
    let n = u64::from(rgb.width() * rgb.height()).max(1);
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(Cursor::new(&mut jpeg), 78)
        .encode_image(&rgb)
        .ok()?;
    let uri = format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(jpeg)
    );
    Some((uri, [(r / n) as u8, (g / n) as u8, (b / n) as u8]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_poster_shrinks_to_the_wall_and_gives_its_colour() {
        let dir = tempfile::tempdir().unwrap();
        let big = image::RgbImage::from_pixel(600, 900, image::Rgb([200, 40, 20]));
        big.save(dir.path().join("movie-1-poster.jpg")).unwrap();
        let (uri, rgb) = thumbnail(dir.path(), "movie-1-poster.jpg").unwrap();
        assert!(uri.starts_with("data:image/jpeg;base64,"));
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(uri.trim_start_matches("data:image/jpeg;base64,"))
            .unwrap();
        let small = image::load_from_memory(&bytes).unwrap();
        assert_eq!((small.width(), small.height()), (POSTER_WIDTH, 360));
        assert!(rgb[0] > 180 && rgb[1] < 70, "{rgb:?}");
    }

    #[test]
    fn posters_travel_apart_from_what_a_model_may_read() {
        let works = vec![
            json!({ "id": 7, "title": "Heat", "poster": "data:image/jpeg;base64,AAAA" }),
            json!({ "id": 8, "title": "Ran" }),
        ];
        let r = answer(
            json!({ "shown": ["Heat"] }),
            json!({ "heading": "Tonight" }),
            works,
        );
        let wall = r.structured_content.unwrap();
        assert_eq!(wall["heading"], "Tonight");
        assert_eq!(wall["works"][0]["title"], "Heat");
        assert!(wall["works"][0].get("poster").is_none());
        assert_eq!(
            r.meta.unwrap().0[POSTERS]["7"],
            "data:image/jpeg;base64,AAAA"
        );
    }

    #[test]
    fn the_view_is_an_app_page() {
        let ResourceContents::TextResourceContents {
            mime_type, text, ..
        } = resource()
        else {
            panic!("text")
        };
        assert_eq!(mime_type.as_deref(), Some(MIME));
        assert!(text.starts_with("<!doctype html>"));
        assert_eq!(tool_meta().0["ui"]["resourceUri"], URI);
    }
}
