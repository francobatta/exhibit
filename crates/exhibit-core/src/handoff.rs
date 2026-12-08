//! Play handed to the open window. When the owner asks an agent (or the CLI) to play something
//! while Exhibit's window is open, the window plays it as if the owner had pressed Play: its
//! "Playing in mpv" layer, the library refreshed after, focus back where it was. With no window,
//! the caller plays it itself.
//!
//! Two files in the library's data directory carry it, so a request only ever reaches a window
//! showing the same library: the window holds `window.lock` locked while it is open, and a caller
//! writes `play-request.json` for it to take. Taking is a rename, so a request is either taken by
//! the window or withdrawn by its caller, never both.

use std::fs::{File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::Result;
use crate::model::Id;

const LOCK: &str = "window.lock";
const REQUEST: &str = "play-request.json";
const TAKEN: &str = "play-request.taken";
/// A request older than this is left over from a caller that went away; the window ignores it.
const STALE_S: i64 = 15;

/// A play the window is asked to start.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PlayRequest {
    pub id: Id,
    pub resume: bool,
    /// Unix seconds.
    pub at: i64,
}

/// Held by the window for as long as it is open; dropping it releases the lock.
#[derive(Debug)]
pub struct WindowPresence {
    _lock: File,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn lock_file(dir: &Path) -> std::io::Result<File> {
    std::fs::create_dir_all(dir)?;
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(LOCK))
}

/// The window says it is open on the library in `dir`. A leftover request from before is dropped.
pub fn announce(dir: &Path) -> Result<WindowPresence> {
    let file = lock_file(dir)?;
    file.try_lock().map_err(|e| match e {
        std::fs::TryLockError::Error(e) => e,
        std::fs::TryLockError::WouldBlock => {
            std::io::Error::other("another window has this library open")
        }
    })?;
    let _ = std::fs::remove_file(dir.join(REQUEST));
    let _ = std::fs::remove_file(dir.join(TAKEN));
    Ok(WindowPresence { _lock: file })
}

/// Whether a window is open on the library in `dir`.
pub fn window_open(dir: &Path) -> bool {
    let Ok(file) = lock_file(dir) else {
        return false;
    };
    match file.try_lock() {
        Ok(()) => {
            let _ = file.unlock();
            false
        }
        Err(std::fs::TryLockError::WouldBlock) => true,
        Err(std::fs::TryLockError::Error(_)) => false,
    }
}

/// Asks the window open on the library in `dir` to play `id`, and waits up to `wait` for it to
/// take the request. Answers whether it did; false when no window is open or it did not answer,
/// in which case the request is withdrawn and the caller should play it itself.
pub fn hand_to_window(dir: &Path, id: Id, resume: bool, wait: Duration) -> Result<bool> {
    if !window_open(dir) {
        return Ok(false);
    }
    let request = PlayRequest {
        id,
        resume,
        at: now(),
    };
    let path = dir.join(REQUEST);
    let draft = dir.join(format!("{REQUEST}.{}", std::process::id()));
    std::fs::write(
        &draft,
        serde_json::to_vec(&request).map_err(std::io::Error::other)?,
    )?;
    std::fs::rename(&draft, &path)?;
    let until = Instant::now() + wait;
    while Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
        if !path.exists() {
            return Ok(true);
        }
    }
    // Withdrawn now, unless the window took it at the last moment.
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(false),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(true),
        Err(e) => Err(e.into()),
    }
}

/// The window's side: the request waiting for it, if any, taken so no one else plays it.
pub fn take(dir: &Path) -> Option<PlayRequest> {
    let taken: PathBuf = dir.join(TAKEN);
    std::fs::rename(dir.join(REQUEST), &taken).ok()?;
    let request = std::fs::read(&taken)
        .ok()
        .and_then(|b| serde_json::from_slice::<PlayRequest>(&b).ok());
    let _ = std::fs::remove_file(&taken);
    request.filter(|r| (now() - r.at).abs() <= STALE_S)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_no_window_the_caller_plays_it() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!window_open(dir.path()));
        assert!(!hand_to_window(dir.path(), 7, true, Duration::from_millis(200)).unwrap());
        assert!(!dir.path().join(REQUEST).exists());
    }

    #[test]
    fn an_open_window_takes_the_request() {
        let dir = tempfile::tempdir().unwrap();
        let presence = announce(dir.path()).unwrap();
        assert!(window_open(dir.path()));
        let d = dir.path().to_path_buf();
        let window = std::thread::spawn(move || {
            for _ in 0..100 {
                if let Some(r) = take(&d) {
                    return Some(r);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            None
        });
        assert!(hand_to_window(dir.path(), 7, false, Duration::from_secs(3)).unwrap());
        let r = window.join().unwrap().unwrap();
        assert_eq!((r.id, r.resume), (7, false));
        drop(presence);
        assert!(!window_open(dir.path()));
    }

    #[test]
    fn a_window_that_does_not_answer_is_not_relied_on() {
        let dir = tempfile::tempdir().unwrap();
        let _presence = announce(dir.path()).unwrap();
        assert!(!hand_to_window(dir.path(), 7, true, Duration::from_millis(150)).unwrap());
        // Withdrawn: a window that wakes later finds nothing to play.
        assert_eq!(take(dir.path()), None);
    }

    #[test]
    fn a_stale_request_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let old = PlayRequest {
            id: 7,
            resume: true,
            at: now() - 60,
        };
        std::fs::write(dir.path().join(REQUEST), serde_json::to_vec(&old).unwrap()).unwrap();
        assert_eq!(take(dir.path()), None);
        assert!(!dir.path().join(REQUEST).exists());
    }
}
