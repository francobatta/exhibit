//! "Add to ChatGPT": Exhibit as a local MCP server of OpenAI's ChatGPT desktop app, which carries
//! Codex and shares its settings: one `[mcp_servers.<name>]` table in `config.toml`, in the folder
//! `CODEX_HOME` names or `~/.codex`. The table starts the Exhibit installed on this PC on the library
//! the window shows, as the Claude extension does (`bundle`). Only Exhibit's own table is written:
//! every other line of the file stays as it is, comments and order included. The app reads the file
//! when it starts, so it needs a restart to see Exhibit.

use crate::setup::Launch;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use toml_edit::{Array, DocumentMut, Item, Table, value};

/// How long the app waits for Exhibit to answer at start, in seconds: an Exhibit that opens a large
/// library from a sleeping drive takes longer than the app's default of ten.
const STARTUP_TIMEOUT_S: i64 = 30;

/// The settings file of ChatGPT's desktop app and Codex, where it is on this PC.
pub fn config_path() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("CODEX_HOME").filter(|h| !h.is_empty()) {
        return Some(PathBuf::from(home).join("config.toml"));
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".codex").join("config.toml"))
}

/// The server's name in the app: `exhibit`, or `exhibit-dev` for another library, so the dev
/// library sits beside the owner's own instead of replacing it.
pub fn server_name(launch: &Launch) -> &'static str {
    if crate::bundle::is_other_library(launch) {
        "exhibit-dev"
    } else {
        "exhibit"
    }
}

/// Puts Exhibit's table into the settings file at `config`, replacing an older one of the same
/// name and keeping everything else. A file the app could not read either is left untouched.
pub fn add(launch: &Launch, config: &Path) -> std::io::Result<()> {
    let text = match std::fs::read_to_string(config) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e),
    };
    let mut doc: DocumentMut = text.parse().map_err(|e| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!(
                "{} is not valid TOML, so it was left as it is: {e}",
                config.display()
            ),
        )
    })?;
    let servers = doc
        .entry("mcp_servers")
        .or_insert_with(|| {
            let mut t = Table::new();
            t.set_implicit(true);
            Item::Table(t)
        })
        .as_table_mut()
        .ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("mcp_servers in {} is not a table", config.display()),
            )
        })?;
    servers.insert(server_name(launch), Item::Table(table(launch)));
    write_atomically(config, doc.to_string().as_bytes())
}

/// Whether the settings file at `config` already starts this exe for this library, and has not
/// turned it off.
pub fn is_added(launch: &Launch, config: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(config) else {
        return false;
    };
    let Ok(doc) = text.parse::<DocumentMut>() else {
        return false;
    };
    let Some(ours) = doc
        .get("mcp_servers")
        .and_then(|s| s.get(server_name(launch)))
    else {
        return false;
    };
    let same_exe = ours.get("command").and_then(|c| c.as_str())
        == Some(launch.exe.display().to_string().as_str());
    let on = ours.get("enabled").and_then(|e| e.as_bool()) != Some(false);
    same_exe && on
}

/// Exhibit's table: the exe with `mcp`, its library's environment, and the wait at start.
fn table(launch: &Launch) -> Table {
    let mut t = Table::new();
    t["command"] = value(launch.exe.display().to_string());
    let mut args = Array::new();
    args.push("mcp");
    t["args"] = value(args);
    t["startup_timeout_sec"] = value(STARTUP_TIMEOUT_S);
    if !launch.env.is_empty() {
        let mut env = Table::new();
        for (k, v) in &launch.env {
            env[k.as_str()] = value(v.as_str());
        }
        t.insert("env", Item::Table(env));
    }
    t
}

/// Writes beside the file and then replaces it, so the app never reads half a file.
fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(".config.toml.exhibit");
    {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed() -> Launch {
        Launch {
            exe: PathBuf::from(r"C:\Program Files\Exhibit\Exhibit.exe"),
            env: vec![],
        }
    }

    const THEIRS: &str = r#"notify = [ "C:\\x.exe", "turn-ended" ]

# The owner's own server.
[mcp_servers.node_repl]
args = []
command = 'C:\Program Files\node_repl.exe'

[mcp_servers.node_repl.env]
CODEX_HOME = 'C:\Users\o\.codex'

[windows]
sandbox = "elevated"
"#;

    #[test]
    fn exhibit_joins_the_servers_and_nothing_else_changes() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.toml");
        std::fs::write(&config, THEIRS).unwrap();
        add(&installed(), &config).unwrap();
        let after = std::fs::read_to_string(&config).unwrap();
        let start = after.find("[mcp_servers.exhibit]").unwrap();
        let end = start + after[start..].find("\n\n").unwrap() + 2;
        assert_eq!(format!("{}{}", &after[..start], &after[end..]), THEIRS);
        let doc: DocumentMut = after.parse().unwrap();
        let ours = &doc["mcp_servers"]["exhibit"];
        assert_eq!(
            ours["command"].as_str(),
            Some(r"C:\Program Files\Exhibit\Exhibit.exe")
        );
        assert_eq!(ours["args"][0].as_str(), Some("mcp"));
        assert!(ours.get("env").is_none());

        // Pressing it again replaces Exhibit's table and adds nothing.
        add(&installed(), &config).unwrap();
        assert_eq!(std::fs::read_to_string(&config).unwrap(), after);
    }

    #[test]
    fn the_dev_library_sits_beside_the_owners_own() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join(".codex").join("config.toml");
        let dev = Launch {
            env: vec![("EXHIBIT_DATA_DIR".into(), r"C:\dev data".into())],
            ..installed()
        };
        add(&installed(), &config).unwrap();
        add(&dev, &config).unwrap();
        let doc: DocumentMut = std::fs::read_to_string(&config).unwrap().parse().unwrap();
        assert!(doc["mcp_servers"]["exhibit"].get("env").is_none());
        assert_eq!(
            doc["mcp_servers"]["exhibit-dev"]["env"]["EXHIBIT_DATA_DIR"].as_str(),
            Some(r"C:\dev data")
        );
    }

    #[test]
    fn exhibit_is_added_once_its_table_starts_this_exe() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.toml");
        assert!(!is_added(&installed(), &config));
        add(&installed(), &config).unwrap();
        assert!(is_added(&installed(), &config));
        let moved = Launch {
            exe: PathBuf::from(r"D:ElsewhereExhibit.exe"),
            env: vec![],
        };
        assert!(!is_added(&moved, &config));
        let off = std::fs::read_to_string(&config).unwrap().replace(
            "startup_timeout_sec = 30",
            "startup_timeout_sec = 30
enabled = false",
        );
        std::fs::write(&config, off).unwrap();
        assert!(!is_added(&installed(), &config));
    }

    #[test]
    fn a_file_the_app_could_not_read_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.toml");
        std::fs::write(&config, "[broken").unwrap();
        assert!(add(&installed(), &config).is_err());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), "[broken");
    }
}
