DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE state (
  id INTEGER PRIMARY KEY,
  quiz_solved INTEGER NOT NULL DEFAULT 200,
  quiz_total INTEGER NOT NULL DEFAULT 800,
  review_done INTEGER NOT NULL DEFAULT 0,
  review_total INTEGER,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE mock_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  taken_date TEXT NOT NULL,
  score INTEGER NOT NULL,
  max_score INTEGER NOT NULL DEFAULT 45,
  note TEXT,
  created_at INTEGER NOT NULL
);
