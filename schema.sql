-- Neon.com PostgreSQL Schema for ClipVault Telegram Bot & Mini App
-- Tables are also auto-created on startup when DATABASE_URL is configured.

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  source_chat_id BIGINT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS posts (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  thumbnail_file_id TEXT,
  thumbnail_url TEXT,
  video_link TEXT,
  source_chat_id BIGINT,
  source_message_id BIGINT,
  db_chat_id BIGINT NOT NULL,
  db_message_id BIGINT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  deliver_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_chat_id, source_message_id),
  UNIQUE (db_chat_id, db_message_id)
);

CREATE INDEX IF NOT EXISTS idx_posts_title_lower ON posts (LOWER(title));
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_category_id ON posts (category_id);
CREATE INDEX IF NOT EXISTS idx_posts_source_chat_id ON posts (source_chat_id);

CREATE TABLE IF NOT EXISTS bot_users (
  telegram_id BIGINT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  is_banned BOOLEAN NOT NULL DEFAULT FALSE,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS deliveries (
  id SERIAL PRIMARY KEY,
  telegram_user_id BIGINT NOT NULL,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  via TEXT NOT NULL DEFAULT 'miniapp',
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_deliveries_delivered_at ON deliveries (delivered_at DESC);

CREATE TABLE IF NOT EXISTS bulk_batches (
  token TEXT PRIMARY KEY,
  post_ids INTEGER[] NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours')
);

CREATE TABLE IF NOT EXISTS bot_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduled_deletes (
  id SERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL,
  delete_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_scheduled_deletes_due ON scheduled_deletes (delete_at);

CREATE TABLE IF NOT EXISTS force_sub_channels (
  id SERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT 'Channel',
  invite_link TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
