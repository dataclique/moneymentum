CREATE TABLE IF NOT EXISTS sleeve_auth (
    digest TEXT PRIMARY KEY,
    wallet TEXT NOT NULL,
    challenge TEXT,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sleeve_books (
    wallet TEXT NOT NULL,
    revision INTEGER NOT NULL,
    book TEXT NOT NULL,
    saved_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY(wallet, revision)
);
