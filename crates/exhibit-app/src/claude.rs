//! "Add to Claude": Exhibit as a Claude Desktop extension, in one press. The window writes the
//! extension for this exe and this library (`exhibit_mcp::bundle`) and starts Claude with it, as
//! opening a file with an app does; Claude shows its own Install window. Claude from its Windows
//! package registers no file type for extensions, only the command `claude-desktop.exe`, so that
//! comes first; an install that registers `.mcpb` is opened through it. Only a Claude with
//! neither gets the extension shown in its folder, ready to drop into Claude.

use serde::Serialize;

use crate::error::ApiResult;

/// What pressing "Add to Claude" did, for the window to say what comes next.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case", tag = "how")]
pub enum ClaudeAdd {
    /// Claude opened the extension and asks the owner to install it.
    Opened,
    /// The extension is selected in its folder; the owner drops it into Claude's Settings > Extensions.
    Shown { path: String },
    /// Claude Desktop is not on this PC.
    Missing,
}

/// Writes the extension afresh and hands it to Claude.
#[tauri::command(async)]
pub fn add_to_claude() -> ApiResult<ClaudeAdd> {
    use exhibit_mcp::{bundle, setup};
    let path = bundle::write_bundle(&setup::Launch::current()?, &exhibit_core::db::data_dir())?;
    let file = path.display().to_string();
    if let Some(claude) = claude_command()
        && std::process::Command::new(claude)
            .arg(&path)
            .spawn()
            .is_ok()
    {
        return Ok(ClaudeAdd::Opened);
    }
    if handled("mcpb", false) && crate::services::shell_open(&file).is_ok() {
        return Ok(ClaudeAdd::Opened);
    }
    if !handled("claude", true) {
        return Ok(ClaudeAdd::Missing);
    }
    show_in_folder(&path)?;
    Ok(ClaudeAdd::Shown { path: file })
}

/// Whether some program on this PC opens files of type `ext`, or links of scheme `ext` when
/// `protocol` (Claude Desktop registers `claude://`). Read from the registry's classes, where
/// packaged apps (Claude Desktop from the Store or its own installer) register too; they leave no
/// command line for `AssocQueryString` to find.
#[cfg(windows)]
fn handled(ext: &str, protocol: bool) -> bool {
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CLASSES_ROOT, KEY_READ, RegCloseKey, RegOpenKeyExW,
    };
    let name = if protocol {
        ext.to_string()
    } else {
        format!(".{ext}")
    };
    let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    let mut key: HKEY = std::ptr::null_mut();
    // SAFETY: `wide` is NUL-terminated; `key` is closed when it was opened.
    unsafe {
        if RegOpenKeyExW(HKEY_CLASSES_ROOT, wide.as_ptr(), 0, KEY_READ, &mut key) != 0 {
            return false;
        }
        RegCloseKey(key);
    }
    true
}

#[cfg(not(windows))]
fn handled(_ext: &str, _protocol: bool) -> bool {
    false
}

/// Whether Claude Desktop is on this PC: its package's command, or its `claude://` links.
pub(crate) fn installed() -> bool {
    claude_command().is_some() || handled("claude", true)
}

/// The command Claude Desktop's Windows package puts on this PC, when it is installed.
fn claude_command() -> Option<std::path::PathBuf> {
    let alias = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
        .join("Microsoft")
        .join("WindowsApps")
        .join("claude-desktop.exe");
    // An app's command is a link with no size: `exists` follows it, so ask for the entry itself.
    std::fs::symlink_metadata(&alias).ok().map(|_| alias)
}

/// Opens the file's folder with the file selected.
#[cfg(windows)]
fn show_in_folder(path: &std::path::Path) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{}\"", path.display()))
        .spawn()
        .map(|_| ())
}

#[cfg(not(windows))]
fn show_in_folder(path: &std::path::Path) -> std::io::Result<()> {
    std::process::Command::new("xdg-open")
        .arg(path.parent().unwrap_or(path))
        .spawn()
        .map(|_| ())
}
