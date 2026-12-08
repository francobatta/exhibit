//! "Add to ChatGPT": Exhibit in OpenAI's ChatGPT desktop app, and in Codex, which shares its
//! settings. The window adds this exe and this library to their `config.toml`
//! (`exhibit_mcp::codex`); the app reads it when it next starts.

use serde::Serialize;

use crate::error::ApiResult;

/// What pressing "Add to ChatGPT" did, for the window to say what comes next.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case", tag = "how")]
pub enum ChatGptAdd {
    /// Exhibit is in the settings; the app sees it once it starts again.
    Added,
    /// Neither the ChatGPT desktop app nor Codex is on this PC.
    Missing,
}

/// Adds Exhibit to the app's settings, replacing an older entry for this library.
#[tauri::command(async)]
pub fn add_to_chatgpt() -> ApiResult<ChatGptAdd> {
    use exhibit_mcp::{codex, setup};
    let Some(config) = codex::config_path() else {
        return Ok(ChatGptAdd::Missing);
    };
    if !installed() {
        return Ok(ChatGptAdd::Missing);
    }
    codex::add(&setup::Launch::current()?, &config)?;
    Ok(ChatGptAdd::Added)
}

/// Whether the ChatGPT desktop app or Codex is on this PC: the app's command, or their settings
/// folder.
pub(crate) fn installed() -> bool {
    app_installed()
        || exhibit_mcp::codex::config_path()
            .and_then(|c| c.parent().map(|d| d.is_dir()))
            .unwrap_or(false)
}

/// Whether the ChatGPT desktop app's Windows package is on this PC: it puts the command
/// `chatgpt-desktop.exe` where packaged apps keep theirs.
fn app_installed() -> bool {
    std::env::var_os("LOCALAPPDATA").is_some_and(|d| {
        let alias = std::path::PathBuf::from(d)
            .join("Microsoft")
            .join("WindowsApps")
            .join("chatgpt-desktop.exe");
        // An app's command is a link with no size: ask for the entry itself.
        std::fs::symlink_metadata(alias).is_ok()
    })
}
