-- Gemfall Arena — PostgreSQL / Supabase schema.
-- server.js runs this automatically on start when DATABASE_URL is set,
-- so you can also just paste it into the Supabase SQL editor once.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  username_lc   TEXT NOT NULL UNIQUE,
  pass_hash     TEXT NOT NULL,
  profile       JSONB NOT NULL DEFAULT '{}'::jsonb,   -- gems, coins, brawlers, quests, pass, friends, history…
  trophies      INTEGER NOT NULL DEFAULT 0,
  rank_points   INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_trophies_idx ON users (trophies DESC);
CREATE INDEX IF NOT EXISTS users_rank_idx ON users (rank_points DESC);

CREATE TABLE IF NOT EXISTS custom_brawlers (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  def         JSONB NOT NULL,
  score       INTEGER NOT NULL DEFAULT 0,
  balanced    BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS custom_brawlers_owner_idx ON custom_brawlers (owner_id);

CREATE TABLE IF NOT EXISTS maps (
  code        TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS maps_owner_idx ON maps (owner_id);

CREATE TABLE IF NOT EXISTS models (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  data        BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS models_owner_idx ON models (owner_id);

CREATE TABLE IF NOT EXISTS matches (
  id          TEXT PRIMARY KEY,
  mode        TEXT NOT NULL,
  kind        TEXT NOT NULL,            -- public | ranked | private
  region      TEXT NOT NULL,
  result      JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS matches_created_idx ON matches (created_at DESC);
