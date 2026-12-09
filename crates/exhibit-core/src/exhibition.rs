//! Exhibitions: small shows a curator (an outside agent through the MCP server, later the
//! built-in one) hangs on Home. Each has a title, a short wall text and a note on every work.
//! Works the owner has and works they do not may hang side by side, in any proportion: one they do
//! not have is named by its TMDB id, and the exhibition holds its row while it hangs (`hold`).
//! Every work is checked, so a curator cannot hang one that does not exist. One may come down by
//! itself at a time the curator gives (a programme for tonight, a season's shelf), and every work
//! hung joins the picks ledger.

use crate::curator::{self, Via};
use crate::db;
use crate::error::{Detail, Error, Result};
use crate::hold::Target;
use crate::model::Id;
use crate::query::{self, ItemSummary, online_sources};
use crate::volume::Volumes;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// How many works an exhibition holds, at least and at most.
pub const MIN_WORKS: usize = 3;
pub const MAX_WORKS: usize = 24;
pub const MAX_TITLE: usize = 60;
pub const MAX_WALL_TEXT: usize = 600;
pub const MAX_NOTE: usize = 80;
/// How many exhibitions hang at once: hanging another takes down the oldest.
pub const MAX_EXHIBITIONS: usize = 6;

/// One work to hang, by Exhibit's id or TMDB's, and the note beside it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Hang {
    #[serde(flatten)]
    pub work: Target,
    #[serde(default)]
    pub note: String,
}

/// An exhibition as asked for: `id` replaces that exhibition, `None` hangs a new one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NewExhibition {
    #[serde(default)]
    pub id: Option<Id>,
    pub title: String,
    #[serde(default)]
    pub wall_text: String,
    pub works: Vec<Hang>,
    #[serde(default)]
    pub curator: Option<String>,
    /// Unix seconds when it comes down by itself; `None` hangs until taken down.
    #[serde(default)]
    pub until: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Exhibited {
    pub item: ItemSummary,
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Exhibition {
    pub id: Id,
    pub title: String,
    pub wall_text: String,
    pub curator: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub until: Option<i64>,
    /// In the order hung, the owner's and the others (`in_library` tells them apart).
    pub works: Vec<Exhibited>,
}

fn invalid(code: &'static str, message: String) -> Error {
    Error::Invalid(Detail::coded(code, message))
}

/// Hangs `e`, or replaces the exhibition it names, and returns its id. `resolve` gives the row of
/// each work (making one for a TMDB work Exhibit has none for); it is asked only once the rest is
/// in shape. Hanging a new one beyond `MAX_EXHIBITIONS` takes down the oldest.
pub fn save(
    c: &Connection,
    e: &NewExhibition,
    resolve: &mut dyn FnMut(Target) -> Result<Id>,
) -> Result<Id> {
    let title = e.title.trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE {
        return Err(invalid(
            "exhibition.title",
            format!("a title of 1 to {MAX_TITLE} characters is needed"),
        ));
    }
    let wall = e.wall_text.trim();
    if wall.chars().count() > MAX_WALL_TEXT {
        return Err(invalid(
            "exhibition.wall_text",
            format!("the wall text is longer than {MAX_WALL_TEXT} characters"),
        ));
    }
    if !(MIN_WORKS..=MAX_WORKS).contains(&e.works.len()) {
        return Err(invalid(
            "exhibition.works",
            format!("an exhibition holds {MIN_WORKS} to {MAX_WORKS} works"),
        ));
    }
    if let Some((at, _)) = e
        .works
        .iter()
        .enumerate()
        .find(|(_, w)| w.note.trim().chars().count() > MAX_NOTE)
    {
        return Err(invalid(
            "exhibition.note",
            format!(
                "the note on work {} (of the list) is longer than {MAX_NOTE} characters",
                at + 1
            ),
        ));
    }
    let now = db::now();
    curator::check_until(e.until, now)?;
    let ids = e
        .works
        .iter()
        .map(|w| resolve(w.work))
        .collect::<Result<Vec<Id>>>()?;
    let mut seen = HashSet::new();
    if let Some(dup) = ids.iter().find(|id| !seen.insert(**id)) {
        return Err(invalid(
            "exhibition.works",
            format!("work {dup} is hung twice"),
        ));
    }
    // Every work must be a film or a show Exhibit knows.
    let known = known_works(c, &ids)?;
    if let Some(missing) = ids.iter().find(|id| !known.contains(id)) {
        return Err(invalid(
            "exhibition.work",
            format!(
                "work {missing} is not a film or show Exhibit knows; use ids from search_library \
                 or find_works, or name a work the owner does not have by its TMDB id and kind"
            ),
        ));
    }

    let tx = db::write_tx(c)?;
    tx.prepare_cached("DELETE FROM exhibitions WHERE until <= ?1")?
        .execute([now])?;
    let id = match e.id {
        Some(id) => {
            let n = tx
                .prepare_cached("UPDATE exhibitions SET title = ?2, wall_text = ?3, curator = ?4, updated_at = ?5, until = ?6 WHERE id = ?1")?
                .execute(params![id, title, wall, e.curator, now, e.until])?;
            if n == 0 {
                return Err(Error::NotFound(Detail::coded(
                    "exhibition.unknown",
                    format!("no exhibition {id}"),
                )));
            }
            tx.prepare_cached("DELETE FROM exhibition_works WHERE exhibition_id = ?1")?
                .execute([id])?;
            id
        }
        None => {
            tx.prepare_cached("INSERT INTO exhibitions(title, wall_text, curator, created_at, updated_at, until) VALUES (?1, ?2, ?3, ?4, ?4, ?5)")?
                .execute(params![title, wall, e.curator, now, e.until])?;
            let id = tx.last_insert_rowid();
            tx.prepare_cached(
                "DELETE FROM exhibitions WHERE id NOT IN \
                 (SELECT id FROM exhibitions ORDER BY updated_at DESC, id DESC LIMIT ?1)",
            )?
            .execute([MAX_EXHIBITIONS as i64])?;
            id
        }
    };
    let mut put = tx.prepare_cached("INSERT INTO exhibition_works(exhibition_id, item_id, position, note) VALUES (?1, ?2, ?3, ?4)")?;
    for (at, (w, item)) in e.works.iter().zip(&ids).enumerate() {
        put.execute(params![id, item, at as i64, w.note.trim()])?;
    }
    drop(put);
    let hung: Vec<(Id, &str)> = ids
        .iter()
        .zip(&e.works)
        .map(|(id, w)| (*id, w.note.as_str()))
        .collect();
    curator::remember(&tx, &hung, Via::Exhibition, now)?;
    tx.commit()?;
    Ok(id)
}

/// Of `ids`, the films and shows.
fn known_works(c: &Connection, ids: &[Id]) -> Result<HashSet<Id>> {
    let sql = "SELECT i.id FROM items i WHERE i.kind IN ('movie', 'show') \
         AND i.id IN (SELECT value FROM json_each(?1))";
    Ok(c.prepare_cached(sql)?
        .query_map(params![query::json_ids(ids)], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// One exhibition's head row.
type Head = (Id, String, String, Option<String>, i64, i64, Option<i64>);

/// Every exhibition hanging, the most recently hung first; one whose time has passed is down.
pub fn list(c: &Connection, v: &dyn Volumes) -> Result<Vec<Exhibition>> {
    let heads: Vec<Head> = c
        .prepare_cached("SELECT id, title, wall_text, curator, created_at, updated_at, until FROM exhibitions WHERE until IS NULL OR until > ?1 ORDER BY updated_at DESC, id DESC")?
        .query_map([db::now()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let hung: Vec<(Id, Id, String)> = c
        .prepare_cached("SELECT exhibition_id, item_id, note FROM exhibition_works ORDER BY exhibition_id, position")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let online = online_sources(c, v)?;
    let ids: Vec<Id> = hung.iter().map(|h| h.1).collect();
    let items: HashMap<Id, ItemSummary> = query::held_summaries_by_ids(c, &online, &ids)?
        .into_iter()
        .map(|s| (s.id, s))
        .collect();
    Ok(heads
        .into_iter()
        .map(
            |(id, title, wall_text, curator, created_at, updated_at, until)| Exhibition {
                works: hung
                    .iter()
                    .filter(|h| h.0 == id)
                    .filter_map(|(_, item, note)| {
                        Some(Exhibited {
                            item: items.get(item)?.clone(),
                            note: note.clone(),
                        })
                    })
                    .collect(),
                id,
                title,
                wall_text,
                curator,
                created_at,
                updated_at,
                until,
            },
        )
        .collect())
}

/// Takes down exhibition `id`; true when it was hanging.
pub fn remove(c: &Connection, id: Id) -> Result<bool> {
    Ok(c.prepare_cached("DELETE FROM exhibitions WHERE id = ?1")?
        .execute([id])?
        > 0)
}

/// The exhibition `id`, if it hangs.
pub fn get(c: &Connection, v: &dyn Volumes, id: Id) -> Result<Option<Exhibition>> {
    let exists: Option<Id> = c
        .prepare_cached("SELECT id FROM exhibitions WHERE id = ?1")?
        .query_row([id], |r| r.get(0))
        .optional()?;
    if exists.is_none() {
        return Ok(None);
    }
    Ok(list(c, v)?.into_iter().find(|e| e.id == id))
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
        for n in 0..5 {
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

    /// Saves `e`, whose works are all named by id.
    fn hang(c: &Connection, e: &NewExhibition) -> Result<Id> {
        save(c, e, &mut |t| match t {
            Target::Id { id } => Ok(id),
            Target::Tmdb(_) => unreachable!(),
        })
    }

    fn show(ids: &[Id], title: &str) -> NewExhibition {
        NewExhibition {
            id: None,
            title: title.into(),
            wall_text: "On the wall.".into(),
            works: ids
                .iter()
                .map(|id| Hang {
                    work: Target::Id { id: *id },
                    note: format!("note {id}"),
                })
                .collect(),
            curator: Some("test".into()),
            until: None,
        }
    }

    #[test]
    fn hangs_in_order_with_notes_and_replaces_by_id() {
        let e = env();
        let id = hang(&e.c, &show(&[e.films[2], e.films[0], e.films[1]], "Three")).unwrap();
        let hung = list(&e.c, &e.v).unwrap();
        assert_eq!(hung.len(), 1);
        let titles: Vec<&str> = hung[0]
            .works
            .iter()
            .map(|w| w.item.title.as_str())
            .collect();
        assert_eq!(titles, ["F2", "F0", "F1"]);
        assert_eq!(hung[0].works[0].note, format!("note {}", e.films[2]));

        let again = NewExhibition {
            id: Some(id),
            ..show(&e.films[..4], "Four")
        };
        assert_eq!(hang(&e.c, &again).unwrap(), id);
        let hung = list(&e.c, &e.v).unwrap();
        assert_eq!(
            (hung.len(), hung[0].title.as_str(), hung[0].works.len()),
            (1, "Four", 4)
        );
        assert!(remove(&e.c, id).unwrap());
        assert!(list(&e.c, &e.v).unwrap().is_empty());
    }

    #[test]
    fn hangs_works_the_owner_does_not_have_and_refuses_what_is_out_of_shape() {
        let e = env();
        let id = hang(&e.c, &show(&[e.films[0], e.wanted, e.films[1]], "Mixed")).unwrap();
        let hung = get(&e.c, &e.v, id).unwrap().unwrap();
        let owned: Vec<bool> = hung.works.iter().map(|w| w.item.in_library).collect();
        assert_eq!(owned, [true, false, true]);
        assert!(remove(&e.c, id).unwrap());

        let err = |x: NewExhibition| hang(&e.c, &x).unwrap_err().to_string();
        assert!(err(show(&[e.films[0], e.films[1], 999], "Made up")).contains("999"));
        assert!(err(show(&e.films[..2], "Too few")).contains("3 to 24"));
        assert!(err(show(&[e.films[0], e.films[0], e.films[1]], "Twice")).contains("twice"));
        assert!(err(show(&e.films[..3], "")).contains("title"));
        assert!(list(&e.c, &e.v).unwrap().is_empty());
    }

    #[test]
    fn hanging_beyond_the_most_takes_down_the_oldest() {
        let e = env();
        let first = hang(&e.c, &show(&e.films[..3], "First")).unwrap();
        for n in 0..MAX_EXHIBITIONS {
            hang(&e.c, &show(&e.films[..3], &format!("Show {n}"))).unwrap();
        }
        let hung = list(&e.c, &e.v).unwrap();
        assert_eq!(hung.len(), MAX_EXHIBITIONS);
        assert!(hung.iter().all(|x| x.id != first));
    }

    #[test]
    fn an_exhibition_comes_down_at_its_time_and_its_works_join_the_picks() {
        let e = env();
        let err = hang(
            &e.c,
            &NewExhibition {
                until: Some(5),
                ..show(&e.films[..3], "Gone")
            },
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("passed"));
        let id = hang(
            &e.c,
            &NewExhibition {
                until: Some(db::now() + 3600),
                ..show(&e.films[..3], "Tonight")
            },
        )
        .unwrap();
        assert_eq!(list(&e.c, &e.v).unwrap()[0].id, id);
        e.c.execute("UPDATE exhibitions SET until = 1", []).unwrap();
        assert!(list(&e.c, &e.v).unwrap().is_empty());
        let picks = curator::picks(&e.c, &e.v, 10).unwrap();
        assert_eq!(picks.len(), 3);
        assert!(picks.iter().all(|p| p.via == "exhibition"));
    }
}
