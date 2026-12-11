//! Exhibit's MCP server: the library's operations as tools for an outside agent (Claude Code,
//! Claude Desktop, any MCP client), over stdio. It is a thin front end like the window and the
//! CLI: every tool calls `exhibit_core::Library`, so there is nothing here an agent can do that
//! the core does not check. Answers are compact JSON, with empty and false fields left out, so an
//! agent spends its tokens on the library and not on the wrapping.

use exhibit_core::catalogue::{FindQuery, FoundWork};
use exhibit_core::curator::NewSpotlight;
use exhibit_core::exhibition::{
    Hang, MAX_EXHIBITIONS, MAX_NOTE, MAX_TITLE, MAX_WALL_TEXT, MAX_WORKS, MIN_WORKS, NewExhibition,
};
use exhibit_core::hold::{Target, WorkRef};
use exhibit_core::insights::PeopleOrder;
use exhibit_core::model::{Id, ItemKind, Person};
use exhibit_core::query::{ItemDetail, ItemSummary, SearchQuery, Shelf};
use exhibit_core::{Library, Result as CoreResult};
use rmcp::handler::server::router::prompt::PromptRouter;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CallToolResult, ContentBlock, Implementation, PromptMessage, Role, ServerCapabilities,
    ServerConfig,
};
use rmcp::{
    ErrorData as McpError, ServerHandler, ServiceExt, prompt, prompt_handler, prompt_router, tool,
    tool_handler, tool_router,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::sync::{Arc, Mutex, MutexGuard};

pub mod bundle;
pub mod codex;
pub mod setup;
pub mod wall;

/// `mcp` and its flags, the same from the window's exe and the CLI. Bare, it serves the library
/// on stdin and stdout until the client goes. `--check` starts this exe as a client would and
/// reports whether the server answers. `--setup` writes the instructions that set an agent up
/// into `data_dir` and prints the line that sends an agent to them. `--bundle` writes the Claude
/// Desktop extension into `data_dir` and prints its path. `--chatgpt` adds the server to the
/// ChatGPT desktop app's and Codex's config.toml and prints its path. Answers the exit code.
pub fn main(
    flag: Option<&str>,
    open: fn() -> CoreResult<Library>,
    data_dir: &std::path::Path,
) -> i32 {
    match flag {
        None => match serve(open) {
            Ok(()) => 0,
            Err(e) => {
                // stdout carries the protocol: nothing else may be written there.
                eprintln!("exhibit mcp: {e}");
                1
            }
        },
        Some("--check") | Some("--setup") | Some("--bundle") | Some("--chatgpt") => {
            let launch = match setup::Launch::current() {
                Ok(l) => l,
                Err(e) => {
                    eprintln!("exhibit mcp: {e}");
                    return 1;
                }
            };
            if flag == Some("--chatgpt") {
                let Some(config) = codex::config_path() else {
                    eprintln!("exhibit mcp: no home folder to find ChatGPT's settings in");
                    return 1;
                };
                return match codex::add(&launch, &config) {
                    Ok(()) => {
                        println!("{}", config.display());
                        0
                    }
                    Err(e) => {
                        eprintln!("exhibit mcp: could not add Exhibit to ChatGPT: {e}");
                        1
                    }
                };
            }
            if flag == Some("--bundle") {
                return match bundle::write_bundle(&launch, data_dir) {
                    Ok(path) => {
                        println!("{}", path.display());
                        0
                    }
                    Err(e) => {
                        eprintln!("exhibit mcp: could not write the Claude extension: {e}");
                        1
                    }
                };
            }
            if flag == Some("--setup") {
                return match setup::write_instructions(&launch, data_dir) {
                    Ok(path) => {
                        println!("{}", setup::prompt(&path, None));
                        0
                    }
                    Err(e) => {
                        eprintln!("exhibit mcp: could not write the instructions: {e}");
                        1
                    }
                };
            }
            let checked = setup::check(&launch);
            println!("{}", setup::report(&launch, &checked));
            i32::from(checked.is_err())
        }
        Some(other) => {
            eprintln!(
                "exhibit mcp: unknown option {other}; use --check, --setup or --bundle, or nothing to serve"
            );
            2
        }
    }
}

/// Runs the server on stdin and stdout until the client goes. `open` opens the library; it is
/// called again for each play, which runs mpv on a thread of its own.
pub fn serve(open: fn() -> CoreResult<Library>) -> std::io::Result<()> {
    let lib = open().map_err(std::io::Error::other)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async move {
        let server = Exhibit::new(lib, open);
        let running = server
            .serve(rmcp::transport::stdio())
            .await
            .map_err(std::io::Error::other)?;
        running.waiting().await.map_err(std::io::Error::other)?;
        Ok(())
    })
}

const INSTRUCTIONS: &str = "Exhibit is the owner's home-theatre gallery: their own films and shows on this PC, played in mpv on their TV. \
Exhibit recommends nothing by itself: you are its curator. Use these tools whenever they talk about their films or shows, what to watch, or Exhibit itself. \
Call library_overview once at the start: it gives the library, their taste profile, what stands on Home, and the moment (local time, weekday, time zone). \
Read the moment as a programmer would: the hour (a short film late at night, a long one on a free afternoon), the weekday, the season and holidays where they live (judge the hemisphere from the time zone), and fit the picks to it. \
Recommend from their library unless they ask otherwise: two to four picks that can play now (not offline), mostly unwatched, \
each with one line of why drawn from what the tools return (a director, a keyword, a thread to something they loved, a lead from curation_leads). \
Beyond the library, find_works looks up any film, show or person on TMDB (a person's filmography, by name), each marked with what the owner has, has seen and has on their watchlist; looking holds nothing. \
similar_works with beyond_library, and curation_leads' pointed_to, give the works the owner's own library keeps leading to that they do not have. \
Exhibitions may mix works the owner has with works they do not, in any proportion (name those by tmdb_id and kind); those hang unlit and cannot play. \
Put a work on their watchlist (set_wanted) only when they ask. Exhibit never downloads or finds files: a work they do not have joins the library by itself when its file appears in one of their folders. \
Check past_picks before suggesting: do not put forward again what they passed over lately, and learn from what they played. \
Present picks with show_works, which hangs them as posters in the chat with your notes, then add a sentence or two; keep it short, they may be reading from a sofa. \
Home is yours to arrange: set_spotlight puts one work forward with your headline and line of why, and hang_exhibition hangs shelves; give each a time to come down (for_hours, for_days) when it belongs to a moment. \
Every id comes from these tools: never make one up. Keywords are TMDB's, in English, whatever language you speak; write titles, headlines and notes in the owner's language. \
play starts a work on their screen, through Exhibit's window when it is open: play only when they ask or agree. \
Writes are limited to Exhibit's own state: watched and loved marks, the watchlist, the taste profile, the spotlight, exhibitions (shelves on their Home screen) and matches in Needs review. \
Nothing here touches their media files.";

#[derive(Clone)]
pub struct Exhibit {
    lib: Arc<Mutex<Library>>,
    open: fn() -> CoreResult<Library>,
    tool_router: ToolRouter<Self>,
    prompt_router: PromptRouter<Self>,
}

impl Exhibit {
    pub fn new(lib: Library, open: fn() -> CoreResult<Library>) -> Self {
        Exhibit {
            lib: Arc::new(Mutex::new(lib)),
            open,
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    /// Every tool this server offers, as a client lists them.
    pub fn tool_list() -> Vec<rmcp::model::Tool> {
        Self::tool_router().list_all()
    }

    fn lib(&self) -> MutexGuard<'_, Library> {
        self.lib.lock().unwrap_or_else(|e| e.into_inner())
    }
}

// ---- Parameters. Their doc comments are what the agent reads. ----

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkKind {
    Movie,
    Show,
    /// Anything not confidently a film or a show (concerts, home videos).
    Other,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SeenArg {
    Unwatched,
    /// Started and not finished.
    Started,
    Watched,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SortArg {
    Title,
    Year,
    /// When it came into the library.
    Added,
    Runtime,
    /// When it was last played.
    Played,
    /// The owner's own rating (from Letterboxd).
    MyRating,
    /// The public's scores (IMDb, Rotten Tomatoes, Metacritic, Letterboxd), averaged.
    Rating,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ResolutionArg {
    /// 4K.
    Uhd,
    /// 1080p.
    FullHd,
    /// 720p.
    Hd,
    Sd,
}

/// Every field is optional; an empty search lists the films, shows and other videos.
#[derive(Debug, Default, Deserialize, Serialize, JsonSchema)]
pub struct SearchParams {
    /// Words to find in titles (in any language the library holds), people, genres and descriptions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<WorkKind>,
    /// Genres as library_overview names them; all are required unless any_genre.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub genres: Vec<String>,
    #[serde(default)]
    pub any_genre: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub without_genres: Vec<String>,
    /// TMDB keywords in English ("heist", "neo-noir", "surveillance"); all are required unless any_keyword.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub any_keyword: bool,
    /// People by name, in any role (director, writer, cinematographer, composer, editor, cast); all are required.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub people: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year_min: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year_max: Option<i32>,
    /// Minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_min: Option<i32>,
    /// Minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_max: Option<i32>,
    /// Any of these.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub seen: Vec<SeenArg>,
    /// Only works the owner marked loved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loved: Option<bool>,
    /// Only works whose drive is connected now, so they can play.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available: Option<bool>,
    /// Any of these picture sizes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolution: Vec<ResolutionArg>,
    /// Languages it can be heard in, as library_overview names them ("en", "es").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub audio: Vec<String>,
    /// The owner rated it on a connected service (Letterboxd).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviewed: Option<bool>,
    /// Logged as watched on a connected service.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub logged: Option<bool>,
    /// On the owner's watchlist and not watched yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watchlist: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort: Option<SortArg>,
    /// Each sort has its own natural direction (newest, best rated first); true or false overrides it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub descending: Option<bool>,
    /// At most this many (default 25, at most 100).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<u32>,
    /// Also list watchlist films the owner does not have (they cannot play).
    #[serde(default, rename = "with_wanted")]
    pub include_not_owned: bool,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct WorkId {
    /// A work's id, from search_library or another tool.
    pub id: Id,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SimilarParams {
    pub id: Id,
    /// At most this many (default 12).
    pub limit: Option<u32>,
    /// Instead, the works TMDB recommends after this one that the owner does not have, each
    /// with how many of the library's works also lead to it (pointed_from).
    #[serde(default)]
    pub beyond_library: bool,
}

/// A film or show on TMDB.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct TmdbWork {
    pub tmdb_id: i64,
    pub kind: MatchKind,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct FindParams {
    /// Free text: a title, a name, a phrase. Finds films, shows and people.
    pub text: Option<String>,
    /// A person by name: their films and shows, most popular first, with what they did on each.
    pub person: Option<String>,
    /// A person by TMDB id, from the people an earlier find_works gave.
    pub person_id: Option<i64>,
    /// Films and shows to look up by TMDB id.
    #[serde(default)]
    pub works: Vec<TmdbWork>,
    pub kind: Option<MatchKind>,
    /// At most this many works (default 20, at most 60).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct WantParams {
    /// The work's id in Exhibit, when it has one.
    pub id: Option<Id>,
    /// Or TMDB's id, with kind, from find_works.
    pub tmdb_id: Option<i64>,
    pub kind: Option<MatchKind>,
    /// true puts it on the watchlist, false takes it off.
    pub on: bool,
}

/// A work named by Exhibit's id, or by TMDB's id and kind.
fn target(
    id: Option<Id>,
    tmdb_id: Option<i64>,
    kind: Option<MatchKind>,
) -> Result<Target, McpError> {
    match (id, tmdb_id, kind) {
        (Some(id), None, _) => Ok(Target::Id { id }),
        (None, Some(tmdb_id), Some(kind)) => Ok(Target::Tmdb(WorkRef {
            kind: kind.into(),
            tmdb_id,
        })),
        _ => Err(McpError::invalid_params(
            "name a work by id, or by tmdb_id with kind",
            None,
        )),
    }
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ShelfArg {
    /// Started films and episodes, and the next episode of shows under way.
    ContinueWatching,
    RecentlyAdded,
    /// Films never started.
    Unwatched,
    Loved,
    /// The owner's watchlist from Letterboxd, owned films first.
    Watchlist,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ShelfParams {
    pub shelf: ShelfArg,
    /// At most this many (default 20).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LimitParams {
    /// At most this many (default 20).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct MarkParams {
    pub id: Id,
    pub on: bool,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct TasteParams {
    /// The whole profile, replacing the last: a few short paragraphs in plain words, at most about 200 words.
    pub text: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HangWork {
    /// A film or show by its id in Exhibit.
    pub id: Option<Id>,
    /// Or, for a work the owner does not have, TMDB's id with kind, from find_works.
    pub tmdb_id: Option<i64>,
    pub kind: Option<MatchKind>,
    /// Why it hangs here, in a few words (at most 80 characters): shown under its poster.
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HangParams {
    /// Replace this exhibition; leave out to hang a new one (the oldest comes down beyond six).
    pub id: Option<Id>,
    /// At most 60 characters, a title for a gallery wall, not a sentence.
    pub title: String,
    /// The wall text: two or three sentences in a curator's plain voice, at most 600 characters.
    pub wall_text: String,
    /// 3 to 24 works, in the order they hang.
    pub works: Vec<HangWork>,
    /// Who curated it ("Claude"), shown as its curator.
    pub curator: Option<String>,
    /// How many days it hangs before it comes down by itself (0.25 for tonight, 3 for a long
    /// weekend, 30 for a season); leave out to hang until taken down.
    pub for_days: Option<f64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SpotlightParams {
    /// The film or show to put forward, by id.
    pub id: Id,
    /// A few words over its placard, at most 40 characters ("Tonight", "For a slow Sunday").
    pub headline: String,
    /// Why this work, now, in one line of at most 160 characters, from facts the tools returned.
    #[serde(default)]
    pub note: String,
    /// How many hours it stands before Home goes back to what is under way (5 for an evening);
    /// leave out to stand until replaced.
    pub for_hours: Option<f64>,
    /// Who chose it ("Claude").
    pub curator: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RoleArg {
    Director,
    Writer,
    Cinematographer,
    Composer,
    Editor,
    Cast,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PeopleOrderArg {
    /// The most works in the library first (the default).
    Works,
    /// The most works the owner has not seen first.
    Unwatched,
    /// The most works the owner has seen first.
    Watched,
    /// The owner's highest average rating first; only people with a rated work.
    Rating,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct PeopleParams {
    pub role: RoleArg,
    pub order: Option<PeopleOrderArg>,
    /// Only people with at least this many works in the library (default 2).
    pub min_works: Option<u32>,
    /// At most this many (default 25).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ThreadsParams {
    /// 2 to 40 work ids, from search_library or another tool.
    pub ids: Vec<Id>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ShowWork {
    /// A work's id, from search_library or another tool.
    pub id: Id,
    /// Why it is here, in one short line (at most 100 characters), in the owner's language: shown on its placard.
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ShowParams {
    /// A heading for the wall in a few words ("Tonight", "More like Heat"); leave out for "From your library".
    pub title: Option<String>,
    /// 1 to 12 works, best first.
    pub works: Vec<ShowWork>,
}

/// The most works one wall shows in a chat.
const MAX_SHOWN: usize = 12;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MatchKind {
    Movie,
    Show,
}

impl From<MatchKind> for ItemKind {
    fn from(k: MatchKind) -> ItemKind {
        match k {
            MatchKind::Movie => ItemKind::Movie,
            MatchKind::Show => ItemKind::Show,
        }
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct MatchParams {
    /// The work in needs review.
    pub id: Id,
    /// TMDB's id of the right film or show, from its candidates.
    pub tmdb_id: i64,
    pub kind: MatchKind,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct PlayParams {
    pub id: Id,
    /// Resume where it was left; false starts from the beginning.
    #[serde(default = "yes")]
    pub resume: bool,
}

/// How long play waits for Exhibit's window to take a play before starting mpv itself.
const PLAY_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

fn yes() -> bool {
    true
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CurateArgs {
    /// A theme to build around ("paranoia in the 1970s"); leave out to let the collection suggest one.
    pub theme: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct DoubleArgs {
    /// What should tie the two together ("cons and con men"); leave out to find a pair.
    pub theme: Option<String>,
    /// How many minutes they have for both.
    pub minutes: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RetrospectiveArgs {
    /// The director, actor or other person, by name.
    pub person: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RecommendArgs {
    /// The owner's mood or request, in their words.
    pub mood: Option<String>,
    /// How many minutes they have.
    pub minutes: Option<u32>,
}

// ---- Answers. ----

/// The tool's answer: the value as compact JSON, or what went wrong as a tool error the agent can read.
fn reply(r: CoreResult<Value>) -> Result<CallToolResult, McpError> {
    Ok(match r {
        Ok(v) => CallToolResult::success(vec![ContentBlock::text(v.to_string())]),
        Err(e) => CallToolResult::error(vec![ContentBlock::text(e.to_string())]),
    })
}

/// Unix seconds `amount` units of `unit` seconds from now; `None` for none given. A time that is
/// not to come is passed on as now, for the core to refuse in its own words.
fn until(amount: Option<f64>, unit: f64) -> Option<i64> {
    amount.map(|a| {
        let now = exhibit_core::clock::local_now().unix;
        if a.is_finite() && a > 0.0 {
            now + (a * unit).round() as i64
        } else {
            now
        }
    })
}

/// `v` without nulls, falses, empty strings and empty lists, at any depth.
fn lean(v: Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(
            m.into_iter()
                .map(|(k, v)| (k, lean(v)))
                .filter(|(_, v)| {
                    !matches!(v, Value::Null | Value::Bool(false))
                        && v != &json!("")
                        && v != &json!([])
                        && v != &json!({})
                })
                .collect::<Map<_, _>>(),
        ),
        Value::Array(a) => Value::Array(a.into_iter().map(lean).collect()),
        v => v,
    }
}

/// A work in a list: what an agent needs to tell works apart and choose.
fn brief(s: &ItemSummary) -> Value {
    lean(json!({
        "id": s.id,
        "kind": s.kind,
        "title": s.title,
        "year": s.year,
        "show": s.show_title,
        "season": s.season,
        "episode": s.episode,
        "runtime_min": s.runtime_min,
        "genres": s.genres,
        "watched": s.watched,
        "progress": s.progress.filter(|p| *p > 0.0 && !s.watched).map(|p| (p * 100.0).round() / 100.0),
        "loved": s.loved,
        "offline": s.in_library && !s.available,
        "not_owned": !s.in_library,
    }))
}

fn names(people: &[Person], role: &str) -> Vec<String> {
    people
        .iter()
        .filter(|p| p.role == role)
        .map(|p| p.name.clone())
        .collect()
}

/// One work in full, for deciding and explaining.
fn full(d: &ItemDetail) -> Value {
    let i = &d.item;
    let cast: Vec<Value> = i
        .people
        .iter()
        .filter(|p| p.role == "cast")
        .map(|p| lean(json!({ "name": p.name, "as": p.character })))
        .collect();
    let files: Vec<Value> = d
        .files
        .iter()
        .filter_map(|f| f.tech.as_ref())
        .map(|t| {
            let langs = |l: Vec<Option<String>>| -> Vec<String> {
                let mut out: Vec<String> = l.into_iter().flatten().collect();
                out.dedup();
                out
            };
            lean(json!({
                "height": t.height,
                "hdr": t.hdr,
                "minutes": (t.duration_s / 60.0).round(),
                "audio": langs(t.audio.iter().map(|a| a.lang.clone()).collect()),
                "subtitles": langs(t.subtitles.iter().map(|s| s.lang.clone()).collect()),
            }))
        })
        .collect();
    let review = d.activity.reviews.first().map(|r| {
        let text: String = r.fact.text.chars().take(600).collect();
        json!({ "service": r.service, "text": text, "spoiler": r.fact.spoiler })
    });
    lean(json!({
        "id": i.id,
        "kind": i.kind,
        "title": i.title,
        "year": i.year,
        "runtime_min": i.runtime_min,
        "overview": i.overview,
        "genres": i.genres,
        "keywords": d.keywords,
        "director": names(&i.people, "director"),
        "writer": names(&i.people, "writer"),
        "cinematographer": names(&i.people, "cinematographer"),
        "composer": names(&i.people, "composer"),
        "editor": names(&i.people, "editor"),
        "cast": cast,
        "watched": d.activity.watched,
        "loved": d.activity.loved,
        "position_min": d.play.as_ref().filter(|p| !p.watched && p.position_s > 0.0).map(|p| (p.position_s / 60.0).round()),
        "last_played": d.play.as_ref().map(|p| p.last_played_at),
        "offline": d.in_library && !d.available,
        "not_owned": !d.in_library,
        "on_watchlist": d.activity.on_watchlist,
        "scores": d.reception.iter().map(|s| json!({ "origin": s.origin, "value": s.value, "scale": s.scale })).collect::<Vec<_>>(),
        "awards": d.awards.iter().take(12).map(|a| lean(json!({ "body": a.body, "award": a.name, "year": a.year, "won": a.won }))).collect::<Vec<_>>(),
        "my_ratings": d.activity.ratings.iter().map(|r| json!({ "service": r.service, "value": r.fact.value, "scale": r.fact.scale })).collect::<Vec<_>>(),
        "my_review": review,
        "logged_on": d.activity.watches.iter().filter_map(|w| w.on).collect::<Vec<_>>(),
        "files": files,
        "seasons": d.children.iter().filter(|c| c.kind == ItemKind::Season).count(),
        "next_episode": d.next_episode.as_ref().map(brief),
    }))
}

fn list(items: &[ItemSummary]) -> Value {
    Value::Array(items.iter().map(brief).collect())
}

/// A work on TMDB, with where it stands with the owner.
fn found(w: &FoundWork) -> Value {
    lean(json!({
        "id": w.id,
        "tmdb_id": w.tmdb_id,
        "kind": w.kind,
        "title": w.title,
        "year": w.year,
        "roles": w.roles,
        "in_library": w.in_library,
        "on_watchlist": w.on_watchlist,
        "watched": w.watched,
        "pointed_from": w.pointed_from,
    }))
}

#[tool_router]
impl Exhibit {
    #[tool(
        title = "Look over the library",
        description = "Start here. The moment (the owner's local time, weekday and time zone), what the library holds (counts, the genres, keywords, directors and decades most present), what was watched lately, the owner's taste profile, what stands on Home (the spotlight and the exhibitions) and which services are connected.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn library_overview(&self) -> Result<CallToolResult, McpError> {
        let lib = self.lib();
        reply((|| {
            let status = lib.status()?;
            let facets = lib.facets(None)?;
            let mut decades: Vec<(i32, u32)> = Vec::new();
            for y in &facets.years {
                let d = y.value / 10 * 10;
                match decades.last_mut() {
                    Some((at, n)) if *at == d => *n += y.count,
                    _ => decades.push((d, y.count)),
                }
            }
            let history = lib.history(10)?;
            let moment = exhibit_core::clock::local_now();
            let spotlight = lib.spotlight()?.map(|s| {
                lean(json!({ "id": s.item.id, "title": s.item.title, "headline": s.headline, "note": s.note, "until": s.until }))
            });
            let services: Vec<String> = lib
                .service_states()?
                .into_iter()
                .filter(|s| s.enabled)
                .map(|s| s.service)
                .collect();
            let top = |list: &[exhibit_core::filter::Count<String>], n: usize| -> Vec<Value> {
                list.iter()
                    .take(n)
                    .map(|c| json!([c.value, c.count]))
                    .collect()
            };
            Ok(lean(json!({
                "moment": { "now": moment.now, "weekday": moment.weekday, "time_zone": moment.time_zone, "unix": moment.unix },
                "counts": { "movies": status.counts.movies, "shows": status.counts.shows, "other": status.counts.other, "needs_review": status.counts.needs_review },
                "language": status.language,
                "services": services,
                "genres": top(&facets.genres, 20),
                "keywords": top(&facets.keywords, 40),
                "directors": top(&lib.top_people("director", 15)?, 15),
                "decades": decades.iter().map(|(d, n)| json!([format!("{d}s"), n])).collect::<Vec<_>>(),
                "audio_languages": top(&facets.audio, 8),
                "recently_watched": history.iter().map(|h| brief(&h.item)).collect::<Vec<_>>(),
                "taste_profile": lib.taste_profile()?,
                "spotlight": spotlight,
                "exhibitions": lib.exhibitions()?.iter().map(|e| lean(json!({ "id": e.id, "title": e.title, "works": e.works.len(), "until": e.until }))).collect::<Vec<_>>(),
                "watchlist": { "unwatched": facets.activity.watchlist, "not_owned": facets.activity.not_in_library },
                "note": "Counts in lists are [value, how many works]. Times are unix seconds."
            })))
        })())
    }

    #[tool(
        title = "Search the library",
        description = "Find works by text and filters (genres, TMDB keywords, people in any role, years, runtime, watched state, loved, availability, picture size, audio language, the owner's Letterboxd activity), sorted as asked. Answers brief records; use get_work for one in full.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn search_library(
        &self,
        Parameters(p): Parameters<SearchParams>,
    ) -> Result<CallToolResult, McpError> {
        let mut q: SearchQuery = serde_json::from_value(
            serde_json::to_value(&p).map_err(|e| McpError::invalid_params(e.to_string(), None))?,
        )
        .map_err(|e| McpError::invalid_params(e.to_string(), None))?;
        q.limit = Some(q.limit.unwrap_or(25).min(100));
        reply(self.lib().search(&q).map(|r| list(&r)))
    }

    #[tool(
        title = "Look at a film or show",
        description = "One work in full: description, genres, keywords, director, writer, cinematographer, composer, cast, public scores, awards, the owner's ratings and review, play state, files and languages, and for a show its next episode.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn get_work(&self, Parameters(p): Parameters<WorkId>) -> Result<CallToolResult, McpError> {
        reply(self.lib().item(p.id).map(|d| full(&d)))
    }

    #[tool(
        title = "Find similar works",
        description = "The works in the library most like one, best first, each with what links them: TMDB recommends one after the other, the same person in the same role, shared keywords, shared genres. Scored offline. With beyond_library, instead the works TMDB recommends after it that the owner does not have.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn similar_works(
        &self,
        Parameters(p): Parameters<SimilarParams>,
    ) -> Result<CallToolResult, McpError> {
        if p.beyond_library {
            return reply(
                self.lib()
                    .pointed_to(Some(p.id), p.limit.unwrap_or(12).min(30))
                    .map(|r| Value::Array(r.iter().map(found).collect())),
            );
        }
        reply(
            self.lib()
                .similar(p.id, p.limit.unwrap_or(12).min(50))
                .map(|r| {
                    Value::Array(
                        r.iter()
                            .map(|s| {
                                let mut v = brief(&s.item);
                                v["score"] = json!((s.score * 10.0).round() / 10.0);
                                v["because"] = serde_json::to_value(&s.because).unwrap_or_default();
                                v
                            })
                            .collect(),
                    )
                }),
        )
    }

    #[tool(
        title = "Look beyond the library",
        description = "Look up films, shows and people on TMDB, owned or not: by text (titles, names), by person (their films and shows, most popular first, with what they did on each: \"Director\", \"as Billy\"), or works by TMDB id. Each work says whether the owner has it (in_library, with its id), has it on their watchlist and has watched it, wherever they logged it. Looking holds nothing in Exhibit.",
        annotations(read_only_hint = true, open_world_hint = true)
    )]
    fn find_works(
        &self,
        Parameters(p): Parameters<FindParams>,
    ) -> Result<CallToolResult, McpError> {
        let q = FindQuery {
            text: p.text,
            person: p.person,
            person_id: p.person_id,
            works: p
                .works
                .into_iter()
                .map(|w| WorkRef {
                    kind: w.kind.into(),
                    tmdb_id: w.tmdb_id,
                })
                .collect(),
            kind: p.kind.map(Into::into),
            limit: p.limit,
        };
        reply(self.lib().find(&q).map(|f| {
            lean(json!({
                "person": f.person.map(|p| json!({ "person_id": p.tmdb_id, "name": p.name, "known_for": p.known_for })),
                "people": f.people.iter().map(|p| json!({ "person_id": p.tmdb_id, "name": p.name, "known_for": p.known_for })).collect::<Vec<_>>(),
                "works": f.works.iter().map(found).collect::<Vec<_>>(),
            }))
        }))
    }

    #[tool(
        title = "Change the watchlist",
        description = "Put a film or show on the owner's watchlist (on: true) or take it off (on: false), by id or, for one they do not have, by tmdb_id and kind from find_works. Only when the owner asks. A work they do not have shows on Home's watchlist shelf, unlit, until its file appears in one of their folders.",
        annotations(
            idempotent_hint = true,
            destructive_hint = false,
            open_world_hint = true
        )
    )]
    fn set_wanted(
        &self,
        Parameters(p): Parameters<WantParams>,
    ) -> Result<CallToolResult, McpError> {
        let t = target(p.id, p.tmdb_id, p.kind)?;
        reply(
            self.lib()
                .set_wanted(t, p.on)
                .map(|id| lean(json!({ "id": id, "on_watchlist": p.on }))),
        )
    }

    #[tool(
        title = "Read a Home shelf",
        description = "One of Home's shelves.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn list_shelf(
        &self,
        Parameters(p): Parameters<ShelfParams>,
    ) -> Result<CallToolResult, McpError> {
        let shelf = match p.shelf {
            ShelfArg::ContinueWatching => Shelf::ContinueWatching,
            ShelfArg::RecentlyAdded => Shelf::RecentlyAdded,
            ShelfArg::Unwatched => Shelf::Unwatched,
            ShelfArg::Loved => Shelf::Loved,
            ShelfArg::Watchlist => Shelf::Watchlist,
        };
        reply(
            self.lib()
                .shelf(shelf, p.limit.unwrap_or(20).min(100))
                .map(|r| list(&r)),
        )
    }

    #[tool(
        title = "Read what was played",
        description = "What was played in Exhibit lately, newest first, with when (unix seconds).",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn viewing_history(
        &self,
        Parameters(p): Parameters<LimitParams>,
    ) -> Result<CallToolResult, McpError> {
        reply(self.lib().history(p.limit.unwrap_or(20).min(200)).map(|h| {
            Value::Array(
                h.iter()
                    .map(|e| {
                        let mut v = brief(&e.item);
                        v["played_at"] = json!(e.started_at);
                        v
                    })
                    .collect(),
            )
        }))
    }

    #[tool(
        title = "Read the taste profile",
        description = "The owner's taste profile: plain text kept by agents and readable and editable by the owner.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn get_taste_profile(&self) -> Result<CallToolResult, McpError> {
        reply(self.lib().taste_profile().map(|t| json!({ "text": t })))
    }

    #[tool(
        title = "Update the taste profile",
        description = "Replace the owner's taste profile. Write what their history, loved works and ratings show, in plain words; never invent.",
        annotations(destructive_hint = false, open_world_hint = false)
    )]
    fn set_taste_profile(
        &self,
        Parameters(p): Parameters<TasteParams>,
    ) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .set_taste_profile(p.text.trim())
                .map(|()| json!({ "saved": true })),
        )
    }

    #[tool(
        title = "List the exhibitions",
        description = "The exhibitions hanging on the owner's Home screen, each with its works and notes.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn list_exhibitions(&self) -> Result<CallToolResult, McpError> {
        reply(self.lib().exhibitions().map(|all| {
            Value::Array(
                all.iter()
                    .map(|e| {
                        lean(json!({
                            "id": e.id,
                            "title": e.title,
                            "wall_text": e.wall_text,
                            "curator": e.curator,
                            "until": e.until,
                            "works": e.works.iter().map(|w| { let mut v = brief(&w.item); v["note"] = json!(w.note); v }).collect::<Vec<_>>(),
                        }))
                    })
                    .collect(),
            )
        }))
    }

    #[tool(
        title = "Hang an exhibition",
        description = "Hang an exhibition on the owner's Home screen: a title, a wall text and 3 to 24 films or shows, each with a short note. They may be the owner's or not, in any mix: name one they do not have by tmdb_id and kind from find_works; it hangs unlit and cannot play, and goes from Exhibit when the exhibition comes down unless something else holds it. Give an id to replace that exhibition. Six hang at most; a new one takes down the oldest. Give for_days when it belongs to a moment (tonight, a weekend, a season) so it comes down by itself. The chat shows it as it hangs.",
        annotations(destructive_hint = false, open_world_hint = false),
        meta = wall::tool_meta()
    )]
    fn hang_exhibition(
        &self,
        Parameters(p): Parameters<HangParams>,
    ) -> Result<CallToolResult, McpError> {
        let works = p
            .works
            .into_iter()
            .map(|w| {
                Ok(Hang {
                    work: target(w.id, w.tmdb_id, w.kind)?,
                    note: w.note,
                })
            })
            .collect::<Result<Vec<Hang>, McpError>>()?;
        let e = NewExhibition {
            id: p.id,
            title: p.title,
            wall_text: p.wall_text,
            works,
            curator: p.curator,
            until: until(p.for_days, 86_400.0),
        };
        let lib = self.lib();
        let id = match lib.save_exhibition(&e) {
            Ok(id) => id,
            Err(e) => return reply(Err(e)),
        };
        // The chat's view of it; the agent already knows what it hung.
        let hung = lib.exhibition(id).ok().flatten();
        let works: Vec<Value> = hung
            .iter()
            .flat_map(|h| &h.works)
            .filter_map(|w| wall::work(&lib, w.item.id, &w.note).ok())
            .collect();
        Ok(wall::answer(
            json!({ "id": id, "hung": true }),
            json!({ "heading": e.title, "wall_text": e.wall_text, "curator": e.curator }),
            works,
        ))
    }

    #[tool(
        title = "Show works on the wall",
        description = "Show the owner works from their library as posters on a wall in the chat, each with a one-line note of why. Use it whenever you present picks or recommendations, then add a sentence or two; do not repeat every work in text. The owner can read each work's placard, press Play, or ask for more like it. Exhibit remembers what was shown, for past_picks.",
        annotations(read_only_hint = true, open_world_hint = false),
        meta = wall::tool_meta()
    )]
    fn show_works(
        &self,
        Parameters(p): Parameters<ShowParams>,
    ) -> Result<CallToolResult, McpError> {
        if p.works.is_empty() || p.works.len() > MAX_SHOWN {
            return Err(McpError::invalid_params(
                format!("show 1 to {MAX_SHOWN} works, not {}", p.works.len()),
                None,
            ));
        }
        let lib = self.lib();
        let works = match p
            .works
            .iter()
            .map(|w| wall::work(&lib, w.id, w.note.trim()))
            .collect::<CoreResult<Vec<Value>>>()
        {
            Ok(w) => w,
            Err(e) => return reply(Err(e)),
        };
        let noted: Vec<(Id, &str)> = p.works.iter().map(|w| (w.id, w.note.as_str())).collect();
        if let Err(e) = lib.remember_shown(&noted) {
            eprintln!("exhibit mcp: could not note the picks shown: {e}");
        }
        let shown: Vec<String> = works
            .iter()
            .map(|w| match w["year"].as_i64() {
                Some(y) => format!("{} ({y})", w["title"].as_str().unwrap_or("")),
                None => w["title"].as_str().unwrap_or("").to_string(),
            })
            .collect();
        Ok(wall::answer(
            json!({ "shown": shown }),
            json!({ "heading": p.title }),
            works,
        ))
    }

    #[tool(
        title = "Put a work in the spotlight",
        description = "Put one film or show forward on the owner's Home screen: it stands on the hero with your headline over its placard and your line of why, and Play has focus, so one press starts it. It replaces what stood there. Give for_hours when it belongs to a moment (an evening, a weekend) so Home goes back to what is under way after it. The chat shows it.",
        annotations(destructive_hint = false, open_world_hint = false),
        meta = wall::tool_meta()
    )]
    fn set_spotlight(
        &self,
        Parameters(p): Parameters<SpotlightParams>,
    ) -> Result<CallToolResult, McpError> {
        let s = NewSpotlight {
            id: p.id,
            headline: p.headline,
            note: p.note,
            curator: p.curator,
            until: until(p.for_hours, 3600.0),
        };
        let lib = self.lib();
        if let Err(e) = lib.set_spotlight(&s) {
            return reply(Err(e));
        }
        let works: Vec<Value> = wall::work(&lib, s.id, s.note.trim()).into_iter().collect();
        Ok(wall::answer(
            json!({ "spotlight": true, "until": s.until }),
            json!({ "heading": s.headline.trim(), "curator": s.curator }),
            works,
        ))
    }

    #[tool(
        title = "Clear the spotlight",
        description = "Take the spotlight off Home's hero; Home then opens on what is under way, or on what came in last.",
        annotations(
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    fn clear_spotlight(&self) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .clear_spotlight()
                .map(|was| json!({ "cleared": was })),
        )
    }

    #[tool(
        title = "Look at the people",
        description = "The people in one role across the library (directors, writers, cinematographers, composers, editors or cast), each with how many of their works the owner has, has watched and loved, and the owner's average rating of them (0 to 1). Order by works, unwatched, watched or rating: unwatched finds the gaps, rating the favourites. Then search_library with people for their works.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn list_people(
        &self,
        Parameters(p): Parameters<PeopleParams>,
    ) -> Result<CallToolResult, McpError> {
        let role = serde_json::to_value(&p.role)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_default();
        let order = match p.order {
            None | Some(PeopleOrderArg::Works) => PeopleOrder::Works,
            Some(PeopleOrderArg::Unwatched) => PeopleOrder::Unwatched,
            Some(PeopleOrderArg::Watched) => PeopleOrder::Watched,
            Some(PeopleOrderArg::Rating) => PeopleOrder::Rating,
        };
        reply(
            self.lib()
                .people(
                    &role,
                    order,
                    p.min_works.unwrap_or(2),
                    p.limit.unwrap_or(25).min(100),
                )
                .map(|list| {
                    Value::Array(
                        list.iter()
                            .map(|p| {
                                lean(json!({
                                    "name": p.name,
                                    "works": p.works,
                                    "watched": p.watched,
                                    "loved": p.loved,
                                    "my_rating": p.my_rating.map(|r| (r * 100.0).round() / 100.0),
                                }))
                            })
                            .collect(),
                    )
                }),
        )
    }

    #[tool(
        title = "Find leads in the collection",
        description = "Where a curator might look: owned works waiting longest unplayed, works left half-way, the keywords of what the owner loved or rated highly, keywords with the most unseen works, directors partly seen, directors with several works none of them seen, and pointed_to: the works the library keeps leading to that the owner does not have. Facts, not picks: choose from them.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn curation_leads(&self) -> Result<CallToolResult, McpError> {
        let aged = |list: &[exhibit_core::insights::Aged]| -> Vec<Value> {
            list.iter()
                .map(|a| {
                    let mut v = brief(&a.item);
                    v["since"] = json!(a.since);
                    v
                })
                .collect()
        };
        let people = |list: &[exhibit_core::insights::PersonStat]| -> Vec<Value> {
            list.iter()
                .map(|p| json!([p.name, p.watched, p.works]))
                .collect()
        };
        let counts = |list: &[exhibit_core::filter::Count<String>]| -> Vec<Value> {
            list.iter().map(|c| json!([c.value, c.count])).collect()
        };
        let lib = self.lib();
        // TMDB may be out of reach; the rest stands without it.
        let pointed: Vec<Value> = lib
            .pointed_to(None, 10)
            .map(|r| r.iter().map(found).collect())
            .unwrap_or_default();
        reply(lib.leads().map(|l| {
            lean(json!({
                "pointed_to": pointed,
                "waiting_longest": aged(&l.waiting_longest),
                "left_unfinished": aged(&l.left_unfinished),
                "loved_keywords": counts(&l.loved_keywords),
                "unexplored_keywords": counts(&l.unexplored_keywords),
                "directors_part_seen": people(&l.directors_part_seen),
                "directors_unseen": people(&l.directors_unseen),
                "note": "since: unix seconds it came in (waiting) or was last played (unfinished). Keywords are [keyword, works]. Directors are [name, watched, works]. pointed_from: how many of the library's works TMDB recommends it after."
            }))
        }))
    }

    #[tool(
        title = "Find what works share",
        description = "What at least two of a set of works share: the same person in the same role, TMDB keywords, genres and the decade, the most widely shared first, each with the ids that share it. Use it to test whether a set belongs together and to write a wall text from facts.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn common_threads(
        &self,
        Parameters(p): Parameters<ThreadsParams>,
    ) -> Result<CallToolResult, McpError> {
        if !(2..=40).contains(&p.ids.len()) {
            return Err(McpError::invalid_params(
                format!("give 2 to 40 ids, not {}", p.ids.len()),
                None,
            ));
        }
        reply(self.lib().threads(&p.ids).map(|list| {
            Value::Array(
                list.iter()
                    .map(|t| {
                        lean(json!({ "kind": t.kind, "value": t.value, "role": t.role, "works": t.works }))
                    })
                    .collect(),
            )
        }))
    }

    #[tool(
        title = "Read past picks",
        description = "What agents put forward lately, newest first: works shown in a chat, put in the spotlight or hung in an exhibition, each with when (at), how (via), the note, and played_at when the owner played it afterwards. Do not repeat what they passed over; learn from what they played.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn past_picks(
        &self,
        Parameters(p): Parameters<LimitParams>,
    ) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .picks(p.limit.unwrap_or(30).min(200))
                .map(|list| {
                    Value::Array(
                        list.iter()
                            .map(|p| {
                                let mut v = brief(&p.item);
                                v["at"] = json!(p.at);
                                v["via"] = json!(p.via);
                                if !p.note.is_empty() {
                                    v["note"] = json!(p.note);
                                }
                                if let Some(t) = p.played_at {
                                    v["played_at"] = json!(t);
                                }
                                v
                            })
                            .collect(),
                    )
                }),
        )
    }

    #[tool(
        title = "Take down an exhibition",
        description = "Take an exhibition down from Home.",
        annotations(
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    fn take_down_exhibition(
        &self,
        Parameters(p): Parameters<WorkId>,
    ) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .remove_exhibition(p.id)
                .map(|was| json!({ "taken_down": was })),
        )
    }

    #[tool(
        title = "Mark watched",
        description = "Mark a work watched (on: true) or not watched (on: false). For a show, every episode.",
        annotations(
            idempotent_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    fn set_watched(
        &self,
        Parameters(p): Parameters<MarkParams>,
    ) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .set_watched(p.id, p.on)
                .map(|()| json!({ "watched": p.on })),
        )
    }

    #[tool(
        title = "Mark loved",
        description = "Mark a work loved (on: true) or not (on: false).",
        annotations(
            idempotent_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    fn set_loved(&self, Parameters(p): Parameters<MarkParams>) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .set_loved(p.id, p.on)
                .map(|()| json!({ "loved": p.on })),
        )
    }

    #[tool(
        title = "List files to review",
        description = "Files Exhibit could not identify surely, each with its path and TMDB's best candidates. Resolve one with apply_match, or move it to Other with move_to_other; leave it when unsure.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn needs_review(&self) -> Result<CallToolResult, McpError> {
        reply(self.lib().needs_review().map(|all| {
            Value::Array(
                all.iter()
                    .map(|d| {
                        lean(json!({
                            "id": d.item.id,
                            "guess": d.item.title,
                            "year": d.item.year,
                            "path": d.files.first().map(|f| f.rel_path.clone()),
                            "minutes": d.files.first().and_then(|f| f.tech.as_ref()).map(|t| (t.duration_s / 60.0).round()),
                            "candidates": d.item.candidates.iter().take(5).map(|c| json!({ "tmdb_id": c.tmdb_id, "kind": c.kind, "title": c.title, "year": c.year, "score": (c.score * 100.0).round() / 100.0 })).collect::<Vec<_>>(),
                        }))
                    })
                    .collect(),
            )
        }))
    }

    #[tool(
        title = "What needs the owner",
        description = "What stands in the owner's notices now, most pressing first: no player (mpv) found, a folder whose drive is away, a switched-on service whose last sync failed (with its error code), files in needs review. Each clears only when its cause is fixed; tell the owner what to do, and use needs_review for the files.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn notices(&self) -> Result<CallToolResult, McpError> {
        reply(self.lib().notices().map(|all| {
            Value::Array(
                all.into_iter()
                    .map(|n| {
                        let mut v = serde_json::to_value(n).unwrap_or_default();
                        if let Value::Object(m) = &mut v {
                            m.remove("seen");
                        }
                        v
                    })
                    .collect(),
            )
        }))
    }

    #[tool(
        title = "Match a file",
        description = "Match a work in needs review to a TMDB film or show, for good. Only when the file's name, year and length agree with it.",
        annotations(destructive_hint = false, open_world_hint = false)
    )]
    fn apply_match(
        &self,
        Parameters(p): Parameters<MatchParams>,
    ) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .apply_match(p.id, p.tmdb_id, p.kind.into())
                .map(|()| json!({ "matched": true })),
        )
    }

    #[tool(
        title = "Move to Other",
        description = "Move a work to Other: not a film or show (a concert, a home video, an extra).",
        annotations(destructive_hint = false, open_world_hint = false)
    )]
    fn move_to_other(&self, Parameters(p): Parameters<WorkId>) -> Result<CallToolResult, McpError> {
        reply(
            self.lib()
                .move_to_other(p.id)
                .map(|()| json!({ "moved": true })),
        )
    }

    #[tool(
        title = "Play on the TV",
        description = "Play a work on the owner's screen, resuming by default; for a show, its next episode. When Exhibit's window is open it plays there, as if the owner pressed Play; otherwise mpv starts on its own. It answers at once; Exhibit records how far it got when mpv closes. Ask the owner first.",
        annotations(destructive_hint = false, open_world_hint = false)
    )]
    fn play(&self, Parameters(p): Parameters<PlayParams>) -> Result<CallToolResult, McpError> {
        // A film that cannot play says why now, not from a thread no one hears.
        let detail = match self.lib().item(p.id) {
            Ok(d) => d,
            Err(e) => return reply(Err(e)),
        };
        if !detail.in_library {
            return reply(Ok(
                json!({ "playing": false, "why": "the owner does not have this work" }),
            ));
        }
        if !detail.available {
            return reply(Ok(
                json!({ "playing": false, "why": "its drive is not connected" }),
            ));
        }
        // The open window plays it as if the owner had pressed Play there.
        let dir = self.lib().data_dir().to_path_buf();
        match exhibit_core::handoff::hand_to_window(&dir, p.id, p.resume, PLAY_WAIT) {
            Ok(true) => {
                return reply(Ok(
                    json!({ "playing": true, "title": detail.item.title, "in": "Exhibit's window" }),
                ));
            }
            Ok(false) => {}
            Err(e) => eprintln!("exhibit mcp: could not reach Exhibit's window: {e}"),
        }
        let open = self.open;
        std::thread::spawn(move || {
            if let Err(e) = open().and_then(|lib| lib.play(p.id, p.resume)) {
                eprintln!("exhibit mcp: play {} failed: {e}", p.id);
            }
        });
        reply(Ok(json!({ "playing": true, "title": detail.item.title })))
    }
}

#[prompt_router]
impl Exhibit {
    /// Arrange Home for this moment: the spotlight and exhibitions that fit it.
    #[prompt(
        name = "set_up_home",
        title = "Set up my Home for now",
        description = "Arrange the owner's Home screen for this moment: one work in the spotlight and a shelf or two that fit the hour, the day and the season, each coming down by itself when its moment passes."
    )]
    async fn set_up_home(&self) -> Vec<PromptMessage> {
        vec![PromptMessage::new_text(
            Role::User,
            format!(
                "Set up my Exhibit Home for right now.\n\
                 1. Call library_overview and read the moment: the hour, the weekday, the season and any holiday where I live (judge the hemisphere from the time zone). Note what already stands on Home.\n\
                 2. Read get_taste_profile, past_picks (do not repeat what I passed over lately) and curation_leads.\n\
                 3. Choose one work that fits this moment and can play now, and put it in the spotlight with set_spotlight: a headline of a few words that names the moment, a line of why from facts the tools returned, and for_hours until the moment passes.\n\
                 4. Hang one or two exhibitions that fit it ({MIN_WORKS} to 12 works each) with hang_exhibition and for_days so they come down when they no longer fit; check each set with common_threads. Take down exhibitions you or another agent hung that no longer fit. At most {MAX_EXHIBITIONS} hang.\n\
                 5. Tell me in two or three lines what Home now shows and why."
            ),
        )]
    }

    /// Recommend what to watch now.
    #[prompt(
        name = "recommend",
        title = "What should I watch?",
        description = "Recommend a few works from the owner's library for right now, with reasons."
    )]
    async fn recommend(&self, Parameters(a): Parameters<RecommendArgs>) -> Vec<PromptMessage> {
        let mood = a
            .mood
            .map_or_else(String::new, |m| format!(" I'm in the mood for: {m}."));
        let time = a
            .minutes
            .map_or_else(String::new, |m| format!(" I have about {m} minutes."));
        vec![PromptMessage::new_text(
            Role::User,
            format!(
                "Recommend three things to watch from my Exhibit library.{mood}{time}\n\
                 Read library_overview (the moment: the hour, the day, the season where I live), get_taste_profile and past_picks. \
                 Explore with search_library (available: true, so they can play now), similar_works, list_people and curation_leads. \
                 Show the three with show_works, each with one line of why from facts the tools returned, best first, then say in a sentence why these suit now. Do not play anything."
            ),
        )]
    }

    /// Curate an exhibition from the owner's collection and hang it on Home.
    #[prompt(
        name = "curate_exhibition",
        title = "Curate an exhibition",
        description = "Curate a small exhibition from the owner's own films and shows and hang it on their Home screen."
    )]
    async fn curate_exhibition(&self, Parameters(a): Parameters<CurateArgs>) -> Vec<PromptMessage> {
        let theme = a.theme.map_or_else(
            || {
                "a theme the collection itself suggests (curation_leads is a good place to look)"
                    .to_string()
            },
            |t| format!("the theme \"{t}\""),
        );
        vec![PromptMessage::new_text(
            Role::User,
            format!(
                "Curate an exhibition for my Exhibit library around {theme}.\n\
                 1. Call library_overview and get_taste_profile.\n\
                 2. Explore with search_library (keywords, people, years), similar_works and list_people. Use only works I have; prefer ones I have not watched, with a few I loved as anchors.\n\
                 3. Choose {MIN_WORKS} to 12 works (never more than {MAX_WORKS}) that belong together for a reason you can name; check it with common_threads.\n\
                 4. Write a title (at most {MAX_TITLE} characters, a gallery title, not a sentence), a wall text (two or three sentences, at most {MAX_WALL_TEXT} characters, plain words, no superlatives), and a note for each work (at most {MAX_NOTE} characters: why it hangs here).\n\
                 5. Call hang_exhibition with curator \"Claude\" (and for_days if the theme belongs to a season or a date), then tell me what you hung and why, in a few lines."
            ),
        )]
    }

    /// Pair two works for one sitting.
    #[prompt(
        name = "double_feature",
        title = "Plan a double feature",
        description = "Pair two works from the owner's library that talk to each other, in the order to watch them."
    )]
    async fn double_feature(&self, Parameters(a): Parameters<DoubleArgs>) -> Vec<PromptMessage> {
        let theme = a
            .theme
            .map_or_else(String::new, |t| format!(" Tie them together by: {t}."));
        let time = a.minutes.map_or_else(
            || " Read the moment in library_overview and make it fit tonight.".to_string(),
            |m| format!(" Both together in at most {m} minutes."),
        );
        vec![PromptMessage::new_text(
            Role::User,
            format!(
                "Plan a double feature from my Exhibit library.{theme}{time}\n\
                 Use library_overview, get_taste_profile, search_library (available: true), similar_works and common_threads. \
                 Prefer a pair where one throws light on the other: a source and its echo, one director in two moods, two answers to one question. \
                 Show the pair with show_works, titled for the evening, first film first, each note saying what to watch for; then give the total running time and, from the local time, when it would end."
            ),
        )]
    }

    /// A person's work in the library, in order.
    #[prompt(
        name = "retrospective",
        title = "Hang a retrospective",
        description = "Hang a retrospective of one director, actor or other person from the works the owner has."
    )]
    async fn retrospective(
        &self,
        Parameters(a): Parameters<RetrospectiveArgs>,
    ) -> Vec<PromptMessage> {
        let person = a.person.trim().to_string();
        vec![PromptMessage::new_text(
            Role::User,
            format!(
                "Hang a retrospective of {person} from my Exhibit library.\n\
                 1. search_library with people [\"{person}\"], sorted by year oldest first (descending: false); look at the ones that matter with get_work.\n\
                 2. If fewer than {MIN_WORKS} works, say so and stop.\n\
                 3. Hang them in order of release with hang_exhibition: the title is the name and the years, the wall text says in two or three sentences what runs through the work and where I stand with it (seen, loved, not yet), and each note says what that work adds.\n\
                 4. Put the best one I have not seen in the spotlight with set_spotlight, for_hours 24.\n\
                 5. Tell me in a few lines where to start."
            ),
        )]
    }

    /// The corners of the collection the owner has not explored.
    #[prompt(
        name = "blind_spots",
        title = "Find my blind spots",
        description = "Find the corners of the owner's collection they have not explored, and offer a way in to each."
    )]
    async fn blind_spots(&self) -> Vec<PromptMessage> {
        vec![PromptMessage::new_text(
            Role::User,
            "Find the blind spots in my Exhibit library.\n\
             Read curation_leads, list_people (director, ordered by unwatched), get_taste_profile and past_picks. \
             Name three corners I own but have not explored (a director, a decade, a keyword or kind of story), each with the one work to start with and why it is the way in, from facts the tools returned. \
             Show the three starting works with show_works, then offer to hang one corner as an exhibition."
                .to_string(),
        )]
    }

    /// Write the owner's taste profile from their history.
    #[prompt(
        name = "update_taste_profile",
        title = "Update my taste profile",
        description = "Write the owner's taste profile from what they watched, loved and rated."
    )]
    async fn update_taste_profile(&self) -> Vec<PromptMessage> {
        vec![PromptMessage::new_text(
            Role::User,
            "Update my taste profile in Exhibit. Read get_taste_profile, viewing_history, past_picks, curation_leads, list_people (director and cast, ordered by rating, then by watched), list_shelf loved, and search_library with rated: true sorted by my_rating; \
             look at a few of those works with get_work. Then call set_taste_profile with at most 200 words in plain sentences: \
             what I return to (directors, actors, decades, kinds of story, keywords), what I rate low, what I was offered and passed over, and what I have not tried. Only what the data shows."
                .to_string(),
        )]
    }
}

/// Who this server is, as a client shows it: Exhibit's name and mark.
fn server_info() -> Implementation {
    use base64::Engine as _;
    let icon = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bundle::ICON_PNG)
    );
    let mut info = Implementation::new("exhibit", env!("CARGO_PKG_VERSION"));
    info.title = Some("Exhibit".to_string());
    info.description =
        Some("The owner's films and shows in Exhibit, their home-theatre gallery.".to_string());
    info.icons = Some(vec![
        rmcp::model::Icon::new(icon)
            .with_mime_type("image/png")
            .with_sizes(vec!["256x256".to_string()]),
    ]);
    info
}

#[tool_handler(router = self.tool_router)]
#[prompt_handler(router = self.prompt_router)]
impl ServerHandler for Exhibit {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_prompts()
                .enable_resources()
                .build(),
        )
        .with_server_info(server_info())
        .with_instructions(INSTRUCTIONS)
    }

    async fn list_resources(
        &self,
        _request: Option<rmcp::model::PaginatedRequestParams>,
        _context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<rmcp::model::ListResourcesResult, McpError> {
        Ok(rmcp::model::ListResourcesResult::with_all_items(vec![
            wall::listing(),
        ]))
    }

    /// The wall the chat shows works on (`wall::URI`), the only resource.
    async fn read_resource(
        &self,
        request: rmcp::model::ReadResourceRequestParams,
        _context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<rmcp::model::ReadResourceResponse, McpError> {
        if request.uri != wall::URI {
            return Err(McpError::resource_not_found(
                format!("no resource {}", request.uri),
                None,
            ));
        }
        Ok(rmcp::model::ReadResourceResult::new(vec![wall::resource()]).into())
    }
}
