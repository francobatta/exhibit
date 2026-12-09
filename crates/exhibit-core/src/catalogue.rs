//! TMDB beyond the library: films, shows and people found by text, a person's films and shows,
//! works by TMDB id, the works the library keeps pointing to, and one work's details. Each work
//! says what the owner has done with it. Answers and posters go through the cache (`cache`);
//! nothing here makes a row, so looking costs the library nothing (`hold`).

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::activity::from_a_service;
use crate::cache::{self, DETAILS_AGE, SEARCH_AGE};
use crate::error::{Detail, Error, Result};
use crate::hold::{self, WorkRef};
use crate::identify::{self, POSTER_SMALL_SIZE};
use crate::lang;
use crate::model::{Id, ItemKind, Person};
use crate::par;
use crate::query;
use crate::tmdb::{Filmography, Found, MetadataProvider, SearchHit, Texts};

/// How many works an answer holds at most, and by default.
pub const MAX_LIMIT: u32 = 60;
const DEFAULT_LIMIT: u32 = 20;
/// Posters fetched side by side.
const POSTER_THREADS: usize = 6;

/// A film or show on TMDB and where it stands with the owner.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FoundWork {
    pub kind: ItemKind,
    pub tmdb_id: i64,
    pub title: String,
    pub year: Option<i32>,
    /// The poster's file name in the image folder, as an item's: the small file beside it is the
    /// one on disk. `None` when TMDB has none or it could not be fetched.
    pub poster: Option<String>,
    /// Exhibit's row for it, when it has one: the owner has it, or something holds it.
    pub id: Option<Id>,
    pub in_library: bool,
    pub on_watchlist: bool,
    pub watched: bool,
    /// What the person asked about did on it ("Director", "as Billy").
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub roles: Vec<String>,
    /// How many works in the library TMDB recommends it after (`pointed_to`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pointed_from: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FoundPerson {
    pub tmdb_id: i64,
    pub name: String,
    /// What they are known for: "Acting", "Directing".
    pub known_for: String,
}

/// What a find turned up. With a person asked for, `person` is who was taken and `works` their
/// films and shows.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Findings {
    pub works: Vec<FoundWork>,
    pub people: Vec<FoundPerson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub person: Option<FoundPerson>,
}

/// What to look for on TMDB: free text, a person (by TMDB id, or a name whose best match is
/// taken), or works by TMDB id. The first given counts.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FindQuery {
    pub text: Option<String>,
    pub person: Option<String>,
    pub person_id: Option<i64>,
    pub works: Vec<WorkRef>,
    pub kind: Option<ItemKind>,
    pub limit: Option<u32>,
}

/// One work in full as TMDB has it, for a work Exhibit may hold no row for.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct WorkView {
    #[serde(flatten)]
    pub work: FoundWork,
    pub overview: String,
    pub runtime_min: Option<i32>,
    pub genres: Vec<String>,
    pub people: Vec<Person>,
    pub keywords: Vec<String>,
    /// The backdrop's file name in the image folder.
    pub backdrop: Option<String>,
}

pub fn find(
    c: &Connection,
    p: &dyn MetadataProvider,
    dir: &Path,
    q: &FindQuery,
) -> Result<Findings> {
    let lang = lang::language(c)?;
    let limit = q.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT) as usize;
    let mut out = Findings::default();
    let mut hits: Vec<(SearchHit, Vec<String>)> = Vec::new();
    let person_id = match (&q.person_id, q.person.as_deref().map(str::trim)) {
        (Some(id), _) => Some(*id),
        (None, Some(name)) if !name.is_empty() => {
            let found = search(c, p, dir, name, lang)?;
            let id = found.people.first().map(|h| h.tmdb_id).ok_or_else(|| {
                Error::NotFound(Detail::coded(
                    "find.no_person",
                    format!("TMDB knows no one called {name}"),
                ))
            })?;
            Some(id)
        }
        _ => None,
    };
    if let Some(id) = person_id {
        let f: Filmography =
            cache::get(c, dir, &format!("person:{id}:{lang}"), DETAILS_AGE, || {
                p.filmography(id, lang)
            })?;
        out.person = Some(FoundPerson {
            tmdb_id: f.person.tmdb_id,
            name: f.person.name,
            known_for: f.person.known_for,
        });
        hits = f.credits.into_iter().map(|c| (c.work, c.roles)).collect();
    } else if let Some(text) = q.text.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        let found = search(c, p, dir, text, lang)?;
        out.people = found
            .people
            .into_iter()
            .take(5)
            .map(|h| FoundPerson {
                tmdb_id: h.tmdb_id,
                name: h.name,
                known_for: h.known_for,
            })
            .collect();
        hits = found.works.into_iter().map(|w| (w, Vec::new())).collect();
    } else if !q.works.is_empty() {
        for r in q.works.iter().take(limit) {
            match hit_of(c, p, dir, *r) {
                Ok(h) => hits.push((h, Vec::new())),
                Err(Error::NotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
    }
    if let Some(kind) = q.kind {
        hits.retain(|(h, _)| h.kind == kind);
    }
    hits.truncate(limit);
    out.works = found_works(c, p, dir, hits)?;
    Ok(out)
}

/// The works TMDB recommends after the library's that the owner does not have, each with how
/// many of the library's works point to it, the most pointed to first. With `from`, only what
/// TMDB recommends after that work, in its order.
pub fn pointed_to(
    c: &Connection,
    p: &dyn MetadataProvider,
    dir: &Path,
    from: Option<Id>,
    limit: u32,
) -> Result<Vec<FoundWork>> {
    let lib = query::in_library("i.id");
    let mine = query::in_library("o.id");
    let sql = format!(
        "SELECT i.kind, r.tmdb_id, count(*) AS n, min(CASE WHEN i.id = ?1 THEN r.rank END) AS mine \
         FROM item_related r JOIN items i ON i.id = r.item_id AND {lib} \
         WHERE NOT EXISTS (SELECT 1 FROM items o WHERE o.kind = i.kind AND o.tmdb_id = r.tmdb_id \
                           AND {mine}) \
         GROUP BY i.kind, r.tmdb_id \
         HAVING ?1 IS NULL OR mine IS NOT NULL \
         ORDER BY CASE WHEN ?1 IS NULL THEN -n ELSE mine END, n DESC, r.tmdb_id \
         LIMIT ?2"
    );
    let rows: Vec<(ItemKind, i64, u32)> = c
        .prepare_cached(&sql)?
        .query_map(params![from, limit.clamp(1, MAX_LIMIT)], |r| {
            let kind: String = r.get(0)?;
            Ok((
                if kind == "show" {
                    ItemKind::Show
                } else {
                    ItemKind::Movie
                },
                r.get(1)?,
                r.get(2)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let refs: Vec<WorkRef> = rows
        .iter()
        .map(|&(kind, tmdb_id, _)| WorkRef { kind, tmdb_id })
        .collect();
    fetch_missing(c, p, dir, &refs)?;
    let mut hits = Vec::new();
    let mut counts = Vec::new();
    for (r, &(_, _, n)) in refs.iter().zip(&rows) {
        match hit_of(c, p, dir, *r) {
            Ok(h) => {
                hits.push((h, Vec::new()));
                counts.push(n);
            }
            Err(Error::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
    }
    let mut works = found_works(c, p, dir, hits)?;
    for (w, n) in works.iter_mut().zip(counts) {
        w.pointed_from = Some(n);
    }
    Ok(works)
}

/// Work `r` in full, in the owner's language where TMDB has it.
pub fn work(c: &Connection, p: &dyn MetadataProvider, dir: &Path, r: WorkRef) -> Result<WorkView> {
    let lang = lang::language(c)?;
    let (tag, mut view) = match r.kind {
        ItemKind::Movie => {
            let m = hold::movie_meta(c, p, dir, r.tmdb_id)?;
            let hit = hit_from(r, &m.title, m.year, m.poster.clone());
            let art = (m.poster, m.backdrop);
            (
                "movie",
                (
                    hit,
                    art,
                    m.overview,
                    m.runtime_min,
                    m.genres,
                    m.people,
                    m.keywords,
                ),
            )
        }
        ItemKind::Show => {
            let m = hold::show_meta(c, p, dir, r.tmdb_id)?;
            let hit = hit_from(r, &m.title, m.year, m.poster.clone());
            let art = (m.poster, m.backdrop);
            (
                "tv",
                (hit, art, m.overview, None, m.genres, m.people, m.keywords),
            )
        }
        _ => {
            return Err(Error::Invalid(Detail::coded(
                "work.kind",
                "only a film or show has details on TMDB",
            )));
        }
    };
    if lang != lang::BASE {
        let t: Texts = cache::get(
            c,
            dir,
            &format!("texts:{tag}:{}:{lang}", r.tmdb_id),
            DETAILS_AGE,
            || p.texts(r.kind, r.tmdb_id, lang),
        )?;
        if !t.title.is_empty() {
            view.0.title = t.title;
        }
        if !t.overview.is_empty() {
            view.2 = t.overview;
        }
        if !t.genres.is_empty() {
            view.4 = t.genres;
        }
    }
    let (hit, (poster, backdrop), overview, runtime_min, genres, people, keywords) = view;
    let (large, backdrop) = identify::artwork(
        p,
        dir,
        tag,
        r.tmdb_id,
        poster.as_deref(),
        backdrop.as_deref(),
    );
    for name in large
        .iter()
        .flat_map(|l| [l.clone(), identify::small_poster(l)])
        .chain(backdrop.clone())
    {
        cache::keep_file(c, dir, &name)?;
    }
    let mut works = found_works(c, p, dir, vec![(hit, Vec::new())])?;
    let mut work = works.pop().ok_or_else(|| {
        Error::NotFound(format!("TMDB has nothing for {} {}", tag, r.tmdb_id).into())
    })?;
    work.poster = large.or(work.poster);
    Ok(WorkView {
        work,
        overview,
        runtime_min,
        genres,
        people,
        keywords,
        backdrop,
    })
}

fn hit_from(r: WorkRef, title: &str, year: Option<i32>, poster: Option<String>) -> SearchHit {
    SearchHit {
        tmdb_id: r.tmdb_id,
        kind: r.kind,
        title: title.to_string(),
        original_title: title.to_string(),
        year,
        popularity: 0.0,
        poster,
        titles: Vec::new(),
    }
}

/// A search over films, shows and people, through the cache.
fn search(
    c: &Connection,
    p: &dyn MetadataProvider,
    dir: &Path,
    text: &str,
    lang: &str,
) -> Result<Found> {
    let key = format!("search:{lang}:{}", text.to_lowercase());
    cache::get(c, dir, &key, SEARCH_AGE, || p.search_all(text, lang))
}

/// Work `r` as a search hit, from its details (through the cache).
fn hit_of(c: &Connection, p: &dyn MetadataProvider, dir: &Path, r: WorkRef) -> Result<SearchHit> {
    match r.kind {
        ItemKind::Movie => {
            let m = hold::movie_meta(c, p, dir, r.tmdb_id)?;
            Ok(hit_from(r, &m.title, m.year, m.poster))
        }
        ItemKind::Show => {
            let m = hold::show_meta(c, p, dir, r.tmdb_id)?;
            Ok(hit_from(r, &m.title, m.year, m.poster))
        }
        _ => Err(Error::NotFound("not a film or show".into())),
    }
}

/// Fetches, side by side, the details of the works in `refs` the cache does not have fresh.
fn fetch_missing(
    c: &Connection,
    p: &dyn MetadataProvider,
    dir: &Path,
    refs: &[WorkRef],
) -> Result<()> {
    let key = |r: &WorkRef| match r.kind {
        ItemKind::Show => format!("tv:{}", r.tmdb_id),
        _ => format!("movie:{}", r.tmdb_id),
    };
    let mut missing = Vec::new();
    for r in refs {
        if cache::peek::<serde_json::Value>(c, &key(r), DETAILS_AGE)?.is_none() {
            missing.push(*r);
        }
    }
    let got = par::map(&missing, POSTER_THREADS, |r| match r.kind {
        ItemKind::Show => p.show(r.tmdb_id).map(|m| serde_json::to_value(m).ok()),
        _ => p.movie(r.tmdb_id).map(|m| serde_json::to_value(m).ok()),
    });
    for (r, v) in missing.iter().zip(got) {
        match v {
            Ok(Some(v)) => cache::put(c, dir, &key(r), &v)?,
            Ok(None) | Err(Error::NotFound(_)) => {}
            // The rest are fetched one by one, and fail there if they must.
            Err(Error::Provider(_)) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// The hits with their small posters fetched side by side, and where each stands with the owner.
fn found_works(
    c: &Connection,
    p: &dyn MetadataProvider,
    dir: &Path,
    hits: Vec<(SearchHit, Vec<String>)>,
) -> Result<Vec<FoundWork>> {
    let posters = par::map(&hits, POSTER_THREADS, |(h, _)| {
        let path = h.poster.as_deref()?;
        let tag = if h.kind == ItemKind::Show {
            "tv"
        } else {
            "movie"
        };
        let large = identify::poster_name(tag, h.tmdb_id, lang::BASE);
        let small = identify::small_poster(&large);
        identify::download(p, dir, path, POSTER_SMALL_SIZE, &small).ok()?;
        Some((large, small))
    });
    let refs: Vec<WorkRef> = hits
        .iter()
        .map(|(h, _)| WorkRef {
            kind: h.kind,
            tmdb_id: h.tmdb_id,
        })
        .collect();
    let marks = marks(c, &refs)?;
    let mut out = Vec::with_capacity(hits.len());
    for ((h, roles), poster) in hits.into_iter().zip(posters) {
        if let Some((_, small)) = &poster {
            cache::keep_file(c, dir, small)?;
        }
        let m = marks.get(&(h.kind, h.tmdb_id)).cloned().unwrap_or_default();
        out.push(FoundWork {
            kind: h.kind,
            tmdb_id: h.tmdb_id,
            title: h.title,
            year: h.year,
            poster: poster.map(|(large, _)| large),
            id: m.id,
            in_library: m.in_library,
            on_watchlist: m.on_watchlist,
            watched: m.watched,
            roles,
            pointed_from: None,
        });
    }
    Ok(out)
}

#[derive(Clone, Debug, Default)]
struct Marks {
    id: Option<Id>,
    in_library: bool,
    on_watchlist: bool,
    watched: bool,
}

/// Where each of `refs` stands with the owner, whether Exhibit has a row for it or not: a
/// service's log or watchlist counts without one.
fn marks(c: &Connection, refs: &[WorkRef]) -> Result<HashMap<(ItemKind, i64), Marks>> {
    let json = serde_json::to_string(refs).unwrap_or_else(|_| "[]".into());
    let sql = format!(
        "WITH w(kind, tmdb_id) AS (SELECT value ->> 'kind', value ->> 'tmdb_id' FROM json_each(?1)) \
         SELECT w.kind, w.tmdb_id, i.id, {in_library}, \
           coalesce(i.want_choice, {listed}), \
           coalesce(i.watched_choice, coalesce(p.watched, 0) = 1 OR {logged}) \
         FROM w LEFT JOIN items i ON i.kind = w.kind AND i.tmdb_id = w.tmdb_id \
           AND i.parent_id IS NULL \
         LEFT JOIN play_state p ON p.item_id = i.id",
        in_library = query::in_library("i.id"),
        listed = from_a_service("w", "watchlisted"),
        logged = from_a_service("w", "watch"),
    );
    let mut out = HashMap::new();
    let mut s = c.prepare_cached(&sql)?;
    let mut rows = s.query([json])?;
    while let Some(r) = rows.next()? {
        let kind = if r.get::<_, String>(0)? == "show" {
            ItemKind::Show
        } else {
            ItemKind::Movie
        };
        let m = Marks {
            id: r.get(2)?,
            in_library: r.get(3)?,
            on_watchlist: r.get(4)?,
            watched: r.get(5)?,
        };
        // A row for the work wins over none.
        out.entry((kind, r.get::<_, i64>(1)?))
            .and_modify(|e: &mut Marks| {
                if e.id.is_none() {
                    *e = m.clone();
                }
            })
            .or_insert(m);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::nfo::ExternalId;
    use crate::tmdb::{Credit, MovieMeta, PersonHit, SeasonMeta, SeasonTexts, ShowMeta};
    use std::sync::atomic::{AtomicU32, Ordering};

    #[derive(Default)]
    struct Tmdb {
        searches: AtomicU32,
    }

    fn hit(tmdb_id: i64, title: &str) -> SearchHit {
        SearchHit {
            tmdb_id,
            kind: ItemKind::Movie,
            title: title.into(),
            original_title: title.into(),
            year: Some(1969),
            popularity: 1.0,
            poster: Some(format!("/{tmdb_id}.jpg")),
            titles: Vec::new(),
        }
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
            Ok(MovieMeta {
                tmdb_id,
                title: format!("Film {tmdb_id}"),
                ..MovieMeta::default()
            })
        }
        fn show(&self, _: i64) -> Result<ShowMeta> {
            Err(Error::NotFound("no show".into()))
        }
        fn season(&self, _: i64, _: i32) -> Result<SeasonMeta> {
            Err(Error::NotFound("no season".into()))
        }
        fn image(&self, _: &str, _: &str) -> Result<Vec<u8>> {
            Ok(vec![0; 10])
        }
        fn texts(&self, _: ItemKind, _: i64, _: &str) -> Result<Texts> {
            Ok(Texts::default())
        }
        fn season_texts(&self, _: i64, _: i32, _: &str) -> Result<SeasonTexts> {
            Ok(SeasonTexts::default())
        }
        fn search_all(&self, _: &str, _: &str) -> Result<Found> {
            self.searches.fetch_add(1, Ordering::Relaxed);
            Ok(Found {
                works: vec![hit(1, "Easy Rider"), hit(2, "The Last Movie")],
                people: vec![PersonHit {
                    tmdb_id: 2778,
                    name: "Dennis Hopper".into(),
                    known_for: "Acting".into(),
                    popularity: 9.0,
                }],
            })
        }
        fn filmography(&self, person_id: i64, _: &str) -> Result<Filmography> {
            Ok(Filmography {
                person: PersonHit {
                    tmdb_id: person_id,
                    name: "Dennis Hopper".into(),
                    known_for: "Acting".into(),
                    popularity: 9.0,
                },
                credits: vec![
                    Credit {
                        work: hit(1, "Easy Rider"),
                        roles: vec!["Director".into(), "as Billy".into()],
                    },
                    Credit {
                        work: hit(3, "Blue Velvet"),
                        roles: vec!["as Frank Booth".into()],
                    },
                ],
            })
        }
    }

    fn setup() -> (tempfile::TempDir, Connection) {
        let d = tempfile::tempdir().unwrap();
        let c = db::open(d.path()).unwrap();
        (d, c)
    }

    #[test]
    fn a_search_finds_works_and_people_once_and_holds_nothing() {
        let (d, c) = setup();
        let p = Tmdb::default();
        let q = FindQuery {
            text: Some("Hopper".into()),
            ..FindQuery::default()
        };
        let f = find(&c, &p, d.path(), &q).unwrap();
        assert_eq!(f.works.len(), 2);
        assert_eq!(f.people[0].name, "Dennis Hopper");
        assert_eq!(f.works[0].poster.as_deref(), Some("movie-1-poster.jpg"));
        assert!(d.path().join("movie-1-poster-s.jpg").is_file());
        assert!(f.works.iter().all(|w| w.id.is_none() && !w.in_library));
        find(&c, &p, d.path(), &q).unwrap();
        assert_eq!(
            p.searches.load(Ordering::Relaxed),
            1,
            "the second from the cache"
        );
        let rows: i64 = c
            .query_row("SELECT count(*) FROM items", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn a_person_brings_their_works_marked_with_what_the_owner_did() {
        let (d, c) = setup();
        let p = Tmdb::default();
        c.execute(
            "INSERT INTO service_facts(service, kind, tmdb_id, fact) VALUES ('svc', 'movie', 3, 'watch')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO service_state(service, enabled) VALUES ('svc', 1)",
            [],
        )
        .unwrap();
        let held = hold::row(
            &c,
            &p,
            d.path(),
            WorkRef {
                kind: ItemKind::Movie,
                tmdb_id: 1,
            },
        )
        .unwrap();
        hold::set_wanted(&c, d.path(), held, true).unwrap();
        let f = find(
            &c,
            &p,
            d.path(),
            &FindQuery {
                person: Some("Dennis Hopper".into()),
                ..FindQuery::default()
            },
        )
        .unwrap();
        assert_eq!(f.person.unwrap().tmdb_id, 2778);
        let easy = &f.works[0];
        assert_eq!((easy.id, easy.on_watchlist), (Some(held), true));
        assert_eq!(easy.roles, ["Director", "as Billy"]);
        assert!(f.works[1].watched, "a service logged it");
    }

    #[test]
    fn a_work_in_full_without_a_row() {
        let (d, c) = setup();
        let p = Tmdb::default();
        let v = work(
            &c,
            &p,
            d.path(),
            WorkRef {
                kind: ItemKind::Movie,
                tmdb_id: 8,
            },
        )
        .unwrap();
        assert_eq!(v.work.title, "Film 8");
        assert!(v.work.id.is_none());
    }
}
