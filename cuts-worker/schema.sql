-- Cuts and votes for offchart's /tune page.
-- A proposal is a cut someone suggests. It only becomes the cut offchart plays when
-- five distinct browsers agree on it, which is the same threshold the page shows.
-- Nothing here holds a name, an email or an account: a voter is a random string the
-- browser made up for itself.

CREATE TABLE IF NOT EXISTS proposals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  song_key   TEXT    NOT NULL,          -- artist|title, normalised by the build
  entry_sec  INTEGER NOT NULL,
  exit_sec   INTEGER NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  accepted   INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS proposals_song ON proposals(song_key, accepted);

-- one row per browser per proposal: voting twice from the same browser does not count twice
CREATE TABLE IF NOT EXISTS votes (
  proposal_id INTEGER NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  voter       TEXT    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (proposal_id, voter)
);

-- the cuts that reached five votes, which the build reads at build time
CREATE TABLE IF NOT EXISTS cuts (
  song_key   TEXT PRIMARY KEY,
  entry_sec  INTEGER NOT NULL,
  exit_sec   INTEGER NOT NULL,
  votes      INTEGER NOT NULL,
  settled_at TEXT NOT NULL DEFAULT (datetime('now'))
);
