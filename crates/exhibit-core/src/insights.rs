//! Facts about the collection and the owner's history for a curator to reason over: the people
//! in a role with how much of their work the owner has seen and how they rated it; leads (what
//! has waited longest, what was left half-way, the keywords of what they love, the corners not
//! yet explored); and the threads a handful of works share. Exhibit draws no conclusion from them
//! and puts nothing forward itself: the agent does.

use crate::activity::my_rating_sql;
use crate::db;
use crate::error::Result;
use crate::filter::Count;
use crate::model::{Id, ItemKind};
use crate::query::{self, ItemSummary, LIB_CTE, TREE_CTE, online_sources};
use crate::volume::Volumes;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

/// How the people in a role are ordered.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeopleOrder {
    /// The most works in the library first.
    #[default]
    Works,
    /// The most works the owner has not seen first.
    Unwatched,
    /// The most works the owner has seen first.
    Watched,
    /// The owner's highest average rating first (people with a rated work only).
    Rating,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PersonStat {
    pub name: String,
    pub role: String,
    /// Films and shows in the library with them in this role.
    pub works: u32,
    pub watched: u32,
    pub loved: u32,
    /// The owner's average rating of their rated works, 0 to 1.
    pub my_rating: Option<f32>,
}

/// A work and a time: when it came into the library, or when it was last played.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Aged {
    pub item: ItemSummary,
    pub since: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Leads {
    /// Owned, never played nor marked watched, the longest in the library first.
    pub waiting_longest: Vec<Aged>,
    /// Started and not finished, not played for two weeks, the longest untouched first.
    pub left_unfinished: Vec<Aged>,
    /// Keywords most shared by the works the owner loved or rated highly.
    pub loved_keywords: Vec<Count<String>>,
    /// Keywords with the most works the owner has not seen.
    pub unexplored_keywords: Vec<Count<String>>,
    /// Directors the owner has seen some of and not all, the most seen first.
    pub directors_part_seen: Vec<PersonStat>,
    /// Directors with two or more works in the library, none of them seen.
    pub directors_unseen: Vec<PersonStat>,
}

/// What some of a set of works share.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Thread {
    /// "person", "keyword", "genre" or "decade".
    pub kind: &'static str,
    pub value: String,
    /// For a person, the role they share.
    pub role: Option<String>,
    /// The works that share it, in the order asked.
    pub works: Vec<Id>,
}

const LEADS: usize = 10;
/// A rating at or above this, of 1, counts as rated highly.
const HIGH: f64 = 0.8;
const UNTOUCHED: i64 = 14 * 86_400;
/// The share of a film that counts as begun.
const STARTED: f32 = 0.03;

/// Every film and show in the library, each with the owner's rating (0 to 1) and when it came in.
struct Library {
    items: HashMap<Id, ItemSummary>,
    rating: HashMap<Id, f64>,
    added: HashMap<Id, i64>,
}

fn library(c: &Connection, v: &dyn Volumes) -> Result<Library> {
    let online = online_sources(c, v)?;
    let sql = format!(
        "WITH RECURSIVE {TREE_CTE}, {LIB_CTE} SELECT i.id, i.added_at, {} FROM items i \
         JOIN lib ON lib.item_id = i.id WHERE i.kind IN ('movie', 'show')",
        my_rating_sql("i")
    );
    let rows: Vec<(Id, i64, Option<f64>)> = c
        .prepare_cached(&sql)?
        .query_map(params![query::json_ids(&online)], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let ids: Vec<Id> = rows.iter().map(|r| r.0).collect();
    Ok(Library {
        items: query::summaries_by_ids(c, &online, &ids)?
            .into_iter()
            .map(|s| (s.id, s))
            .collect(),
        rating: rows.iter().filter_map(|r| r.2.map(|x| (r.0, x))).collect(),
        added: rows.iter().map(|r| (r.0, r.1)).collect(),
    })
}

fn stats(lib: &Library, people: &[(Id, String)], role: &str) -> Vec<PersonStat> {
    let mut by: BTreeMap<&str, (HashSet<Id>, Vec<f64>)> = BTreeMap::new();
    for (id, name) in people {
        if lib.items.contains_key(id) {
            let e = by.entry(name.as_str()).or_default();
            if e.0.insert(*id)
                && let Some(r) = lib.rating.get(id)
            {
                e.1.push(*r);
            }
        }
    }
    by.into_iter()
        .map(|(name, (ids, ratings))| PersonStat {
            name: name.to_string(),
            role: role.to_string(),
            works: ids.len() as u32,
            watched: ids.iter().filter(|i| lib.items[*i].watched).count() as u32,
            loved: ids.iter().filter(|i| lib.items[*i].loved).count() as u32,
            my_rating: (!ratings.is_empty())
                .then(|| (ratings.iter().sum::<f64>() / ratings.len() as f64) as f32),
        })
        .collect()
}

fn credits(c: &Connection, role: &str) -> Result<Vec<(Id, String)>> {
    Ok(
        c.prepare_cached("SELECT item_id, name FROM item_people WHERE role = ?1")?
            .query_map([role], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?,
    )
}

fn order(list: &mut [PersonStat], by: PeopleOrder) {
    let key = |p: &PersonStat| -> (i64, i64) {
        match by {
            PeopleOrder::Works => (p.works as i64, p.watched as i64),
            PeopleOrder::Unwatched => ((p.works - p.watched) as i64, p.works as i64),
            PeopleOrder::Watched => (p.watched as i64, p.works as i64),
            PeopleOrder::Rating => (
                p.my_rating.map_or(-1, |r| (r * 1000.0) as i64),
                p.works as i64,
            ),
        }
    };
    list.sort_by(|a, b| key(b).cmp(&key(a)).then_with(|| a.name.cmp(&b.name)));
}

/// The people in `role` ("director", "writer", "cinematographer", "composer", "editor", "cast")
/// with at least `min_works` works in the library, ordered `by`.
pub fn people(
    c: &Connection,
    v: &dyn Volumes,
    role: &str,
    by: PeopleOrder,
    min_works: u32,
    limit: u32,
) -> Result<Vec<PersonStat>> {
    let lib = library(c, v)?;
    let mut list: Vec<PersonStat> = stats(&lib, &credits(c, role)?, role)
        .into_iter()
        .filter(|p| p.works >= min_works.max(1))
        .filter(|p| by != PeopleOrder::Rating || p.my_rating.is_some())
        .collect();
    order(&mut list, by);
    list.truncate(limit.min(query::MAX_LIMIT) as usize);
    Ok(list)
}

fn top(counts: HashMap<String, u32>, min: u32, n: usize) -> Vec<Count<String>> {
    let mut list: Vec<Count<String>> = counts
        .into_iter()
        .filter(|(_, n)| *n >= min)
        .map(|(value, count)| Count { value, count })
        .collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    list.truncate(n);
    list
}

/// Leads for a curator; see `Leads`.
pub fn leads(c: &Connection, v: &dyn Volumes) -> Result<Leads> {
    let lib = library(c, v)?;
    let now = db::now();
    let played: HashMap<Id, i64> = c
        .prepare_cached(
            "SELECT t.root_id, max(l.started_at) FROM play_log l \
             JOIN item_tree t ON t.id = l.item_id GROUP BY t.root_id",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;

    let mut waiting: Vec<Aged> = lib
        .items
        .values()
        .filter(|s| !s.watched && s.progress.unwrap_or(0.0) == 0.0 && !played.contains_key(&s.id))
        .map(|s| Aged {
            item: s.clone(),
            since: lib.added[&s.id],
        })
        .collect();
    waiting.sort_by_key(|a| (a.since, a.item.id));
    waiting.truncate(LEADS);

    let mut unfinished: Vec<Aged> = lib
        .items
        .values()
        // A film opened and closed at once was not left half-way; a show under way was.
        .filter(|s| {
            !s.watched && (s.kind == ItemKind::Show || s.progress.unwrap_or(0.0) >= STARTED)
        })
        .filter_map(|s| {
            let last = *played.get(&s.id)?;
            (now - last >= UNTOUCHED).then(|| Aged {
                item: s.clone(),
                since: last,
            })
        })
        .collect();
    unfinished.sort_by_key(|a| (a.since, a.item.id));
    unfinished.truncate(LEADS);

    let keywords: Vec<(Id, String)> = c
        .prepare_cached("SELECT item_id, keyword FROM item_keywords")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut loved: HashMap<String, u32> = HashMap::new();
    let mut unexplored: HashMap<String, u32> = HashMap::new();
    for (id, k) in &keywords {
        let Some(s) = lib.items.get(id) else { continue };
        if s.loved || lib.rating.get(id).is_some_and(|r| *r >= HIGH) {
            *loved.entry(k.clone()).or_default() += 1;
        }
        if !s.watched {
            *unexplored.entry(k.clone()).or_default() += 1;
        }
    }

    let directors = stats(&lib, &credits(c, "director")?, "director");
    let mut part: Vec<PersonStat> = directors
        .iter()
        .filter(|p| p.watched > 0 && p.watched < p.works)
        .cloned()
        .collect();
    order(&mut part, PeopleOrder::Watched);
    part.truncate(LEADS);
    let mut unseen: Vec<PersonStat> = directors
        .into_iter()
        .filter(|p| p.watched == 0 && p.works >= 2)
        .collect();
    order(&mut unseen, PeopleOrder::Works);
    unseen.truncate(LEADS);

    Ok(Leads {
        waiting_longest: waiting,
        left_unfinished: unfinished,
        loved_keywords: top(loved, 2, 15),
        unexplored_keywords: top(unexplored, 3, 15),
        directors_part_seen: part,
        directors_unseen: unseen,
    })
}

/// What at least two of `ids` share: the same person in the same role, keywords, genres and the
/// decade, the most widely shared first (people before keywords before genres on a tie).
pub fn threads(c: &Connection, ids: &[Id]) -> Result<Vec<Thread>> {
    let json = query::json_ids(ids);
    let mut found: BTreeMap<(&'static str, String, Option<String>), Vec<Id>> = BTreeMap::new();
    let mut add = |kind: &'static str, value: String, role: Option<String>, id: Id| {
        let works = found.entry((kind, value, role)).or_default();
        if !works.contains(&id) {
            works.push(id);
        }
    };
    let mut s = c.prepare_cached(
        "SELECT item_id, name, role FROM item_people WHERE item_id IN (SELECT value FROM json_each(?1))",
    )?;
    for r in s.query_map([&json], |r| {
        Ok((
            r.get::<_, Id>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })? {
        let (id, name, role) = r?;
        add("person", name, Some(role), id);
    }
    let mut s = c.prepare_cached(
        "SELECT item_id, keyword FROM item_keywords WHERE item_id IN (SELECT value FROM json_each(?1))",
    )?;
    for r in s.query_map([&json], |r| {
        Ok((r.get::<_, Id>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, k) = r?;
        add("keyword", k, None, id);
    }
    let mut s = c.prepare_cached(
        "SELECT i.id, g.value FROM items i, json_each(i.genres) g \
         WHERE i.id IN (SELECT value FROM json_each(?1))",
    )?;
    for r in s.query_map([&json], |r| {
        Ok((r.get::<_, Id>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, g) = r?;
        add("genre", g, None, id);
    }
    let mut s = c.prepare_cached(
        "SELECT id, year FROM items WHERE year IS NOT NULL AND id IN (SELECT value FROM json_each(?1))",
    )?;
    for r in s.query_map([&json], |r| Ok((r.get::<_, Id>(0)?, r.get::<_, i32>(1)?)))? {
        let (id, y) = r?;
        add("decade", format!("{}s", y / 10 * 10), None, id);
    }
    let rank = |k: &str| match k {
        "person" => 0,
        "keyword" => 1,
        "decade" => 2,
        _ => 3,
    };
    let at: HashMap<Id, usize> = ids.iter().enumerate().map(|(n, id)| (*id, n)).collect();
    let mut list: Vec<Thread> = found
        .into_iter()
        .filter(|(_, w)| w.len() >= 2)
        .map(|((kind, value, role), mut works)| {
            works.sort_by_key(|id| at.get(id).copied().unwrap_or(usize::MAX));
            Thread {
                kind,
                value,
                role,
                works,
            }
        })
        .collect();
    list.sort_by(|a, b| {
        b.works
            .len()
            .cmp(&a.works.len())
            .then(rank(a.kind).cmp(&rank(b.kind)))
            .then_with(|| a.value.cmp(&b.value))
    });
    list.truncate(40);
    Ok(list)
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
        src: Id,
    }

    impl Env {
        fn film(&self, title: &str, year: i32, director: &str, keywords: &[&str]) -> Id {
            self.c.execute(
                "INSERT INTO items(kind, title, year, genres, match_state, added_at) VALUES ('movie', ?1, ?2, '[\"Drama\"]', 'matched', ?2)",
                params![title, year],
            )
            .unwrap();
            let id = self.c.last_insert_rowid();
            self.c
                .execute(
                    "INSERT INTO files(source_id, rel_path, item_id) VALUES (?1, ?2, ?3)",
                    params![self.src, format!("{title}.mkv"), id],
                )
                .unwrap();
            self.c
                .execute(
                    "INSERT INTO item_people(item_id, name, role) VALUES (?1, ?2, 'director')",
                    params![id, director],
                )
                .unwrap();
            for k in keywords {
                self.c
                    .execute(
                        "INSERT INTO item_keywords(item_id, keyword) VALUES (?1, ?2)",
                        params![id, k],
                    )
                    .unwrap();
            }
            id
        }
    }

    fn env() -> Env {
        let data = tempfile::tempdir().unwrap();
        let drive = tempfile::tempdir().unwrap();
        let c = db::open(data.path()).unwrap();
        let v = FakeVolumes(vec![("VOL1".to_string(), drive.path().to_path_buf())]);
        let src = scan::add_source(&c, &v, drive.path()).unwrap().id;
        Env {
            _data: data,
            _drive: drive,
            c,
            v,
            src,
        }
    }

    #[test]
    fn people_count_what_the_owner_has_seen_and_loved() {
        let e = env();
        let a = e.film("A", 1976, "De Palma", &[]);
        e.film("B", 1981, "De Palma", &[]);
        let c = e.film("C", 1995, "Mann", &[]);
        crate::query::set_watched(&e.c, a, true).unwrap();
        crate::query::set_loved(&e.c, c, true).unwrap();
        let p = people(&e.c, &e.v, "director", PeopleOrder::Works, 1, 10).unwrap();
        assert_eq!(
            p.iter()
                .map(|p| (p.name.as_str(), p.works, p.watched, p.loved))
                .collect::<Vec<_>>(),
            [("De Palma", 2, 1, 0), ("Mann", 1, 0, 1)]
        );
        let p = people(&e.c, &e.v, "director", PeopleOrder::Unwatched, 2, 10).unwrap();
        assert_eq!(p.len(), 1);
    }

    #[test]
    fn leads_find_what_waits_and_the_directors_part_seen() {
        let e = env();
        let a = e.film("A", 1976, "De Palma", &["paranoia"]);
        e.film("B", 1981, "De Palma", &["paranoia"]);
        e.film("C", 1995, "Mann", &["heist"]);
        e.film("D", 1999, "Mann", &["heist", "paranoia"]);
        crate::query::set_watched(&e.c, a, true).unwrap();
        let l = leads(&e.c, &e.v).unwrap();
        // The oldest arrivals wait longest; the watched one does not wait.
        assert_eq!(l.waiting_longest[0].item.title, "B");
        assert!(l.waiting_longest.iter().all(|w| w.item.id != a));
        assert_eq!(l.directors_part_seen[0].name, "De Palma");
        assert_eq!(l.directors_unseen[0].name, "Mann");
    }

    #[test]
    fn threads_name_what_works_share_most_first() {
        let e = env();
        let a = e.film("A", 1976, "De Palma", &["paranoia", "voyeur"]);
        let b = e.film("B", 1981, "De Palma", &["paranoia"]);
        let c = e.film("C", 1974, "Coppola", &["paranoia", "surveillance"]);
        let t = threads(&e.c, &[a, b, c]).unwrap();
        let first: Vec<(&str, &str, usize)> = t
            .iter()
            .take(4)
            .map(|t| (t.kind, t.value.as_str(), t.works.len()))
            .collect();
        assert_eq!(
            first,
            [
                ("keyword", "paranoia", 3),
                ("genre", "Drama", 3),
                ("person", "De Palma", 2),
                ("decade", "1970s", 2)
            ]
        );
        assert!(t.iter().all(|t| t.value != "voyeur"));
    }
}
