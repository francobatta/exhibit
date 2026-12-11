//! What wants the owner as the library stands now: no player to play with, a folder whose drive
//! is away, a service whose last sync failed, files waiting in needs review. Each notice comes and
//! goes with its condition, so none is ever dismissed; fixing it is what clears it. The window
//! shows them in its notices, and agents and the CLI read the same list.
//!
//! Exhibit keeps what the owner has seen of each (`notice_seen`), so the window lights only what
//! is new: a notice stays seen until it grows (a newer file to review), and one whose condition
//! ends forgets it was seen, so it comes back new.

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::Result;
use crate::model::{Id, Source};
use crate::sync::ServiceState;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Notice {
    /// Stable while its condition lasts: `player`, `drive:3`, `service:diary`, `review`.
    pub id: String,
    #[serde(flatten)]
    pub about: About,
    /// The owner has seen it as it stands.
    pub seen: bool,
}

/// What a notice is about, with what the window needs to word it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum About {
    /// No mpv was found: nothing can play.
    NoPlayer,
    /// A folder's drive is away; its works wait for it.
    DriveAway { source: Id, path: String },
    /// A switched-on service's last sync failed, with the code the window words it from.
    ServiceFailed { service: String, error: String },
    /// Files Exhibit could not tell for sure.
    Review { files: u32 },
}

/// What the library already holds that the notices are read from.
pub struct Standing<'a> {
    pub sources: &'a [Source],
    pub services: &'a [ServiceState],
    pub player: bool,
}

/// The notices standing now, most pressing first. Forgets the seen mark of any that has ended.
pub fn notices(c: &Connection, now: &Standing) -> Result<Vec<Notice>> {
    let current = current(c, now)?;
    let seen: HashMap<String, i64> = c
        .prepare_cached("SELECT id, mark FROM notice_seen")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut forget = c.prepare_cached("DELETE FROM notice_seen WHERE id = ?1")?;
    for id in seen.keys() {
        if !current.iter().any(|(n, _)| &n.id == id) {
            forget.execute([id])?;
        }
    }
    Ok(current
        .into_iter()
        .map(|(mut n, mark)| {
            n.seen = seen.get(&n.id).is_some_and(|&at| mark <= at);
            n
        })
        .collect())
}

/// The owner has seen these notices as they stand now; ids that stand no longer are skipped.
pub fn mark_seen(c: &Connection, now: &Standing, ids: &[String]) -> Result<()> {
    let mut put = c.prepare_cached(
        "INSERT INTO notice_seen(id, mark) VALUES (?1, ?2) \
         ON CONFLICT(id) DO UPDATE SET mark = max(mark, excluded.mark)",
    )?;
    for (n, mark) in current(c, now)? {
        if ids.contains(&n.id) {
            put.execute(params![n.id, mark])?;
        }
    }
    Ok(())
}

/// Each notice standing, unseen, with the mark it is seen by.
fn current(c: &Connection, now: &Standing) -> Result<Vec<(Notice, i64)>> {
    let notice = |id: String, about| Notice {
        id,
        about,
        seen: false,
    };
    let mut out = Vec::new();
    if !now.player {
        out.push((notice("player".into(), About::NoPlayer), 1));
    }
    for s in now.sources.iter().filter(|s| !s.online) {
        let about = About::DriveAway {
            source: s.id,
            path: s.path.to_string_lossy().into_owned(),
        };
        out.push((notice(format!("drive:{}", s.id), about), 1));
    }
    for s in now.services.iter().filter(|s| s.enabled) {
        if let Some(error) = &s.error {
            let about = About::ServiceFailed {
                service: s.service.clone(),
                error: error.clone(),
            };
            out.push((notice(format!("service:{}", s.service), about), 1));
        }
    }
    // As needs review lists them: works whose file is somewhere beneath them. The newest one's id
    // is the mark, so a file arriving lights the notice again and one resolved does not.
    let (files, newest): (u32, Option<i64>) = c
        .prepare_cached(
            "SELECT count(*), max(i.id) FROM items i WHERE i.match_state = 'needsreview' \
         AND EXISTS (SELECT 1 FROM item_tree t JOIN files f ON f.item_id = t.id \
                     WHERE t.root_id = i.id)",
        )?
        .query_row([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    if let Some(newest) = newest.filter(|_| files > 0) {
        out.push((notice("review".into(), About::Review { files }), newest));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use std::path::PathBuf;

    fn source(id: Id, online: bool) -> Source {
        Source {
            id,
            path: PathBuf::from(format!("E:\\Films{id}")),
            volume_id: "V".into(),
            online,
            holds: Default::default(),
        }
    }

    fn review(c: &Connection) -> Id {
        c.execute("INSERT INTO sources(path, volume_id, last_path) VALUES ('x', 'V', 'x') ON CONFLICT DO NOTHING", [])
            .unwrap();
        c.execute(
            "INSERT INTO items(kind, title, match_state, added_at) VALUES ('movie', 'Dune', 'needsreview', 0)",
            [],
        )
        .unwrap();
        let id = c.last_insert_rowid();
        c.execute(
            "INSERT INTO files(source_id, rel_path, item_id) VALUES ((SELECT min(id) FROM sources), ?1, ?2)",
            params![format!("f{id}.mkv"), id],
        )
        .unwrap();
        id
    }

    fn ids(c: &Connection, now: &Standing) -> Vec<(String, bool)> {
        notices(c, now)
            .unwrap()
            .into_iter()
            .map(|n| (n.id, n.seen))
            .collect()
    }

    #[test]
    fn each_condition_stands_as_a_notice_most_pressing_first() {
        let dir = tempfile::tempdir().unwrap();
        let c = db::open(dir.path()).unwrap();
        review(&c);
        let failed = ServiceState {
            service: "diary".into(),
            enabled: true,
            username: Some("a".into()),
            export_name: None,
            export_at: None,
            synced_at: None,
            error: Some("service.unreachable".into()),
            unmatched: 0,
            remaining: None,
            paused_until: None,
        };
        let off = ServiceState {
            service: "scores".into(),
            enabled: false,
            ..failed.clone()
        };
        let sources = [source(1, true), source(2, false)];
        let services = [failed, off];
        let now = Standing {
            sources: &sources,
            services: &services,
            player: false,
        };
        let all = notices(&c, &now).unwrap();
        let kinds: Vec<_> = all.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(kinds, ["player", "drive:2", "service:diary", "review"]);
        assert_eq!(all[3].about, About::Review { files: 1 });
        assert!(all.iter().all(|n| !n.seen));
    }

    #[test]
    fn a_seen_notice_lights_again_when_it_grows_or_comes_back() {
        let dir = tempfile::tempdir().unwrap();
        let c = db::open(dir.path()).unwrap();
        review(&c);
        let mut sources = vec![source(1, false)];
        let see = |c: &Connection, s: &[Source]| {
            let standing = Standing {
                sources: s,
                services: &[],
                player: true,
            };
            mark_seen(c, &standing, &["review".into(), "drive:1".into()]).unwrap();
            ids(c, &standing)
        };
        assert_eq!(
            see(&c, &sources),
            [("drive:1".into(), true), ("review".into(), true)]
        );

        // A newer file to review lights it; resolving one does not.
        let newer = review(&c);
        let standing = Standing {
            sources: &sources,
            services: &[],
            player: true,
        };
        assert_eq!(ids(&c, &standing)[1], ("review".into(), false));
        mark_seen(&c, &standing, &["review".into()]).unwrap();
        c.execute(
            "UPDATE items SET match_state = 'matched' WHERE id = ?1",
            [newer],
        )
        .unwrap();
        assert_eq!(ids(&c, &standing)[1], ("review".into(), true));

        // The drive comes back, then goes away again: new.
        sources[0].online = true;
        assert_eq!(
            ids(
                &c,
                &Standing {
                    sources: &sources,
                    services: &[],
                    player: true
                }
            )
            .len(),
            1
        );
        sources[0].online = false;
        assert_eq!(
            ids(
                &c,
                &Standing {
                    sources: &sources,
                    services: &[],
                    player: true
                }
            )[0],
            ("drive:1".into(), false)
        );
    }
}
