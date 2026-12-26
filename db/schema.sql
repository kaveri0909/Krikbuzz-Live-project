-- Krikbuzz Live — Production PostgreSQL Schema
-- Compatible with Neon, Supabase, Railway, Render Postgres, and Cloud SQL (PostgreSQL 14+).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('fan', 'admin')),
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  short_title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_a_short TEXT NOT NULL,
  team_b TEXT NOT NULL,
  team_b_short TEXT NOT NULL,
  venue TEXT NOT NULL,
  format TEXT NOT NULL,
  overs_limit INTEGER NOT NULL,
  toss TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'innings_break', 'completed')),
  current_innings INTEGER NOT NULL DEFAULT 1,
  cycle_id INTEGER NOT NULL DEFAULT 1,
  target INTEGER,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS balls (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  over_number INTEGER NOT NULL,
  ball_in_over INTEGER NOT NULL,
  display_over TEXT NOT NULL,
  is_legal BOOLEAN NOT NULL,
  runs_bat INTEGER NOT NULL,
  extras INTEGER NOT NULL,
  extra_type TEXT CHECK (extra_type IN ('wide', 'noball') OR extra_type IS NULL),
  total_runs INTEGER NOT NULL,
  is_wicket BOOLEAN NOT NULL,
  wicket_type TEXT,
  batter TEXT NOT NULL,
  non_striker TEXT NOT NULL,
  bowler TEXT NOT NULL,
  batting_team TEXT NOT NULL,
  bowling_team TEXT NOT NULL,
  commentary TEXT NOT NULL,
  commentary_source TEXT NOT NULL DEFAULT 'template' CHECK (commentary_source IN ('ai', 'template')),
  created_at BIGINT NOT NULL,
  UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq);
CREATE INDEX IF NOT EXISTS idx_balls_match_cycle ON balls (match_id, cycle_id, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle_id INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INTEGER NOT NULL,
  over_number INTEGER NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored')),
  points INTEGER NOT NULL DEFAULT 0,
  actual_runs INTEGER,
  created_at BIGINT NOT NULL,
  UNIQUE (match_id, cycle_id, user_id, innings, over_number)
);

CREATE INDEX IF NOT EXISTS idx_predictions_lookup ON predictions (match_id, cycle_id, innings, over_number);

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_role TEXT NOT NULL CHECK (user_role IN ('fan', 'admin')),
  text TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_match_id ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle_id INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  headline TEXT NOT NULL,
  highlights_json TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE (match_id, cycle_id, innings)
);
