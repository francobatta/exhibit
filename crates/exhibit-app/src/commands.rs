//! One command per `Library` operation. Quick calls share the state's pool of connections;
//! calls that wait on the network or on tool processes (`detect_tools` runs each tool's
//! `--version`) open their own, so they never hold one of those for long.

use std::path::{Path, PathBuf};

use exhibit_core::cache::CacheStatus;
use exhibit_core::catalogue::{FindQuery, Findings, WorkView};
use exhibit_core::curator::Spotlight;
use exhibit_core::exhibition::Exhibition;
use exhibit_core::filter::Facets;
use exhibit_core::hold::{Target, WorkRef};
use exhibit_core::identify::IdentifyScope;
use exhibit_core::model::{Candidate, CastMember, Id, ItemKind, Source};
use exhibit_core::notice::Notice;
use exhibit_core::query::{HistoryEntry, ItemDetail, ItemSummary, SearchQuery, Shelf};
use exhibit_core::similar::Similar;
use exhibit_core::tools::{Tool, ToolStatus};
use exhibit_core::{Library, LibraryStatus};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::downloads::DownloadStatus;
use crate::error::{ApiError, ApiResult};
use crate::folders::{self, Folder};
use crate::playback;
use crate::state::AppState;
use crate::worker::{Job, JobStatus};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Boot {
    status: LibraryStatus,
    image_dir: String,
    first_run: bool,
}

#[tauri::command(async)]
pub fn boot(state: State<'_, AppState>) -> ApiResult<Boot> {
    let status = state.lib().status()?;
    Ok(Boot {
        first_run: status.sources.is_empty(),
        image_dir: state.image_dir.to_string_lossy().to_string(),
        status,
    })
}

#[tauri::command(async)]
pub fn status(state: State<'_, AppState>) -> ApiResult<LibraryStatus> {
    Ok(state.lib().status()?)
}

#[tauri::command(async)]
pub fn search(state: State<'_, AppState>, query: SearchQuery) -> ApiResult<Vec<ItemSummary>> {
    Ok(state.lib().search(&query)?)
}

#[tauri::command(async)]
pub fn facets(state: State<'_, AppState>, kind: Option<ItemKind>) -> ApiResult<Facets> {
    Ok(state.lib().facets(kind)?)
}

/// The exhibitions hanging on Home, the most recently hung first.
#[tauri::command(async)]
pub fn exhibitions(state: State<'_, AppState>) -> ApiResult<Vec<Exhibition>> {
    Ok(state.lib().exhibitions()?)
}

/// The work a curator put forward on Home, with its headline and note; none when none stands.
#[tauri::command(async)]
pub fn spotlight(state: State<'_, AppState>) -> ApiResult<Option<Spotlight>> {
    Ok(state.lib().spotlight()?)
}

#[tauri::command(async)]
pub fn similar(state: State<'_, AppState>, id: Id, limit: u32) -> ApiResult<Vec<Similar>> {
    Ok(state.lib().similar(id, limit)?)
}

#[tauri::command(async)]
pub fn item(state: State<'_, AppState>, id: Id) -> ApiResult<ItemDetail> {
    Ok(state.lib().item(id)?)
}

#[tauri::command(async)]
pub fn shelf(state: State<'_, AppState>, shelf: Shelf, limit: u32) -> ApiResult<Vec<ItemSummary>> {
    Ok(state.lib().shelf(shelf, limit)?)
}

#[tauri::command(async)]
pub fn needs_review(state: State<'_, AppState>) -> ApiResult<Vec<ItemDetail>> {
    Ok(state.lib().needs_review()?)
}

/// What wants the owner now, most pressing first, each with whether they have seen it.
#[tauri::command(async)]
pub fn notices(state: State<'_, AppState>) -> ApiResult<Vec<Notice>> {
    Ok(state.lib().notices()?)
}

/// The owner has opened the notices: those named stay unlit until they grow or return.
#[tauri::command(async)]
pub fn mark_notices_seen(state: State<'_, AppState>, ids: Vec<String>) -> ApiResult<()> {
    state.lib().mark_notices_seen(&ids)?;
    Ok(())
}

#[tauri::command(async)]
pub fn history(state: State<'_, AppState>, limit: u32) -> ApiResult<Vec<HistoryEntry>> {
    Ok(state.lib().history(limit)?)
}

#[tauri::command(async)]
pub fn set_watched(state: State<'_, AppState>, id: Id, watched: bool) -> ApiResult<()> {
    state.lib().set_watched(id, watched)?;
    state.changed.notify();
    Ok(())
}

#[tauri::command(async)]
pub fn set_loved(state: State<'_, AppState>, id: Id, loved: bool) -> ApiResult<()> {
    state.lib().set_loved(id, loved)?;
    state.changed.notify();
    Ok(())
}

#[tauri::command(async)]
pub fn apply_match(
    state: State<'_, AppState>,
    item_id: Id,
    tmdb_id: i64,
    kind: ItemKind,
) -> ApiResult<()> {
    Library::open_default()?.apply_match(item_id, tmdb_id, kind)?;
    state.changed.notify();
    Ok(())
}

#[tauri::command(async)]
pub fn move_to_other(state: State<'_, AppState>, id: Id) -> ApiResult<()> {
    state.lib().move_to_other(id)?;
    state.changed.notify();
    Ok(())
}

/// Films, shows and people on TMDB, owned or not; answers come from the cache when it has them.
#[tauri::command(async)]
pub fn find(query: FindQuery) -> ApiResult<Findings> {
    Ok(Library::open_default()?.find(&query)?)
}

/// A work on TMDB the library holds no row for, as its details screen shows it.
#[tauri::command(async)]
pub fn work_view(work: WorkRef) -> ApiResult<WorkView> {
    Ok(Library::open_default()?.work_view(work)?)
}

/// The row of a work, made (and held only while something holds it) when it has none: marking a
/// work the owner does not have as watched or loved goes through here first.
#[tauri::command(async)]
pub fn resolve(state: State<'_, AppState>, work: Target) -> ApiResult<Id> {
    let id = Library::open_default()?.resolve(work)?;
    state.changed.notify();
    Ok(id)
}

/// Puts a work on the watchlist, or takes it off; a work with no file then held by nothing is let
/// go. Its row's id, if it still has one.
#[tauri::command(async)]
pub fn set_wanted(state: State<'_, AppState>, work: Target, on: bool) -> ApiResult<Option<Id>> {
    let id = Library::open_default()?.set_wanted(work, on)?;
    state.changed.notify();
    Ok(id)
}

#[tauri::command(async)]
pub fn cache_status(state: State<'_, AppState>) -> ApiResult<CacheStatus> {
    Ok(state.lib().cache_status()?)
}

#[tauri::command(async)]
pub fn set_cache_limit(state: State<'_, AppState>, mb: u32) -> ApiResult<CacheStatus> {
    let lib = state.lib();
    lib.set_cache_limit(mb)?;
    Ok(lib.cache_status()?)
}

#[tauri::command(async)]
pub fn clear_cache(state: State<'_, AppState>) -> ApiResult<CacheStatus> {
    let lib = state.lib();
    lib.clear_cache()?;
    Ok(lib.cache_status()?)
}

#[tauri::command(async)]
pub fn lookup(text: String, kind: ItemKind, year: Option<i32>) -> ApiResult<Vec<Candidate>> {
    Ok(Library::open_default()?.lookup(&text, kind, year)?)
}

/// Adds the folder and queues its first refresh.
#[tauri::command(async)]
pub fn add_source(state: State<'_, AppState>, path: String) -> ApiResult<Source> {
    let source = state.lib().add_source(Path::new(&path))?;
    state.changed.notify();
    state.worker.enqueue(Job::Refresh(Some(source.id)));
    Ok(source)
}

#[tauri::command(async)]
pub fn remove_source(state: State<'_, AppState>, id: Id) -> ApiResult<()> {
    state.lib().remove_source(id)?;
    state.changed.notify();
    Ok(())
}

/// Drive roots for no `path`; otherwise its sub-folders, then its files ending `.<ext>` when
/// `ext` is given (a tool's `exe`).
#[tauri::command(async)]
pub fn list_folders(path: Option<String>, ext: Option<String>) -> ApiResult<Vec<Folder>> {
    Ok(folders::list_folders(
        path.as_deref().map(Path::new),
        ext.as_deref(),
    )?)
}

#[tauri::command(async)]
pub fn detect_tools() -> ApiResult<Vec<ToolStatus>> {
    Ok(Library::open_default()?.detect_tools()?)
}

#[tauri::command(async)]
pub fn set_tool_path(
    state: State<'_, AppState>,
    tool: Tool,
    path: Option<String>,
) -> ApiResult<()> {
    state
        .lib()
        .set_tool_path(tool, path.map(PathBuf::from).as_deref())?;
    state.changed.notify();
    Ok(())
}

/// Takes effect from the next launch.
#[tauri::command(async)]
pub fn set_intro(state: State<'_, AppState>, on: bool) -> ApiResult<()> {
    state.lib().set_intro(on)?;
    state.changed.notify();
    Ok(())
}

/// Chooses the language, then fetches the library's text in it if it is not all there yet.
#[tauri::command(async)]
pub fn set_language(state: State<'_, AppState>, language: String) -> ApiResult<()> {
    state.lib().set_language(&language)?;
    state.changed.notify();
    state.worker.enqueue(Job::Translate);
    Ok(())
}

#[tauri::command(async)]
pub fn set_date_format(state: State<'_, AppState>, format: String) -> ApiResult<()> {
    state.lib().set_date_format(&format)?;
    state.changed.notify();
    Ok(())
}

/// Starts downloading mpv and ffmpeg; returns at once, false when a download is already
/// running. Progress arrives as `tools-download`.
#[tauri::command(async)]
pub fn download_tools(app: AppHandle, state: State<'_, AppState>) -> bool {
    state
        .downloads
        .start(app, state.worker.clone(), state.changed.clone())
}

#[tauri::command(async)]
pub fn tools_download_status(state: State<'_, AppState>) -> DownloadStatus {
    state.downloads.status()
}

/// The secrets the window may set: the TMDB key and the agent key.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretName {
    Tmdb,
    Agent,
}

impl SecretName {
    /// Read from the command's string, so an unknown name is an `invalid` error the window
    /// can show rather than a failure to call the command at all.
    pub fn parse(name: &str) -> ApiResult<SecretName> {
        serde_json::from_value(serde_json::Value::from(name)).map_err(|_| {
            ApiError::invalid("secret.unknown", &format!("no secret is called \"{name}\""))
        })
    }

    fn key(self) -> &'static str {
        match self {
            SecretName::Tmdb => "tmdb",
            SecretName::Agent => "agent",
        }
    }
}

/// The value goes to the credential store and is never echoed back.
#[tauri::command(async)]
pub fn set_secret(
    state: State<'_, AppState>,
    name: String,
    value: Option<String>,
) -> ApiResult<()> {
    let name = SecretName::parse(&name)?;
    state.lib().set_secret(name.key(), value.as_deref())?;
    state.changed.notify();
    Ok(())
}

#[tauri::command(async)]
pub fn refresh(state: State<'_, AppState>, source: Option<Id>) {
    state.worker.enqueue(Job::Refresh(source));
}

#[tauri::command(async)]
pub fn identify(state: State<'_, AppState>, scope: IdentifyScope) {
    state.worker.enqueue(Job::Identify(scope));
}

#[tauri::command(async)]
pub fn job_status(state: State<'_, AppState>) -> JobStatus {
    state.worker.status()
}

#[tauri::command(async)]
pub fn play(app: AppHandle, id: Id, resume: bool) -> ApiResult<()> {
    playback::play(&app, id, resume)
}

#[tauri::command(async)]
pub fn window_fullscreen(app: AppHandle, on: bool) -> ApiResult<()> {
    if let Some(w) = app.get_webview_window("main") {
        w.set_fullscreen(on)
            .map_err(|e| std::io::Error::other(e.to_string()))?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn window_is_fullscreen(app: AppHandle) -> ApiResult<bool> {
    match app.get_webview_window("main") {
        Some(w) => Ok(w
            .is_fullscreen()
            .map_err(|e| std::io::Error::other(e.to_string()))?),
        None => Ok(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_secrets_can_be_set() {
        assert_eq!(SecretName::parse("tmdb").unwrap().key(), "tmdb");
        assert_eq!(SecretName::parse("agent").unwrap().key(), "agent");
        for bad in ["", "TMDB", "openai", "tmdb "] {
            let e = SecretName::parse(bad).unwrap_err();
            assert_eq!(e.kind, "invalid", "{bad:?}");
        }
    }
}

/// The cast of a work with portraits. Its own connection, like `lookup`, so fetching portraits
/// never holds the library from the other commands.
#[tauri::command(async)]
pub fn cast(id: Id) -> ApiResult<Vec<CastMember>> {
    Ok(Library::open_default()?.cast(id)?)
}

/// The line the owner copies to their AI agent: it sends the agent to the instructions, written
/// afresh into the data directory for this exe and the library this window shows, so the agent
/// registers Exhibit's MCP server for good. `reply_in` names the window's language when it is not
/// English, so the agent answers in it.
#[tauri::command(async)]
pub fn agent_prompt(reply_in: Option<String>) -> ApiResult<String> {
    use exhibit_mcp::setup;
    let path =
        setup::write_instructions(&setup::Launch::current()?, &exhibit_core::db::data_dir())?;
    Ok(setup::prompt(&path, reply_in.as_deref()))
}
