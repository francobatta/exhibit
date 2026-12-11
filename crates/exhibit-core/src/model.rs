use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

pub type Id = i64;

/// Position over duration at which an item counts as watched.
pub const WATCHED_FRACTION: f64 = 0.90;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    Movie,
    Show,
    Season,
    Episode,
    Other,
}

impl ItemKind {
    /// TMDB's word for a film or show in its paths, and Exhibit's in artwork and cache names:
    /// "tv" for a show, else "movie".
    pub(crate) fn tmdb_tag(self) -> &'static str {
        if self == ItemKind::Show {
            "tv"
        } else {
            "movie"
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MatchState {
    Unmatched,
    Matched,
    NeedsReview,
    Manual,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MatchSource {
    Nfo,
    Lookup,
    Agent,
    Manual,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Source {
    pub id: Id,
    pub path: PathBuf,
    pub volume_id: String,
    pub online: bool,
    /// What the folder holds, as last scanned.
    #[serde(default)]
    pub holds: Holds,
}

/// Top-level works with a file in one source, each counted once however many of its files are
/// there: identified films, shows and other videos, and works still waiting in needs review.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Holds {
    pub films: u32,
    pub shows: u32,
    pub other: u32,
    pub review: u32,
}

/// Fields added after files were first probed default when read from an older record.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct AudioTrack {
    pub codec: String,
    pub channels: u32,
    pub lang: Option<String>,
    /// The codec's profile, when the decoder names one: "DTS-HD MA", "DTS-HD MA + DTS:X",
    /// "Dolby TrueHD + Dolby Atmos", "Dolby Digital Plus + Dolby Atmos".
    #[serde(default)]
    pub profile: Option<String>,
    /// The track's own name in the file ("Commentary", "Original").
    #[serde(default)]
    pub title: Option<String>,
    /// The file marks it as the track to play.
    #[serde(default)]
    pub default: bool,
    /// The film's own soundtrack, not a dub.
    #[serde(default)]
    pub original: bool,
    /// A commentary, not the film's sound.
    #[serde(default)]
    pub commentary: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct SubTrack {
    pub codec: String,
    pub lang: Option<String>,
    /// Only the lines in another language, or signs.
    #[serde(default)]
    pub forced: bool,
    /// For the deaf and hard of hearing (SDH): sounds and speakers as well as speech.
    #[serde(default)]
    pub hearing_impaired: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TechInfo {
    pub duration_s: f64,
    pub width: u32,
    pub height: u32,
    pub video_codec: String,
    /// "HDR10" | "HLG" | "Dolby Vision"
    pub hdr: Option<String>,
    pub audio: Vec<AudioTrack>,
    pub subtitles: Vec<SubTrack>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MediaFile {
    pub id: Id,
    pub source_id: Id,
    pub rel_path: String,
    pub size: u64,
    pub mtime: i64,
    pub item_id: Option<Id>,
    pub tech: Option<TechInfo>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Person {
    pub name: String,
    /// "director" | "cast"
    pub role: String,
    /// TMDB's person id. Records stored before it was kept have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<i64>,
    /// Who they play.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character: Option<String>,
    /// TMDB's portrait path, for `MetadataProvider::image`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
}

/// One of the cast as the details screen shows them; `portrait` is a cached image file name.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CastMember {
    pub name: String,
    pub character: Option<String>,
    pub portrait: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Candidate {
    pub tmdb_id: i64,
    pub kind: ItemKind,
    pub title: String,
    pub year: Option<i32>,
    pub score: f32,
    /// The cached poster's file name (`movie-603-poster.jpg`, the name the item takes if this
    /// candidate is applied), set once its small sibling is on disk. Rows stored before
    /// candidates had posters have none.
    #[serde(default)]
    pub poster: Option<String>,
    /// Its title in each language Exhibit speaks, when it was found by a search in several
    /// (`"es-MX": "El club de la pelea"`); the window shows the one in the owner's language.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub titles: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Item {
    pub id: Id,
    pub kind: ItemKind,
    pub parent_id: Option<Id>,
    pub title: String,
    pub year: Option<i32>,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub overview: Option<String>,
    pub runtime_min: Option<i32>,
    pub genres: Vec<String>,
    pub people: Vec<Person>,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub tmdb_id: Option<i64>,
    pub match_state: MatchState,
    pub match_source: Option<MatchSource>,
    pub confidence: Option<f32>,
    pub candidates: Vec<Candidate>,
    pub loved: bool,
    pub added_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PlayState {
    pub item_id: Id,
    pub position_s: f64,
    pub duration_s: f64,
    pub watched: bool,
    pub last_played_at: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_stored_without_poster_reads() {
        let old = r#"[{"tmdb_id":593,"kind":"movie","title":"Solaris","year":1972,"score":0.7}]"#;
        let c: Vec<Candidate> = serde_json::from_str(old).unwrap();
        assert_eq!((c[0].tmdb_id, c[0].poster.as_deref()), (593, None));
    }
}
