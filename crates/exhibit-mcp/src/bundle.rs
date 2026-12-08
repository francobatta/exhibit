//! Exhibit as a Claude Desktop extension: one `.mcpb` file (a zip with a manifest and an icon)
//! that Claude opens with its own Install window, showing Exhibit's name, icon and tools. The owner
//! presses Install and Exhibit is in every new chat, with nothing to edit and no restart. The
//! bundle holds no program: it starts the Exhibit installed on this PC, on the library the window
//! shows, so the app, the server and the database never drift apart.

use crate::setup::Launch;
use serde_json::{Value, json};
use std::io::Write as _;
use std::path::{Path, PathBuf};

/// The file the extension is written to, in the library's data directory.
pub const BUNDLE_FILE: &str = "Exhibit.mcpb";

/// Exhibit's mark, the lit E, for Claude's Install window, its extension list and the server icon.
pub const ICON_PNG: &[u8] = include_bytes!("../../exhibit-app/icons/128x128@2x.png");

/// Whether `launch` points at a library other than the owner's own (the dev library): then the
/// extension gets a name of its own, so it sits beside the real one instead of replacing it.
pub(crate) fn is_other_library(launch: &Launch) -> bool {
    launch.env.iter().any(|(k, _)| k == "EXHIBIT_DATA_DIR")
}

/// The extension's manifest (MCPB 0.3): who it is, how Claude starts it, and what it offers.
pub fn manifest(launch: &Launch) -> Value {
    let exe = launch.exe.display().to_string();
    let other = is_other_library(launch);
    let tools: Vec<Value> = crate::Exhibit::tool_list()
        .into_iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.title.unwrap_or_else(|| t.description.unwrap_or_default().into_owned()),
            })
        })
        .collect();
    let env: serde_json::Map<String, Value> = launch
        .env
        .iter()
        .map(|(k, v)| (k.clone(), Value::String(v.clone())))
        .collect();
    json!({
        "manifest_version": "0.3",
        "name": if other { "exhibit-dev" } else { "exhibit" },
        "display_name": if other { "Exhibit (dev library)" } else { "Exhibit" },
        "version": env!("CARGO_PKG_VERSION"),
        "description": "Your films and shows in Exhibit, on this PC. Ask what to watch tonight, hang an exhibition on your Home screen, or start a film on the TV.",
        "long_description": LONG_DESCRIPTION,
        "author": { "name": "Exhibit" },
        "icon": "icon.png",
        "server": {
            "type": "binary",
            "entry_point": exe,
            "mcp_config": { "command": exe, "args": ["mcp"], "env": env },
        },
        "tools": tools,
        "tools_generated": false,
        "prompts_generated": true,
        "keywords": ["films", "movies", "shows", "home theatre", "mpv", "recommendations"],
        "compatibility": { "platforms": ["win32"] },
    })
}

const LONG_DESCRIPTION: &str = "Exhibit is the gallery for your own films and shows. This extension lets Claude see that library, so you can simply ask:\n\n\
- *What should we watch tonight? We have about two hours.*\n\
- *Something like Blow Out that I haven't seen.*\n\
- *Hang an exhibition of 1970s paranoia on my Home screen.*\n\
- *Play Heat.*\n\n\
Claude reads your library and what you have watched, loved and rated. It can mark things watched or loved, keep a short taste profile, hang exhibitions on Exhibit's Home screen, sort out files in Needs review, and start a film in mpv, after asking you.\n\n\
Everything stays on this PC. Exhibit never changes, moves or deletes your media files.";

/// The `.mcpb` itself: the manifest and the icon, zipped.
pub fn bundle(launch: &Launch) -> std::io::Result<Vec<u8>> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    let manifest = serde_json::to_vec_pretty(&manifest(launch)).map_err(std::io::Error::other)?;
    zip.start_file("manifest.json", opts)
        .map_err(std::io::Error::other)?;
    zip.write_all(&manifest)?;
    zip.start_file(
        "icon.png",
        opts.compression_method(zip::CompressionMethod::Stored),
    )
    .map_err(std::io::Error::other)?;
    zip.write_all(ICON_PNG)?;
    Ok(zip.finish().map_err(std::io::Error::other)?.into_inner())
}

/// Writes the extension for `launch` into `dir` (the library's data directory), replacing any
/// written before. Answers the file's full path.
pub fn write_bundle(launch: &Launch, dir: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let dir: PathBuf = std::path::absolute(dir)?.components().collect();
    let path = crate::setup::plain_path(dir.join(BUNDLE_FILE));
    std::fs::write(&path, bundle(launch)?)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read as _;

    fn installed() -> Launch {
        Launch {
            exe: PathBuf::from(r"C:\Users\Ana María\AppData\Local\Exhibit\Exhibit.exe"),
            env: vec![],
        }
    }

    #[test]
    fn the_bundle_starts_the_installed_exhibit() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_bundle(&installed(), dir.path()).unwrap();
        assert_eq!(path.file_name().unwrap(), BUNDLE_FILE);
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
        let mut text = String::new();
        zip.by_name("manifest.json")
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        let m: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(m["name"], "exhibit");
        assert_eq!(m["server"]["type"], "binary");
        assert_eq!(
            m["server"]["mcp_config"]["command"],
            r"C:\Users\Ana María\AppData\Local\Exhibit\Exhibit.exe"
        );
        assert_eq!(m["server"]["mcp_config"]["args"], json!(["mcp"]));
        assert_eq!(m["version"], env!("CARGO_PKG_VERSION"));
        let tools = m["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["name"] == "search_library"));
        let mut icon = Vec::new();
        zip.by_name("icon.png")
            .unwrap()
            .read_to_end(&mut icon)
            .unwrap();
        assert_eq!(icon, ICON_PNG);
    }

    #[test]
    fn the_dev_library_installs_beside_the_real_one() {
        let launch = Launch {
            env: vec![("EXHIBIT_DATA_DIR".into(), r"C:\dev data".into())],
            ..installed()
        };
        let m = manifest(&launch);
        assert_eq!(m["name"], "exhibit-dev");
        assert_eq!(
            m["server"]["mcp_config"]["env"]["EXHIBIT_DATA_DIR"],
            r"C:\dev data"
        );
    }
}
