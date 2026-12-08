//! The chat apps Exhibit adds itself to (Claude Desktop, the ChatGPT desktop app), as Settings shows
//! them: whether each is on this PC, and whether it already starts this Exhibit on this library.
//! Read from the apps' own files, so the window knows without asking the owner.

use exhibit_mcp::{bundle, codex, setup::Launch};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::error::ApiResult;

/// One app, as far as Exhibit is concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Presence {
    /// Not on this PC.
    Missing,
    /// On this PC, without Exhibit.
    Ready,
    /// It starts this Exhibit on this library.
    Added,
}

#[derive(Clone, Debug, Serialize)]
pub struct ChatApps {
    pub claude: Presence,
    pub chatgpt: Presence,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatApp {
    Claude,
    Chatgpt,
}

/// Where each app stands with Exhibit.
#[tauri::command(async)]
pub fn chat_apps() -> ApiResult<ChatApps> {
    let launch = Launch::current()?;
    let claude = if claude_has(&launch) {
        Presence::Added
    } else if crate::claude::installed() {
        Presence::Ready
    } else {
        Presence::Missing
    };
    let config = codex::config_path();
    let chatgpt = if config
        .as_deref()
        .is_some_and(|c| codex::is_added(&launch, c))
    {
        Presence::Added
    } else if crate::chatgpt::installed() {
        Presence::Ready
    } else {
        Presence::Missing
    };
    Ok(ChatApps { claude, chatgpt })
}

/// Opens the app's download page in the browser, for an owner who does not have it yet.
#[tauri::command(async)]
pub fn get_chat_app(app: ChatApp) -> ApiResult<()> {
    crate::services::shell_open(match app {
        ChatApp::Claude => "https://claude.ai/download",
        ChatApp::Chatgpt => "https://chatgpt.com/download",
    })?;
    Ok(())
}

/// Whether Claude Desktop has Exhibit's extension for this exe and library, switched on. Claude
/// unpacks an extension into `Claude Extensions\local.mcpb.<author>.<name>` under its data folder,
/// which is `%APPDATA%\Claude` from its own installer and `%LOCALAPPDATA%\Claude-Data\<package>`
/// from its Windows package, with the switch in `Claude Extensions Settings\<that name>.json`.
fn claude_has(launch: &Launch) -> bool {
    let name = bundle::manifest(launch)["name"]
        .as_str()
        .unwrap_or("exhibit")
        .to_string();
    let id = format!("local.mcpb.exhibit.{name}");
    claude_data_dirs()
        .iter()
        .any(|root| extension_is_ours(root, &id, launch))
}

fn claude_data_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(roaming) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(roaming).join("Claude"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA")
        && let Ok(packages) = std::fs::read_dir(PathBuf::from(local).join("Claude-Data"))
    {
        dirs.extend(packages.flatten().map(|e| e.path()));
    }
    dirs
}

fn extension_is_ours(root: &Path, id: &str, launch: &Launch) -> bool {
    let read = |p: PathBuf| -> Option<serde_json::Value> {
        serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()
    };
    let Some(manifest) = read(
        root.join("Claude Extensions")
            .join(id)
            .join("manifest.json"),
    ) else {
        return false;
    };
    let same_exe = manifest["server"]["mcp_config"]["command"].as_str()
        == Some(launch.exe.display().to_string().as_str());
    let on = read(
        root.join("Claude Extensions Settings")
            .join(format!("{id}.json")),
    )
    .is_none_or(|s| s["isEnabled"] != false);
    same_exe && on
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claudes_copy_of_the_extension_counts_when_it_starts_this_exe_and_is_on() {
        let root = tempfile::tempdir().unwrap();
        let launch = Launch {
            exe: PathBuf::from(r"C:\Program Files\Exhibit\Exhibit.exe"),
            env: vec![],
        };
        let id = "local.mcpb.exhibit.exhibit";
        assert!(!extension_is_ours(root.path(), id, &launch));
        let ext = root.path().join("Claude Extensions").join(id);
        std::fs::create_dir_all(&ext).unwrap();
        std::fs::write(
            ext.join("manifest.json"),
            bundle::manifest(&launch).to_string(),
        )
        .unwrap();
        assert!(extension_is_ours(root.path(), id, &launch));
        let settings = root.path().join("Claude Extensions Settings");
        std::fs::create_dir_all(&settings).unwrap();
        std::fs::write(
            settings.join(format!("{id}.json")),
            r#"{"isEnabled": false}"#,
        )
        .unwrap();
        assert!(!extension_is_ours(root.path(), id, &launch));
    }
}
