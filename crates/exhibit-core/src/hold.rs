//! Works the owner does not have. Exhibit knows of any film or show on TMDB, but a work with no
//! file has a row only while something holds it: the owner's own choice (on the watchlist or
//! off it, watched, loved), a service's watchlist, an exhibition hanging, the spotlight, or play
//! history. When the last hold goes, `prune` deletes the row and hands its artwork to the cache,
//! which lets it go in time. Searching and browsing hold nothing (`catalogue`).

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::cache::{self, DETAILS_AGE};
use crate::db;
use crate::error::{Detail, Error, Result};
use crate::identify::{self, Fill, How};
use crate::model::{Id, ItemKind, MatchSource};
use crate::query;
use crate::similar;
use crate::tmdb::{MetadataProvider, MovieMeta, ShowMeta};

/// A film or show by its TMDB id, whether Exhibit has a row for it or not.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct WorkRef {
    pub kind: ItemKind,
    pub tmdb_id: i64,
}

/// A work as a caller names it: by Exhibit's id, or by TMDB's when Exhibit may have no row.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Target {
    Id { id: Id },
    Tmdb(WorkRef),
}

fn not_a_work(what: impl std::fmt::Display) -> Error {
    Error::Invalid(Detail::coded(
        "work.kind",
        format!("{what} is not a film or show"),
    ))
}

/// The cache's key for TMDB's details of a film or show.
pub(crate) fn details_key(kind: ItemKind, tmdb_id: i64) -> String {
    format!("{}:{tmdb_id}", kind.tmdb_tag())
}

/// TMDB's details of a film, through the cache.
pub(crate) fn movie_meta(
    c: &Connection,
    p: &dyn MetadataProvider,
    dir: &Path,
    tmdb_id: i64,
) -> Result<MovieMeta> {
    let key = details_key(ItemKind::Movie, tmdb_id);
    cache::get(c, dir, &key, DETAILS_AGE, || p.movie(tmdb_id))
}

/// TMDB's details of a show, through the cache.
pub(crate) fn show_meta(
    c: &Connection,
    p: &dyn MetadataProvider,
    dir: &Path,
    tmdb_id: i64,
) -> Result<ShowMeta> {
    let key = details_key(ItemKind::Show, tmdb_id);
    cache::get(c, dir, &key, DETAILS_AGE, || p.show(tmdb_id))
}

/// The row of work `r`, made from TMDB's details when Exhibit has none. A new row holds nothing
/// by itself: the caller holds it in the same breath (a watchlist choice, an exhibition).
pub fn row(c: &Connection, p: &dyn MetadataProvider, dir: &Path, r: WorkRef) -> Result<Id> {
    if let Some(id) = identify::find_item(c, r.kind, r.tmdb_id)? {
        return Ok(id);
    }
    let how = How::certain(MatchSource::Lookup);
    let id = match r.kind {
        ItemKind::Movie => {
            let m = movie_meta(c, p, dir, r.tmdb_id)?;
            identify::save_movie(c, p, dir, None, &m, how)?
        }
        ItemKind::Show => {
            let m = show_meta(c, p, dir, r.tmdb_id)?;
            let (poster, backdrop) = identify::artwork(
                p,
                dir,
                "tv",
                m.tmdb_id,
                m.poster.as_deref(),
                m.backdrop.as_deref(),
            );
            let fill = Fill {
                year: m.year,
                overview: &m.overview,
                genres: &m.genres,
                people: &m.people,
                poster,
                backdrop,
                tmdb_id: Some(m.tmdb_id),
                ..Fill::new(ItemKind::Show, &m.title)
            };
            let tx = db::write_tx(c)?;
            let id = identify::insert_item(&tx, &fill, how, db::now())?;
            similar::store(&tx, id, &m.keywords, &m.related)?;
            tx.commit()?;
            id
        }
        other => return Err(not_a_work(format!("an {other:?}").to_lowercase())),
    };
    // Its artwork is the row's now, not the cache's.
    for name in artwork_of(c, id)? {
        cache::adopt(c, &name)?;
    }
    Ok(id)
}

/// The id of `t`: Exhibit's own, or the row of a TMDB work, made when needed.
pub fn resolve(c: &Connection, p: &dyn MetadataProvider, dir: &Path, t: Target) -> Result<Id> {
    match t {
        Target::Id { id } => Ok(id),
        Target::Tmdb(r) => row(c, p, dir, r),
    }
}

/// SQL: a service, switched on or not, has `fact` about the work `item`. Holding goes by every
/// service, so switching one off and on again loses nothing.
fn said(item: &str, fact: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM service_facts sf WHERE sf.kind = {item}.kind \
         AND sf.tmdb_id = {item}.tmdb_id AND sf.fact = '{fact}')"
    )
}

/// Puts work `id` on the owner's watchlist or takes it off, then `settle`s it.
pub fn set_wanted(c: &Connection, dir: &Path, id: Id, on: bool) -> Result<()> {
    let kind: Option<String> = c
        .prepare_cached("SELECT kind FROM items WHERE id = ?1")?
        .query_row([id], |r| r.get(0))
        .optional()?;
    match kind.as_deref() {
        Some("movie" | "show") => {}
        Some(_) => return Err(not_a_work(format!("item {id}"))),
        None => {
            return Err(Error::NotFound(
                Detail::coded("item.not_found", format!("item {id}")).with("id", id),
            ));
        }
    }
    c.prepare_cached("UPDATE items SET want_choice = ?2, want_at = ?3 WHERE id = ?1")?
        .execute(params![id, on, on.then(db::now)])?;
    settle(c, dir, id)
}

/// After the owner takes a mark off work `id`: a "no" (off the watchlist, not watched, not loved)
/// is kept only where a service says yes, so the service cannot put it back. Anywhere else it is
/// the same as no choice, and is forgotten, so a work the owner does not have goes unless
/// something else holds it.
pub fn settle(c: &Connection, dir: &Path, id: Id) -> Result<()> {
    let forget = |column: &str, fact: &str| {
        format!(
            "{column} = CASE WHEN {column} = 0 AND NOT {} THEN NULL ELSE {column} END",
            said("items", fact)
        )
    };
    c.prepare_cached(&format!(
        "UPDATE items SET {}, {}, {} WHERE id = ?1",
        forget("want_choice", "watchlisted"),
        forget("watched_choice", "watch"),
        forget("loved_choice", "like"),
    ))?
    .execute([id])?;
    prune(c, dir)?;
    Ok(())
}

/// Deletes every film and show with no file that nothing holds, hands their artwork to the
/// cache, and returns them. Exhibitions whose time has passed come down first.
pub fn prune(c: &Connection, dir: &Path) -> Result<Vec<Id>> {
    let now = db::now();
    c.prepare_cached("DELETE FROM exhibitions WHERE until <= ?1")?
        .execute([now])?;
    let ids: Vec<Id> = c
        .prepare_cached(&format!(
            "SELECT i.id FROM items i \
             WHERE i.kind IN ('movie', 'show') AND i.parent_id IS NULL AND NOT {in_library} \
             AND i.want_choice IS NULL AND i.watched_choice IS NULL AND i.loved_choice IS NULL \
             AND NOT {listed} \
             AND NOT EXISTS (SELECT 1 FROM exhibition_works w WHERE w.item_id = i.id) \
             AND NOT EXISTS (SELECT 1 FROM spotlight s WHERE s.item_id = i.id) \
             AND NOT EXISTS (SELECT 1 FROM item_tree t JOIN play_log l ON l.item_id = t.id \
                             WHERE t.root_id = i.id)",
            in_library = query::in_library("i.id"),
            listed = said("i", "watchlisted"),
        ))?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut names = Vec::new();
    for &id in &ids {
        names.extend(artwork_of(c, id)?);
        c.prepare_cached("DELETE FROM items WHERE id = ?1")?
            .execute([id])?;
    }
    for name in names {
        cache::keep_file(c, dir, &name)?;
    }
    Ok(ids)
}

/// The image files a work's row shows: its poster (large and small), its backdrop, and its
/// posters in other languages.
fn artwork_of(c: &Connection, id: Id) -> Result<Vec<String>> {
    let mut names: Vec<String> = c
        .prepare_cached(
            "SELECT poster FROM items WHERE id = ?1 UNION SELECT backdrop FROM items WHERE id = ?1 \
             UNION SELECT poster FROM item_texts WHERE item_id = ?1",
        )?
        .query_map([id], |r| r.get::<_, Option<String>>(0))?
        .filter_map(|r| r.transpose())
        .collect::<rusqlite::Result<_>>()?;
    let small: Vec<String> = names
        .iter()
        .filter(|n| n.contains("-poster"))
        .map(|n| identify::small_poster(n))
        .collect();
    names.extend(small);
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Person;
    use crate::nfo::ExternalId;
    use crate::tmdb::{SearchHit, SeasonMeta, SeasonTexts, Texts};
    use std::sync::atomic::{AtomicU32, Ordering};

    #[derive(Default)]
    struct Tmdb {
        details: AtomicU32,
    }

    impl MetadataProvider for Tmdb {
        fn search_movie(&self, _: &str, _: Option<i32>, _: &str) -> Result<Vec<SearchHit>> {
            Ok(Vec::new())
        }
        fn search_show(&self, _: &str, _: Option<i32>, _: &str) -> Result<Vec<SearchHit>> {
            Ok(Vec::new())
        }
        fn find_external(&self, _: &ExternalId) -> Result<Option<SearchHit>> {
            Ok(None)
        }
        fn movie(&self, tmdb_id: i64) -> Result<MovieMeta> {
            self.details.fetch_add(1, Ordering::Relaxed);
            Ok(MovieMeta {
                tmdb_id,
                title: format!("Film {tmdb_id}"),
                year: Some(1969),
                poster: Some("/p.jpg".into()),
                people: vec![Person {
                    name: "Dennis Hopper".into(),
                    role: "director".into(),
                    ..Person::default()
                }],
                ..MovieMeta::default()
            })
        }
        fn show(&self, tmdb_id: i64) -> Result<ShowMeta> {
            Ok(ShowMeta {
                tmdb_id,
                title: format!("Show {tmdb_id}"),
                ..ShowMeta::default()
            })
        }
        fn season(&self, _: i64, _: i32) -> Result<SeasonMeta> {
            Err(Error::NotFound("no season".into()))
        }
        fn image(&self, _: &str, _: &str) -> Result<Vec<u8>> {
            Ok(vec![1, 2, 3])
        }
        fn texts(&self, _: ItemKind, _: i64, _: &str) -> Result<Texts> {
            Ok(Texts::default())
        }
        fn season_texts(&self, _: i64, _: i32, _: &str) -> Result<SeasonTexts> {
            Ok(SeasonTexts::default())
        }
    }

    fn setup() -> (tempfile::TempDir, Connection) {
        let d = tempfile::tempdir().unwrap();
        let c = db::open(d.path()).unwrap();
        (d, c)
    }

    fn film(tmdb_id: i64) -> WorkRef {
        WorkRef {
            kind: ItemKind::Movie,
            tmdb_id,
        }
    }

    fn rows(c: &Connection) -> i64 {
        c.query_row("SELECT count(*) FROM items", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn a_work_on_the_watchlist_is_held_and_goes_when_taken_off() {
        let (d, c) = setup();
        let p = Tmdb::default();
        let id = row(&c, &p, d.path(), film(11)).unwrap();
        assert_eq!(
            row(&c, &p, d.path(), film(11)).unwrap(),
            id,
            "one row a work"
        );
        set_wanted(&c, d.path(), id, true).unwrap();
        assert!(prune(&c, d.path()).unwrap().is_empty());
        assert!(d.path().join("movie-11-poster.jpg").is_file());

        set_wanted(&c, d.path(), id, false).unwrap();
        assert_eq!(rows(&c), 0);
        // Its artwork is the cache's now, to let go in time.
        let s = cache::status(&c).unwrap();
        assert_eq!(s.entries, 3, "its details, and its large and small posters");
        assert!(d.path().join("movie-11-poster.jpg").is_file());
    }

    #[test]
    fn details_are_fetched_once_through_the_cache() {
        let (d, c) = setup();
        let p = Tmdb::default();
        movie_meta(&c, &p, d.path(), 5).unwrap();
        let id = row(&c, &p, d.path(), film(5)).unwrap();
        assert_eq!(p.details.load(Ordering::Relaxed), 1);
        let person: String = c
            .query_row(
                "SELECT name FROM item_people WHERE item_id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(person, "Dennis Hopper");
    }

    #[test]
    fn a_service_watchlist_an_exhibition_or_a_choice_holds_a_work() {
        let (d, c) = setup();
        let p = Tmdb::default();
        let listed = row(&c, &p, d.path(), film(1)).unwrap();
        c.execute(
            "INSERT INTO service_facts(service, kind, tmdb_id, fact) VALUES ('svc', 'movie', 1, 'watchlisted')",
            [],
        )
        .unwrap();
        let hung = row(&c, &p, d.path(), film(2)).unwrap();
        c.execute(
            "INSERT INTO exhibitions(id, title, created_at, updated_at) VALUES (1, 'Hopper', 0, 0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO exhibition_works(exhibition_id, item_id, position) VALUES (1, ?1, 0)",
            [hung],
        )
        .unwrap();
        let seen = row(&c, &p, d.path(), film(3)).unwrap();
        query::set_watched(&c, seen, true).unwrap();
        let loose = row(&c, &p, d.path(), film(4)).unwrap();

        assert_eq!(prune(&c, d.path()).unwrap(), vec![loose]);
        // Taken off by the owner while the service still lists it: the choice stays, and so does
        // the row.
        set_wanted(&c, d.path(), listed, false).unwrap();
        let choice: Option<i64> = c
            .query_row(
                "SELECT want_choice FROM items WHERE id = ?1",
                [listed],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(choice, Some(0));
        // The exhibition comes down; its work goes.
        c.execute("DELETE FROM exhibitions", []).unwrap();
        assert_eq!(prune(&c, d.path()).unwrap(), vec![hung]);
    }

    #[test]
    fn a_no_is_kept_only_where_a_service_says_yes() {
        let (d, c) = setup();
        let p = Tmdb::default();
        let seen = row(&c, &p, d.path(), film(3)).unwrap();
        query::set_watched(&c, seen, true).unwrap();
        query::set_loved(&c, seen, true).unwrap();
        query::set_watched(&c, seen, false).unwrap();
        settle(&c, d.path(), seen).unwrap();
        assert_eq!(rows(&c), 1, "still loved");
        query::set_loved(&c, seen, false).unwrap();
        settle(&c, d.path(), seen).unwrap();
        assert_eq!(rows(&c), 0);

        // A service that logged it keeps "not watched" an answer to it, and so the row, even
        // switched off.
        let logged = row(&c, &p, d.path(), film(4)).unwrap();
        c.execute_batch(
            "INSERT INTO service_facts(service, kind, tmdb_id, fact) VALUES ('svc', 'movie', 4, 'watch');",
        )
        .unwrap();
        query::set_watched(&c, logged, false).unwrap();
        settle(&c, d.path(), logged).unwrap();
        assert_eq!(rows(&c), 1);
    }

    #[test]
    fn a_show_can_be_held_and_only_films_and_shows_can() {
        let (d, c) = setup();
        let p = Tmdb::default();
        let id = row(
            &c,
            &p,
            d.path(),
            WorkRef {
                kind: ItemKind::Show,
                tmdb_id: 9,
            },
        )
        .unwrap();
        set_wanted(&c, d.path(), id, true).unwrap();
        assert_eq!(rows(&c), 1);
        let err = row(
            &c,
            &p,
            d.path(),
            WorkRef {
                kind: ItemKind::Episode,
                tmdb_id: 9,
            },
        );
        assert!(matches!(err, Err(Error::Invalid(_))));
    }
}
