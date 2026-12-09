-- The curator's state: Home has no programme of its own; an agent puts it together.
-- The spotlight is the one work Home puts forward, with the curator's headline and line of why.
-- An exhibition may come down by itself at `until`. Every work an agent puts forward is
-- remembered in `agent_picks`, so a later agent can see what it suggested and what was played.
CREATE TABLE spotlight (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    item_id  INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    headline TEXT NOT NULL,
    note     TEXT NOT NULL DEFAULT '',
    curator  TEXT,
    until    INTEGER,
    set_at   INTEGER NOT NULL
);

ALTER TABLE exhibitions ADD COLUMN until INTEGER;

CREATE TABLE agent_picks (
    id      INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    at      INTEGER NOT NULL,
    via     TEXT NOT NULL,
    note    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX agent_picks_at ON agent_picks(at);
