//! What TMDB answered about works Exhibit does not hold, kept so that searching, browsing and
//! looking again cost no second request. Works the owner has or holds (`hold`) live in the
//! database as rows, with their artwork in the image folder, and are never in here.
//!
//! Two kinds of entry share one budget, the owner's limit in megabytes: answers (searches, a
//! work's details, a person's credits), stored as JSON; and images, stored as files in the image
//! folder under the names a held work's own artwork takes, so holding a work reuses them. When
//! the entries pass the limit the least recently used go first, down to nine tenths of it. An
//! image a row has come to use stays on disk; only its entry goes. An answer older than its
//! kind's age is fetched again, and kept on if TMDB cannot be reached.

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::{Detail, Error, Result};

const LIMIT_KEY: &str = "cache_mb";
pub const DEFAULT_LIMIT_MB: u32 = 200;
pub const MIN_LIMIT_MB: u32 = 20;
pub const MAX_LIMIT_MB: u32 = 4096;
const MB: i64 = 1024 * 1024;

const DAY: i64 = 24 * 60 * 60;
/// How old an answer may be before it is fetched again.
pub(crate) const SEARCH_AGE: i64 = 7 * DAY;
pub(crate) const DETAILS_AGE: i64 = 30 * DAY;
/// A use refreshes an entry's place in line at most this often, to spare a write per read.
const TOUCH_EVERY: i64 = 10 * 60;

/// How much the cache holds and may hold.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CacheStatus {
    pub bytes: i64,
    pub entries: u32,
    pub limit_mb: u32,
}

/// The owner's limit, in megabytes.
pub fn limit_mb(c: &Connection) -> Result<u32> {
    Ok(db::get_setting(c, LIMIT_KEY)?
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_LIMIT_MB))
}

/// Sets the limit and lets go of what no longer fits.
pub fn set_limit_mb(c: &Connection, dir: &Path, mb: u32) -> Result<()> {
    if !(MIN_LIMIT_MB..=MAX_LIMIT_MB).contains(&mb) {
        return Err(Error::Invalid(
            Detail::coded(
                "cache.limit",
                format!("the cache's limit is {MIN_LIMIT_MB} to {MAX_LIMIT_MB} MB"),
            )
            .with("min", MIN_LIMIT_MB)
            .with("max", MAX_LIMIT_MB),
        ));
    }
    let value = (mb != DEFAULT_LIMIT_MB).then(|| mb.to_string());
    db::set_setting(c, LIMIT_KEY, value.as_deref())?;
    evict(c, dir)
}

pub fn status(c: &Connection) -> Result<CacheStatus> {
    let (bytes, entries) = c
        .prepare_cached("SELECT total(bytes), count(*) FROM tmdb_cache")?
        .query_row([], |r| Ok((r.get::<_, f64>(0)? as i64, r.get(1)?)))?;
    Ok(CacheStatus {
        bytes,
        entries,
        limit_mb: limit_mb(c)?,
    })
}

/// Empties the cache. Images a row uses stay.
pub fn clear(c: &Connection, dir: &Path) -> Result<()> {
    let keys: Vec<String> = c
        .prepare_cached("SELECT key FROM tmdb_cache")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    drop_entries(c, dir, &keys)
}

/// The answer kept under `key` while it is younger than `max_age`, else `fetch`'s, which is
/// kept. When `fetch` cannot reach TMDB an older answer is given instead, if there is one.
pub(crate) fn get<T: Serialize + DeserializeOwned>(
    c: &Connection,
    dir: &Path,
    key: &str,
    max_age: i64,
    fetch: impl FnOnce() -> Result<T>,
) -> Result<T> {
    if let Some(v) = peek(c, key, max_age)? {
        return Ok(v);
    }
    match fetch() {
        Ok(v) => {
            put(c, dir, key, &v)?;
            Ok(v)
        }
        Err(Error::Provider(e)) => peek(c, key, i64::MAX)?.ok_or(Error::Provider(e)),
        Err(e) => Err(e),
    }
}

/// The answer kept under `key` if it is younger than `max_age`; using it moves it up the line.
pub(crate) fn peek<T: DeserializeOwned>(
    c: &Connection,
    key: &str,
    max_age: i64,
) -> Result<Option<T>> {
    let now = db::now();
    let kept: Option<(String, i64, i64)> = c
        .prepare_cached("SELECT body, stored_at, used_at FROM tmdb_cache WHERE key = ?1")?
        .query_row([key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((body, stored_at, used_at)) = kept else {
        return Ok(None);
    };
    if now.saturating_sub(stored_at) >= max_age {
        return Ok(None);
    }
    let Ok(v) = serde_json::from_str(&body) else {
        return Ok(None);
    };
    if now - used_at >= TOUCH_EVERY {
        c.prepare_cached("UPDATE tmdb_cache SET used_at = ?2 WHERE key = ?1")?
            .execute(params![key, now])?;
    }
    Ok(Some(v))
}

/// Keeps `v` under `key`, replacing what was there.
pub(crate) fn put<T: Serialize>(c: &Connection, dir: &Path, key: &str, v: &T) -> Result<()> {
    let body = serde_json::to_string(v)
        .map_err(|e| Error::Invalid(Detail::coded("cache.unwritable", e.to_string())))?;
    c.prepare_cached(
        "INSERT INTO tmdb_cache(key, body, bytes, stored_at, used_at) \
         VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT(key) DO UPDATE SET \
         body = excluded.body, bytes = excluded.bytes, \
         stored_at = excluded.stored_at, used_at = excluded.used_at",
    )?
    .execute(params![
        key,
        body,
        (key.len() + body.len()) as i64,
        db::now()
    ])?;
    evict(c, dir)
}

/// Counts image `name`, in `dir`, against the cache: fetched for a work Exhibit does not hold,
/// or left behind by one it no longer holds. A missing file, or one a row shows, is not counted.
pub(crate) fn keep_file(c: &Connection, dir: &Path, name: &str) -> Result<()> {
    let Ok(meta) = std::fs::metadata(dir.join(name)) else {
        return Ok(());
    };
    if in_use(c, name)? {
        return Ok(());
    }
    c.prepare_cached(
        "INSERT INTO tmdb_cache(key, body, bytes, stored_at, used_at) \
         VALUES (?1, NULL, ?2, ?3, ?3) ON CONFLICT(key) DO UPDATE SET \
         bytes = excluded.bytes, used_at = excluded.used_at",
    )?
    .execute(params![file_key(name), meta.len() as i64, db::now()])?;
    evict(c, dir)
}

/// Stops counting image `name` against the cache: a row Exhibit holds shows it now.
pub(crate) fn adopt(c: &Connection, name: &str) -> Result<()> {
    c.prepare_cached("DELETE FROM tmdb_cache WHERE key = ?1")?
        .execute([file_key(name)])?;
    Ok(())
}

fn file_key(name: &str) -> String {
    format!("file:{name}")
}

/// Lets the least recently used entries go until the cache is within nine tenths of its limit,
/// once it is over the limit.
fn evict(c: &Connection, dir: &Path) -> Result<()> {
    let limit = limit_mb(c)? as i64 * MB;
    let total: f64 = c
        .prepare_cached("SELECT total(bytes) FROM tmdb_cache")?
        .query_row([], |r| r.get(0))?;
    let mut total = total as i64;
    if total <= limit {
        return Ok(());
    }
    let target = limit / 10 * 9;
    let mut keys = Vec::new();
    {
        let mut q = c.prepare_cached("SELECT key, bytes FROM tmdb_cache ORDER BY used_at, key")?;
        let mut rows = q.query([])?;
        while total > target {
            let Some(r) = rows.next()? else { break };
            keys.push(r.get::<_, String>(0)?);
            total -= r.get::<_, i64>(1)?;
        }
    }
    drop_entries(c, dir, &keys)
}

/// Removes `keys`, and the files of image entries that no row uses.
fn drop_entries(c: &Connection, dir: &Path, keys: &[String]) -> Result<()> {
    let mut del = c.prepare_cached("DELETE FROM tmdb_cache WHERE key = ?1")?;
    for key in keys {
        del.execute([key])?;
        if let Some(name) = key.strip_prefix("file:")
            && !in_use(c, name)?
        {
            // A file already gone is no matter.
            let _ = std::fs::remove_file(dir.join(name));
        }
    }
    Ok(())
}

/// Whether a row shows image `name`: as its poster or backdrop, the small poster beside a
/// large one, or a translation's poster.
fn in_use(c: &Connection, name: &str) -> Result<bool> {
    let large = name
        .rsplit_once('.')
        .and_then(|(stem, ext)| Some(format!("{}.{ext}", stem.strip_suffix("-s")?)))
        .unwrap_or_else(|| name.to_string());
    Ok(c.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM items WHERE poster IN (?1, ?2) OR backdrop IN (?1, ?2)) \
             OR EXISTS (SELECT 1 FROM item_texts WHERE poster IN (?1, ?2))",
    )?
    .query_row([name, large.as_str()], |r| r.get(0))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn setup() -> (tempfile::TempDir, Connection) {
        let d = tempfile::tempdir().unwrap();
        let c = db::open(d.path()).unwrap();
        (d, c)
    }

    #[test]
    fn an_answer_is_fetched_once_while_fresh() {
        let (d, c) = setup();
        let asked = Cell::new(0);
        let fetch = || {
            asked.set(asked.get() + 1);
            Ok(vec![1, 2, 3])
        };
        assert_eq!(get(&c, d.path(), "k", DAY, fetch).unwrap(), vec![1, 2, 3]);
        assert_eq!(get(&c, d.path(), "k", DAY, fetch).unwrap(), vec![1, 2, 3]);
        assert_eq!(asked.get(), 1);
        // Too old: fetched again.
        assert_eq!(get(&c, d.path(), "k", 0, fetch).unwrap(), vec![1, 2, 3]);
        assert_eq!(asked.get(), 2);
    }

    #[test]
    fn an_old_answer_stands_in_when_tmdb_is_out_of_reach() {
        let (d, c) = setup();
        get(&c, d.path(), "k", DAY, || Ok(7)).unwrap();
        let down = || Err::<i32, _>(Error::Provider(Detail::from("unreachable")));
        assert_eq!(get(&c, d.path(), "k", 0, down).unwrap(), 7);
        assert!(matches!(
            get(&c, d.path(), "other", 0, down),
            Err(Error::Provider(_))
        ));
    }

    #[test]
    fn the_least_recently_used_go_first_and_files_a_row_uses_stay() {
        let (d, c) = setup();
        let dir = d.path();
        let big = MB as usize * 8;
        for (name, at) in [("a.jpg", 1), ("b.jpg", 2), ("c.jpg", 3)] {
            std::fs::write(dir.join(name), vec![0u8; big]).unwrap();
            keep_file(&c, dir, name).unwrap();
            c.execute(
                "UPDATE tmdb_cache SET used_at = ?2 WHERE key = ?1",
                params![file_key(name), at],
            )
            .unwrap();
        }
        c.execute(
            "INSERT INTO items(kind, title, poster) VALUES ('movie', 'Held', 'b.jpg')",
            [],
        )
        .unwrap();
        // 24 MB over a 20 MB limit: the oldest goes, which brings it under 18 MB.
        set_limit_mb(&c, dir, MIN_LIMIT_MB).unwrap();
        assert!(!dir.join("a.jpg").exists());
        assert!(dir.join("b.jpg").is_file() && dir.join("c.jpg").is_file());
        let s = status(&c).unwrap();
        assert_eq!((s.entries, s.bytes), (2, 16 * MB));
        // Clearing lets every entry go, but not a file a row shows.
        clear(&c, dir).unwrap();
        assert!(dir.join("b.jpg").is_file(), "a row shows it");
        assert!(!dir.join("c.jpg").exists());
    }

    #[test]
    fn a_small_poster_is_in_use_while_its_large_one_is() {
        let (_d, c) = setup();
        c.execute(
            "INSERT INTO items(kind, title, poster) VALUES ('movie', 'Held', 'movie-1-poster.jpg')",
            [],
        )
        .unwrap();
        assert!(in_use(&c, "movie-1-poster-s.jpg").unwrap());
        assert!(!in_use(&c, "movie-2-poster-s.jpg").unwrap());
    }

    #[test]
    fn the_limit_has_bounds_and_clearing_empties() {
        let (d, c) = setup();
        assert!(set_limit_mb(&c, d.path(), 1).is_err());
        set_limit_mb(&c, d.path(), 500).unwrap();
        assert_eq!(limit_mb(&c).unwrap(), 500);
        get(&c, d.path(), "k", DAY, || Ok(1)).unwrap();
        clear(&c, d.path()).unwrap();
        assert_eq!(status(&c).unwrap().entries, 0);
    }
}
