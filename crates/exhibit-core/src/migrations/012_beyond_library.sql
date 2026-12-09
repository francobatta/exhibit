-- Works the owner does not have. A film or show with no file is kept only while something holds
-- it (`hold::prune`): the owner's own choice, a service's watchlist, an exhibition hanging, or
-- play history. `want_choice` is the owner's watchlist choice, as `watched_choice` is for
-- watched: NULL when not made, and `want_at` when it was last put on. They replace `wanted`, which
-- said only that a row had no file yet.
ALTER TABLE items ADD COLUMN want_choice INTEGER;
ALTER TABLE items ADD COLUMN want_at INTEGER;
ALTER TABLE items DROP COLUMN wanted;

-- What TMDB answered about works Exhibit does not hold, and the images fetched for them, kept
-- within the owner's limit and let go least recently used first (`cache`). A `file:` entry has
-- no body: its bytes are the file of that name in the image folder.
CREATE TABLE tmdb_cache (
    key       TEXT PRIMARY KEY,
    body      TEXT,
    bytes     INTEGER NOT NULL,
    stored_at INTEGER NOT NULL,
    used_at   INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX tmdb_cache_used ON tmdb_cache(used_at);
