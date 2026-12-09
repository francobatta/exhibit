//! What a curator (an outside agent through the MCP server, later the built-in one) leaves on
//! Home besides exhibitions: the spotlight, the one work Home puts forward with a headline and a
//! line of why; and the picks ledger, every work an agent has put forward, so a later agent can
//! see what was suggested and whether it was played. Exhibit itself recommends nothing.

use crate::db;
use crate::error::{Detail, Error, Result};
use crate::model::Id;
use crate::query::{self, ItemSummary, online_sources};
use crate::volume::Volumes;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const MAX_HEADLINE: usize = 40;
pub const MAX_SPOTLIGHT_NOTE: usize = 160;
/// How many picks the ledger keeps; older ones go.
const MAX_PICKS: i64 = 1000;

/// The spotlight as asked for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NewSpotlight {
    pub id: Id,
    /// A few words over the placard ("Tonight", "For a slow Sunday").
    pub headline: String,
    /// Why this work, now, in one line.
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub curator: Option<String>,
    /// Unix seconds when it stops standing; `None` until replaced or cleared.
    #[serde(default)]
    pub until: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Spotlight {
    pub item: ItemSummary,
    pub headline: String,
    pub note: String,
    pub curator: Option<String>,
    pub until: Option<i64>,
    pub set_at: i64,
}

/// How a work was put forward.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    /// Shown in a chat (`show_works`).
    Chat,
    Spotlight,
    Exhibition,
}

impl Via {
    fn as_str(self) -> &'static str {
        match self {
            Via::Chat => "chat",
            Via::Spotlight => "spotlight",
            Via::Exhibition => "exhibition",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Pick {
    pub item: ItemSummary,
    pub at: i64,
    pub via: String,
    pub note: String,
    /// When the owner first played it after it was put forward.
    pub played_at: Option<i64>,
}

fn invalid(code: &'static str, message: String) -> Error {
    Error::Invalid(Detail::coded(code, message))
}

/// Checks that `until`, when given, is still to come.
pub(crate) fn check_until(until: Option<i64>, now: i64) -> Result<()> {
    match until {
        Some(t) if t <= now => Err(invalid(
            "curator.until",
            format!("until ({t}) has already passed; give a time to come, in unix seconds"),
        )),
        _ => Ok(()),
    }
}

/// Puts `s` in the spotlight, replacing whatever stood there.
pub fn set_spotlight(c: &Connection, s: &NewSpotlight) -> Result<()> {
    let headline = s.headline.trim();
    if headline.is_empty() || headline.chars().count() > MAX_HEADLINE {
        return Err(invalid(
            "spotlight.headline",
            format!("a headline of 1 to {MAX_HEADLINE} characters is needed"),
        ));
    }
    let note = s.note.trim();
    if note.chars().count() > MAX_SPOTLIGHT_NOTE {
        return Err(invalid(
            "spotlight.note",
            format!("the note is longer than {MAX_SPOTLIGHT_NOTE} characters"),
        ));
    }
    let now = db::now();
    check_until(s.until, now)?;
    let owned: Option<Id> = c
        .prepare_cached(&format!(
            "SELECT i.id FROM items i WHERE i.id = ?1 AND i.kind IN ('movie', 'show') AND {}",
            query::in_library("i.id")
        ))?
        .query_row([s.id], |r| r.get(0))
        .optional()?;
    if owned.is_none() {
        return Err(invalid(
            "spotlight.work",
            format!(
                "work {} is not a film or show in the library; use ids from search_library",
                s.id
            ),
        ));
    }
    let tx = db::write_tx(c)?;
    tx.prepare_cached(
        "INSERT INTO spotlight(id, item_id, headline, note, curator, until, set_at) \
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6) \
         ON CONFLICT(id) DO UPDATE SET item_id = ?1, headline = ?2, note = ?3, curator = ?4, \
         until = ?5, set_at = ?6",
    )?
    .execute(params![s.id, headline, note, s.curator, s.until, now])?;
    remember(&tx, &[(s.id, note)], Via::Spotlight, now)?;
    tx.commit()?;
    Ok(())
}

/// The spotlight's row: the work, headline, note, curator, until and when it was set.
type StoredSpotlight = (Id, String, String, Option<String>, Option<i64>, i64);

/// The work in the spotlight, unless none stands there or its time has passed.
pub fn spotlight(c: &Connection, v: &dyn Volumes) -> Result<Option<Spotlight>> {
    let row: Option<StoredSpotlight> = c
        .prepare_cached(
            "SELECT item_id, headline, note, curator, until, set_at FROM spotlight \
             WHERE id = 1 AND (until IS NULL OR until > ?1)",
        )?
        .query_row([db::now()], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })
        .optional()?;
    let Some((id, headline, note, curator, until, set_at)) = row else {
        return Ok(None);
    };
    let online = online_sources(c, v)?;
    Ok(query::summaries_by_ids(c, &online, &[id])?
        .into_iter()
        .find(|s| s.in_library)
        .map(|item| Spotlight {
            item,
            headline,
            note,
            curator,
            until,
            set_at,
        }))
}

/// Clears the spotlight; true when something stood there.
pub fn clear_spotlight(c: &Connection) -> Result<bool> {
    Ok(c.prepare_cached("DELETE FROM spotlight WHERE id = 1")?
        .execute([])?
        > 0)
}

/// Adds `works` to the ledger as put forward `via`, at `at`, and lets the oldest go.
pub(crate) fn remember(c: &Connection, works: &[(Id, &str)], via: Via, at: i64) -> Result<()> {
    let mut put = c.prepare_cached(
        "INSERT INTO agent_picks(item_id, at, via, note) \
         SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM items WHERE id = ?1)",
    )?;
    for (id, note) in works {
        put.execute(params![id, at, via.as_str(), note.trim()])?;
    }
    c.prepare_cached(
        "DELETE FROM agent_picks WHERE id NOT IN (SELECT id FROM agent_picks ORDER BY at DESC, id DESC LIMIT ?1)",
    )?
    .execute([MAX_PICKS])?;
    Ok(())
}

/// Records works shown in a chat.
pub fn remember_shown(c: &Connection, works: &[(Id, &str)]) -> Result<()> {
    let tx = db::write_tx(c)?;
    remember(&tx, works, Via::Chat, db::now())?;
    tx.commit()?;
    Ok(())
}

/// What agents put forward, newest first, each with when the owner first played it after (an
/// episode counts for its show).
pub fn picks(c: &Connection, v: &dyn Volumes, limit: u32) -> Result<Vec<Pick>> {
    let rows: Vec<(Id, i64, String, String, Option<i64>)> = c
        .prepare_cached(
            "SELECT p.item_id, p.at, p.via, p.note, \
             (SELECT min(l.started_at) FROM play_log l JOIN item_tree t ON t.id = l.item_id \
              WHERE t.root_id = p.item_id AND l.started_at >= p.at) \
             FROM agent_picks p ORDER BY p.at DESC, p.id DESC LIMIT ?1",
        )?
        .query_map([limit.min(500)], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let online = online_sources(c, v)?;
    let ids: Vec<Id> = rows.iter().map(|r| r.0).collect();
    let by_id: HashMap<Id, ItemSummary> = query::held_summaries_by_ids(c, &online, &ids)?
        .into_iter()
        .map(|s| (s.id, s))
        .collect();
    Ok(rows
        .into_iter()
        .filter_map(|(id, at, via, note, played_at)| {
            Some(Pick {
                item: by_id.get(&id)?.clone(),
                at,
                via,
                note,
                played_at,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scan;
    use crate::volume::FakeVolumes;

    struct Env {
        _data: tempfile::TempDir,
        _drive: tempfile::TempDir,
        c: Connection,
        v: FakeVolumes,
        films: Vec<Id>,
        wanted: Id,
    }

    fn env() -> Env {
        let data = tempfile::tempdir().unwrap();
        let drive = tempfile::tempdir().unwrap();
        let c = db::open(data.path()).unwrap();
        let v = FakeVolumes(vec![("VOL1".to_string(), drive.path().to_path_buf())]);
        let src = scan::add_source(&c, &v, drive.path()).unwrap().id;
        let mut films = Vec::new();
        for n in 0..3 {
            c.execute("INSERT INTO items(kind, title, match_state, added_at) VALUES ('movie', ?1, 'matched', 0)", [format!("F{n}")]).unwrap();
            let id = c.last_insert_rowid();
            c.execute(
                "INSERT INTO files(source_id, rel_path, item_id) VALUES (?1, ?2, ?3)",
                params![src, format!("f{n}.mkv"), id],
            )
            .unwrap();
            films.push(id);
        }
        c.execute("INSERT INTO items(kind, title, match_state, added_at, want_choice) VALUES ('movie', 'Not owned', 'matched', 0, 1)", []).unwrap();
        let wanted = c.last_insert_rowid();
        Env {
            _data: data,
            _drive: drive,
            c,
            v,
            films,
            wanted,
        }
    }

    fn lit(id: Id, until: Option<i64>) -> NewSpotlight {
        NewSpotlight {
            id,
            headline: "Tonight".into(),
            note: "Short and sharp.".into(),
            curator: Some("test".into()),
            until,
        }
    }

    #[test]
    fn the_spotlight_stands_until_replaced_cleared_or_its_time_passes() {
        let e = env();
        assert!(spotlight(&e.c, &e.v).unwrap().is_none());
        set_spotlight(&e.c, &lit(e.films[0], None)).unwrap();
        set_spotlight(&e.c, &lit(e.films[1], Some(db::now() + 3600))).unwrap();
        let s = spotlight(&e.c, &e.v).unwrap().unwrap();
        assert_eq!((s.item.id, s.headline.as_str()), (e.films[1], "Tonight"));
        // Its time passes.
        e.c.execute("UPDATE spotlight SET until = 1", []).unwrap();
        assert!(spotlight(&e.c, &e.v).unwrap().is_none());
        assert!(clear_spotlight(&e.c).unwrap());
        assert!(!clear_spotlight(&e.c).unwrap());
    }

    #[test]
    fn the_spotlight_takes_only_owned_works_and_a_time_to_come() {
        let e = env();
        let err = |s: NewSpotlight| set_spotlight(&e.c, &s).unwrap_err().to_string();
        assert!(err(lit(e.wanted, None)).contains(&e.wanted.to_string()));
        assert!(err(lit(999, None)).contains("999"));
        assert!(err(lit(e.films[0], Some(10))).contains("passed"));
        assert!(
            err(NewSpotlight {
                headline: " ".into(),
                ..lit(e.films[0], None)
            })
            .contains("headline")
        );
    }

    #[test]
    fn picks_say_when_they_were_played_after() {
        let e = env();
        remember_shown(&e.c, &[(e.films[0], "a"), (e.films[1], "b")]).unwrap();
        let at: i64 =
            e.c.query_row("SELECT max(at) FROM agent_picks", [], |r| r.get(0))
                .unwrap();
        // Played before it was put forward: does not count. After: does.
        e.c.execute(
            "INSERT INTO play_log(item_id, started_at, position_s) VALUES (?1, ?2, 0), (?3, ?4, 0)",
            params![e.films[0], at - 100, e.films[1], at + 60],
        )
        .unwrap();
        let p = picks(&e.c, &e.v, 10).unwrap();
        let by: HashMap<Id, Option<i64>> = p.iter().map(|p| (p.item.id, p.played_at)).collect();
        assert_eq!(by[&e.films[0]], None);
        assert_eq!(by[&e.films[1]], Some(at + 60));
        assert!(p.iter().all(|p| p.via == "chat"));
    }
}
