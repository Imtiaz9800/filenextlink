-- Cloudflare D1 (SQLite) Schema for Filenext Telegram Bot & Mini App
-- Run once via: wrangler d1 execute <YOUR_DB_NAME> --remote --file=schema-d1.sql
-- (Tables are also auto-created automatically on Node.js bot startup.)

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  source_chat_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  thumbnail_file_id TEXT,
  thumbnail_url TEXT,
  video_link TEXT,
  filenext_file_id TEXT,
  source_chat_id TEXT,
  source_message_id INTEGER,
  db_chat_id TEXT NOT NULL,
  db_message_id INTEGER NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  deliver_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source_chat_id, source_message_id),
  UNIQUE (db_chat_id, db_message_id)
);

CREATE INDEX IF NOT EXISTS idx_posts_title_lower ON posts (LOWER(title));
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_category_id ON posts (category_id);
CREATE INDEX IF NOT EXISTS idx_posts_source_chat_id ON posts (source_chat_id);

CREATE TABLE IF NOT EXISTS bot_users (
  telegram_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  is_banned INTEGER NOT NULL DEFAULT 0,
  filenext_api_key TEXT,
  filenext_user_id TEXT,
  filenext_key_label TEXT,
  filenext_convert_enabled INTEGER NOT NULL DEFAULT 1,
  filenext_connected_at TEXT,
  delivery_to_channel_enabled INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_active_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_user_id INTEGER NOT NULL,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  via TEXT NOT NULL DEFAULT 'miniapp',
  delivered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_deliveries_delivered_at ON deliveries (delivered_at DESC);

CREATE TABLE IF NOT EXISTS bulk_batches (
  token TEXT PRIMARY KEY,
  post_ids TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS scheduled_deletes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  delete_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_scheduled_deletes_due ON scheduled_deletes (delete_at);

CREATE TABLE IF NOT EXISTS force_sub_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT 'Channel',
  invite_link TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS converted_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_user_id INTEGER NOT NULL,
  post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  source_token TEXT NOT NULL,
  user_key_hash TEXT NOT NULL,
  converted_url TEXT NOT NULL,
  converted_file_id TEXT,
  developer_status TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (telegram_user_id, source_token, user_key_hash)
);

CREATE INDEX IF NOT EXISTS idx_converted_links_user ON converted_links (telegram_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_delivery_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_user_id INTEGER NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  channel_chat_id TEXT NOT NULL,
  channel_title TEXT NOT NULL DEFAULT 'My Channel',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_delivery_channels_default
  ON user_delivery_channels (telegram_user_id)
  WHERE category_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_delivery_channels_category
  ON user_delivery_channels (telegram_user_id, category_id)
  WHERE category_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_delivery_channels_user
  ON user_delivery_channels (telegram_user_id);
