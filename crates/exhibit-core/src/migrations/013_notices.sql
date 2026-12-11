-- What the owner has seen of each notice (`notice`), as it then stood: `mark` grows with the notice
-- (the newest file waiting in needs review), so a notice is seen until it grows. A notice whose
-- condition ends loses its row, so it comes back unseen.
CREATE TABLE notice_seen (
    id   TEXT PRIMARY KEY,
    mark INTEGER NOT NULL
) WITHOUT ROWID;
