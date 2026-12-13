import crypto from 'node:crypto';
import { Pool } from 'pg';
import type {
  BotStats,
  CatalogCategory,
  CatalogPost,
  DbCategoryRecord,
  DbForceSubChannel,
  DbPostRecord,
} from '../shared/types.ts';

declare global {
  var _neonPool: Pool | undefined;
}

const PREVIEW_THUMBNAILS = [
  '/src/assets/images/thumb_cinematic_city_1796799223923.jpg',
  '/src/assets/images/thumb_mountain_drone_1796799230087.jpg',
  '/src/assets/images/thumb_studio_desk_1796799239061.jpg',
  '/src/assets/images/thumb_ocean_wave_1796799245521.jpg',
  '/src/assets/images/thumb_desert_road_1796799526027.jpg',
  '/src/assets/images/thumb_vinyl_synth_1796799252933.jpg',
];

const PREVIEW_TITLES = [
  'Tokyo After Midnight — 4K Rain Streets Walk',
  'Swiss Alps Sunrise Ridge FPV Flight',
  'Color Grading DaVinci Resolve Full Workflow',
  'Pipeline North Shore 1000fps Barrel Session',
  'Monument Valley Twilight Anamorphic Reel',
  'Modular Synth Live Jam — Analog Tape Session',
  'Shibuya Crossing Rainy Night Cinema Cut',
  'Dolomites Above the Clouds Drone Montage',
  'Film Look LUT Breakdown & Lighting Setup',
  'Deep Ocean Swell Slow Motion Highlights',
  'Red Rock Highway Solo Roadtrip Film',
  'Studio Patchbay Ambient Composition Vol. 2',
  'Osaka Neon Alleyways — 35mm Handheld Study',
  'Glacier Peak Winter Expedition Documentary',
  'Editing Suite Audio Mastering Essentials',
  'Pacific Dawn Reef Break Raw Footage',
  'Mojave Dusk Horizon Time-Lapse Collection',
  'Classic Hardware Drum Machine Beats Pack',
  'Kyoto Lantern Rain Quiet Walk 4K 60fps',
  'Matterhorn Ridge Golden Hour Aerial Cut',
  'Minimal Desk Setup & Cinema Camera Rig',
  'Turquoise Wave Crest Phantom Flex Footage',
  'Canyonlands Open Road Short Film',
  'Late Night Tape Delay Synth Exploration',
];

function createPreviewPosts(): DbPostRecord[] {
  const baseTime = Date.now();
  return PREVIEW_TITLES.map((title, idx) => ({
    id: idx + 1,
    title,
    caption: title,
    thumbnail_file_id: null,
    thumbnail_url: PREVIEW_THUMBNAILS[idx % PREVIEW_THUMBNAILS.length],
    video_link: `https://example.com/watch/${idx + 1}`,
    source_chat_id: '-1001000000001',
    source_message_id: idx + 1,
    db_chat_id: '-1001000000002',
    db_message_id: idx + 1,
    deliver_count: (idx * 7) % 45,
    created_at: new Date(baseTime - idx * 3600_000 * 6).toISOString(),
  }));
}

let previewPosts: DbPostRecord[] = createPreviewPosts();
let previewCategories: DbCategoryRecord[] = [];
let previewForceSubChannels: DbForceSubChannel[] = [];
const previewSettings = new Map<string, string>();
const previewBatches = new Map<string, { postIds: number[]; expiresAt: number }>();

let schemaReadyPromise: Promise<void> | null = null;

export function hasNeonDatabase(): boolean {
  const url = process.env.DATABASE_URL?.trim();
  return Boolean(url && url.startsWith('postgres'));
}

function getPool(): Pool | null {
  if (!hasNeonDatabase()) {
    return null;
  }
  if (!global._neonPool) {
    const connectionString = process.env.DATABASE_URL!.trim();
    const isLocal =
      connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
    global._neonPool = new Pool({
      connectionString,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });
    global._neonPool.on('error', (err) => {
      console.error('Idle Neon PostgreSQL client error:', err.message);
    });
  }
  return global._neonPool;
}

export async function ensureSchema(): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await pool.query(`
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

        ALTER TABLE posts
          ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL;

        ALTER TABLE posts
          ADD COLUMN IF NOT EXISTS filenext_file_id TEXT;

        CREATE INDEX IF NOT EXISTS idx_posts_title_lower ON posts (LOWER(title));
        CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_posts_category_id ON posts (category_id);
        CREATE INDEX IF NOT EXISTS idx_posts_source_chat_id ON posts (source_chat_id);

        CREATE TABLE IF NOT EXISTS bot_users (
          telegram_id BIGINT PRIMARY KEY,
          username TEXT,
          first_name TEXT,
          is_banned BOOLEAN NOT NULL DEFAULT FALSE,
          filenext_api_key TEXT,
          filenext_user_id TEXT,
          filenext_key_label TEXT,
          filenext_convert_enabled BOOLEAN NOT NULL DEFAULT TRUE,
          filenext_connected_at TIMESTAMPTZ,
          delivery_to_channel_enabled BOOLEAN NOT NULL DEFAULT TRUE,
          first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE bot_users
          ADD COLUMN IF NOT EXISTS filenext_api_key TEXT;
        ALTER TABLE bot_users
          ADD COLUMN IF NOT EXISTS filenext_user_id TEXT;
        ALTER TABLE bot_users
          ADD COLUMN IF NOT EXISTS filenext_key_label TEXT;
        ALTER TABLE bot_users
          ADD COLUMN IF NOT EXISTS filenext_convert_enabled BOOLEAN NOT NULL DEFAULT TRUE;
        ALTER TABLE bot_users
          ADD COLUMN IF NOT EXISTS filenext_connected_at TIMESTAMPTZ;
        ALTER TABLE bot_users
          ADD COLUMN IF NOT EXISTS delivery_to_channel_enabled BOOLEAN NOT NULL DEFAULT TRUE;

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

        CREATE TABLE IF NOT EXISTS converted_links (
          id SERIAL PRIMARY KEY,
          telegram_user_id BIGINT NOT NULL,
          post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
          source_token TEXT NOT NULL,
          user_key_hash TEXT NOT NULL,
          converted_url TEXT NOT NULL,
          converted_file_id TEXT,
          developer_status TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (telegram_user_id, source_token, user_key_hash)
        );

        CREATE INDEX IF NOT EXISTS idx_converted_links_user ON converted_links (telegram_user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS user_delivery_channels (
          id SERIAL PRIMARY KEY,
          telegram_user_id BIGINT NOT NULL,
          category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
          channel_chat_id BIGINT NOT NULL,
          channel_title TEXT NOT NULL DEFAULT 'My Channel',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_user_delivery_channels_default
          ON user_delivery_channels (telegram_user_id)
          WHERE category_id IS NULL;

        CREATE UNIQUE INDEX IF NOT EXISTS idx_user_delivery_channels_category
          ON user_delivery_channels (telegram_user_id, category_id)
          WHERE category_id IS NOT NULL;

        CREATE INDEX IF NOT EXISTS idx_user_delivery_channels_user
          ON user_delivery_channels (telegram_user_id);
      `);
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
}

export function toCatalogCategory(row: DbCategoryRecord): CatalogCategory {
  return {
    id: Number(row.id),
    name: row.name,
    postCount: Number(row.post_count || 0),
  };
}

export function toCatalogPost(row: DbPostRecord): CatalogPost {
  const thumbnailUrl = row.thumbnail_file_id
    ? `/api/thumb/${encodeURIComponent(row.thumbnail_file_id)}`
    : row.thumbnail_url || null;

  return {
    id: row.id,
    title: row.title,
    thumbnailUrl,
    hasVideoLink: Boolean(row.video_link),
    categoryId: row.category_id ? Number(row.category_id) : null,
    categoryName: row.category_name || null,
    createdAt:
      typeof row.created_at === 'string'
        ? row.created_at
        : new Date(row.created_at).toISOString(),
  };
}

export async function listPosts(params: {
  query?: string;
  categoryId?: number | null;
  page?: number;
  limit?: number;
}): Promise<{ items: DbPostRecord[]; total: number; page: number; limit: number }> {
  const page = Math.max(1, Math.floor(params.page || 1));
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit || 24)));
  const offset = (page - 1) * limit;
  const trimmed = (params.query || '').trim();
  const categoryId =
    params.categoryId && Number.isInteger(params.categoryId) && params.categoryId > 0
      ? params.categoryId
      : null;

  const pool = getPool();
  if (!pool) {
    let filtered = previewPosts;
    if (categoryId) {
      const cat = previewCategories.find((c) => c.id === categoryId);
      filtered = filtered.filter(
        (p) =>
          p.category_id === categoryId ||
          (cat?.source_chat_id && p.source_chat_id === cat.source_chat_id),
      );
    }
    if (trimmed) {
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(trimmed.toLowerCase()) ||
          p.caption.toLowerCase().includes(trimmed.toLowerCase()),
      );
    }
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      page,
      limit,
    };
  }

  try {
    await ensureSchema();
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (categoryId) {
      values.push(categoryId);
      const idx = values.length;
      conditions.push(
        `(p.category_id = $${idx} OR EXISTS (SELECT 1 FROM categories fc WHERE fc.id = $${idx} AND fc.source_chat_id IS NOT NULL AND fc.source_chat_id = p.source_chat_id))`,
      );
    }

    if (trimmed) {
      values.push(`%${trimmed.replace(/[%_\\]/g, '\\$&')}%`);
      const idx = values.length;
      conditions.push(`(p.title ILIKE $${idx} ESCAPE '\\' OR p.caption ILIKE $${idx} ESCAPE '\\')`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limitIdx = values.length + 1;
    const offsetIdx = values.length + 2;

    const [countRes, rowsRes] = await Promise.all([
      pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM posts p ${whereClause}`,
        values,
      ),
      pool.query<DbPostRecord>(
        `SELECT p.id, p.title, p.caption, p.thumbnail_file_id, p.thumbnail_url, p.video_link,
                p.source_chat_id::text, p.source_message_id::int, p.db_chat_id::text,
                p.db_message_id::int,
                COALESCE(p.category_id, c.id)::int AS category_id,
                c.name AS category_name,
                p.deliver_count, p.created_at
         FROM posts p
         LEFT JOIN categories c
           ON c.id = p.category_id
           OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id)
         ${whereClause}
         ORDER BY p.id DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        [...values, limit, offset],
      ),
    ]);

    return {
      items: rowsRes.rows,
      total: Number.parseInt(countRes.rows[0]?.count || '0', 10),
      page,
      limit,
    };
  } catch (error) {
    console.error('Database listPosts failed:', error);
    throw new Error('Failed to load catalog posts.', { cause: error });
  }
}

export async function getPostById(id: number): Promise<DbPostRecord | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const pool = getPool();
  if (!pool) {
    return previewPosts.find((p) => p.id === id) || null;
  }
  try {
    await ensureSchema();
    const res = await pool.query<DbPostRecord>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id::text, source_message_id::int, db_chat_id::text,
              db_message_id::int, deliver_count, created_at
       FROM posts
       WHERE id = $1`,
      [id],
    );
    return res.rows[0] || null;
  } catch (error) {
    console.error('Database getPostById failed:', error);
    throw new Error('Failed to load post.', { cause: error });
  }
}

export async function getPostsByIds(ids: number[]): Promise<DbPostRecord[]> {
  const uniqueValidIds = Array.from(
    new Set(ids.filter((n) => Number.isInteger(n) && n > 0)),
  ).slice(0, 20);
  if (uniqueValidIds.length === 0) return [];

  const pool = getPool();
  if (!pool) {
    const map = new Map(previewPosts.map((p) => [p.id, p]));
    return uniqueValidIds.map((id) => map.get(id)).filter(Boolean) as DbPostRecord[];
  }

  try {
    await ensureSchema();
    const res = await pool.query<DbPostRecord>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id::text, source_message_id::int, db_chat_id::text,
              db_message_id::int, deliver_count, created_at
       FROM posts
       WHERE id = ANY($1::int[])`,
      [uniqueValidIds],
    );
    const map = new Map(res.rows.map((r) => [r.id, r]));
    return uniqueValidIds.map((id) => map.get(id)).filter(Boolean) as DbPostRecord[];
  } catch (error) {
    console.error('Database getPostsByIds failed:', error);
    throw new Error('Failed to load selected posts.', { cause: error });
  }
}

export async function findPostByChannelMessage(
  chatId: string,
  messageId: number,
): Promise<DbPostRecord | null> {
  if (!/^-?\d+$/.test(chatId) || !Number.isInteger(messageId) || messageId <= 0) {
    return null;
  }
  const pool = getPool();
  if (!pool) {
    return (
      previewPosts.find(
        (p) =>
          (p.source_chat_id === chatId && p.source_message_id === messageId) ||
          (p.db_chat_id === chatId && p.db_message_id === messageId),
      ) || null
    );
  }
  try {
    await ensureSchema();
    const res = await pool.query<DbPostRecord>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              source_chat_id::text, source_message_id::int, db_chat_id::text,
              db_message_id::int, deliver_count, created_at
       FROM posts
       WHERE (source_chat_id = $1::bigint AND source_message_id = $2)
          OR (db_chat_id = $1::bigint AND db_message_id = $2)
       LIMIT 1`,
      [chatId, messageId],
    );
    return res.rows[0] || null;
  } catch (error) {
    console.error('Database findPostByChannelMessage failed:', error);
    return null;
  }
}

export interface UpsertPostInput {
  title: string;
  caption: string;
  thumbnailFileId: string | null;
  thumbnailUrl?: string | null;
  videoLink: string | null;
  sourceChatId: string | null;
  sourceMessageId: number | null;
  dbChatId: string;
  dbMessageId: number;
  categoryId?: number | null;
}

export async function upsertPost(input: UpsertPostInput): Promise<{
  record: DbPostRecord | null;
  inserted: boolean;
}> {
  const pool = getPool();
  if (!pool) {
    const existing = previewPosts.find(
      (p) =>
        (input.sourceChatId &&
          input.sourceMessageId &&
          p.source_chat_id === input.sourceChatId &&
          p.source_message_id === input.sourceMessageId) ||
        (p.db_chat_id === input.dbChatId && p.db_message_id === input.dbMessageId),
    );
    if (existing) {
      return { record: existing, inserted: false };
    }
    const matchedCat =
      input.categoryId ??
      (input.sourceChatId
        ? previewCategories.find((c) => c.source_chat_id === input.sourceChatId)?.id ?? null
        : null);
    const created: DbPostRecord = {
      id: (previewPosts[previewPosts.length - 1]?.id || 0) + 1,
      title: input.title,
      caption: input.caption,
      thumbnail_file_id: input.thumbnailFileId,
      thumbnail_url: input.thumbnailUrl || null,
      video_link: input.videoLink,
      source_chat_id: input.sourceChatId,
      source_message_id: input.sourceMessageId,
      db_chat_id: input.dbChatId,
      db_message_id: input.dbMessageId,
      category_id: matchedCat,
      deliver_count: 0,
      created_at: new Date().toISOString(),
    };
    previewPosts = [created, ...previewPosts];
    return { record: created, inserted: true };
  }

  try {
    await ensureSchema();
    let resolvedCategoryId: number | null =
      input.categoryId && Number.isInteger(input.categoryId) && input.categoryId > 0
        ? input.categoryId
        : null;

    if (!resolvedCategoryId && input.sourceChatId) {
      const catRes = await pool.query<{ id: number }>(
        'SELECT id FROM categories WHERE source_chat_id = $1 LIMIT 1',
        [input.sourceChatId],
      );
      resolvedCategoryId = catRes.rows[0]?.id ?? null;
    }

    const res = await pool.query<DbPostRecord>(
      `INSERT INTO posts (
         title, caption, thumbnail_file_id, thumbnail_url, video_link,
         source_chat_id, source_message_id, db_chat_id, db_message_id, category_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT DO NOTHING
       RETURNING id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
                 source_chat_id::text, source_message_id::int, db_chat_id::text,
                 db_message_id::int, category_id::int, deliver_count, created_at`,
      [
        input.title,
        input.caption,
        input.thumbnailFileId,
        input.thumbnailUrl || null,
        input.videoLink,
        input.sourceChatId,
        input.sourceMessageId,
        input.dbChatId,
        input.dbMessageId,
        resolvedCategoryId,
      ],
    );
    if (res.rows[0]) {
      return { record: res.rows[0], inserted: true };
    }
    return { record: null, inserted: false };
  } catch (error) {
    console.error('Database upsertPost failed:', error);
    throw new Error('Failed to save post.', { cause: error });
  }
}

export async function hasSourceMessage(
  sourceChatId: string,
  sourceMessageId: number,
): Promise<boolean> {
  const pool = getPool();
  if (!pool) {
    return previewPosts.some(
      (p) => p.source_chat_id === sourceChatId && p.source_message_id === sourceMessageId,
    );
  }
  await ensureSchema();
  const res = await pool.query(
    'SELECT 1 FROM posts WHERE source_chat_id = $1 AND source_message_id = $2 LIMIT 1',
    [sourceChatId, sourceMessageId],
  );
  return (res.rowCount || 0) > 0;
}

export async function getHighestSourceMessageId(sourceChatId: string): Promise<number> {
  const pool = getPool();
  if (!pool) {
    const matches = previewPosts
      .filter((p) => p.source_chat_id === sourceChatId && p.source_message_id)
      .map((p) => p.source_message_id || 0);
    return matches.length ? Math.max(...matches) : 0;
  }
  await ensureSchema();
  const res = await pool.query<{ max_id: number | null }>(
    'SELECT MAX(source_message_id)::int AS max_id FROM posts WHERE source_chat_id = $1',
    [sourceChatId],
  );
  return res.rows[0]?.max_id || 0;
}

export async function deletePostById(id: number): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  const pool = getPool();
  if (!pool) {
    const before = previewPosts.length;
    previewPosts = previewPosts.filter((p) => p.id !== id);
    return previewPosts.length < before;
  }
  await ensureSchema();
  const res = await pool.query('DELETE FROM posts WHERE id = $1', [id]);
  return (res.rowCount || 0) > 0;
}

export async function updatePostTitle(id: number, title: string): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0 || !title.trim()) return false;
  const pool = getPool();
  if (!pool) {
    const target = previewPosts.find((p) => p.id === id);
    if (!target) return false;
    target.title = title.trim();
    return true;
  }
  await ensureSchema();
  const res = await pool.query('UPDATE posts SET title = $1 WHERE id = $2', [
    title.trim(),
    id,
  ]);
  return (res.rowCount || 0) > 0;
}

export async function reparseAllPostTitles(
  titleExtractor: (caption: string, fallbackId: number) => string,
): Promise<{ total: number; updated: number }> {
  const pool = getPool();
  if (!pool) {
    return { total: previewPosts.length, updated: 0 };
  }

  await ensureSchema();
  const res = await pool.query<{
    id: number;
    title: string;
    caption: string;
    source_message_id: number | null;
  }>('SELECT id, title, caption, source_message_id::int FROM posts');

  const updateIds: number[] = [];
  const updateTitles: string[] = [];

  for (const row of res.rows) {
    if (!row.caption) continue;
    const nextTitle = titleExtractor(row.caption, row.source_message_id || row.id);
    if (nextTitle && nextTitle !== row.title) {
      updateIds.push(row.id);
      updateTitles.push(nextTitle);
    }
  }

  if (updateIds.length > 0) {
    await pool.query(
      `UPDATE posts AS p
       SET title = v.title
       FROM unnest($1::int[], $2::text[]) AS v(id, title)
       WHERE p.id = v.id`,
      [updateIds, updateTitles],
    );
  }

  return { total: res.rows.length, updated: updateIds.length };
}

export async function clearAllPosts(): Promise<number> {
  const pool = getPool();
  if (!pool) {
    const count = previewPosts.length;
    previewPosts = [];
    return count;
  }
  await ensureSchema();
  const res = await pool.query('DELETE FROM posts');
  return res.rowCount || 0;
}

export async function upsertBotUser(user: {
  id: number;
  username?: string;
  first_name?: string;
}): Promise<{ isNew: boolean }> {
  const pool = getPool();
  if (!pool) return { isNew: false };
  try {
    await ensureSchema();
    const res = await pool.query<{ is_new: boolean }>(
      `INSERT INTO bot_users (telegram_id, username, first_name, last_active_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (telegram_id) DO UPDATE
       SET username = COALESCE(EXCLUDED.username, bot_users.username),
           first_name = COALESCE(EXCLUDED.first_name, bot_users.first_name),
           last_active_at = NOW()
       RETURNING (xmax = 0) AS is_new`,
      [user.id, user.username || null, user.first_name || null],
    );
    return { isNew: Boolean(res.rows[0]?.is_new) };
  } catch (error) {
    console.error('Database upsertBotUser failed:', error);
    return { isNew: false };
  }
}

export async function getBotUserById(telegramId: number): Promise<{
  id: number;
  username: string | null;
  first_name: string | null;
} | null> {
  const pool = getPool();
  if (!pool) return null;
  try {
    await ensureSchema();
    const res = await pool.query<{
      telegram_id: string;
      username: string | null;
      first_name: string | null;
    }>(
      'SELECT telegram_id::text, username, first_name FROM bot_users WHERE telegram_id = $1 LIMIT 1',
      [telegramId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: Number(row.telegram_id),
      username: row.username,
      first_name: row.first_name,
    };
  } catch {
    return null;
  }
}

export async function isUserBanned(telegramId: number): Promise<boolean> {
  const pool = getPool();
  if (!pool) return false;
  await ensureSchema();
  const res = await pool.query<{ is_banned: boolean }>(
    'SELECT is_banned FROM bot_users WHERE telegram_id = $1',
    [telegramId],
  );
  return Boolean(res.rows[0]?.is_banned);
}

export async function setUserBanned(
  telegramId: number,
  banned: boolean,
): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  await ensureSchema();
  await pool.query(
    `INSERT INTO bot_users (telegram_id, is_banned)
     VALUES ($1, $2)
     ON CONFLICT (telegram_id) DO UPDATE SET is_banned = EXCLUDED.is_banned`,
    [telegramId, banned],
  );
}

export async function getAllActiveUserIds(): Promise<number[]> {
  const pool = getPool();
  if (!pool) return [];
  await ensureSchema();
  const res = await pool.query<{ telegram_id: string }>(
    'SELECT telegram_id::text FROM bot_users WHERE is_banned = FALSE',
  );
  return res.rows.map((r) => Number(r.telegram_id)).filter((n) => Number.isFinite(n));
}

export async function logDeliveries(
  telegramUserId: number,
  postIds: number[],
  via: 'miniapp' | 'bot' | 'deeplink',
): Promise<void> {
  if (postIds.length === 0) return;
  const pool = getPool();
  if (!pool) {
    for (const id of postIds) {
      const post = previewPosts.find((p) => p.id === id);
      if (post) post.deliver_count += 1;
    }
    return;
  }
  try {
    await ensureSchema();
    await pool.query(
      `UPDATE posts SET deliver_count = deliver_count + 1 WHERE id = ANY($1::int[])`,
      [postIds],
    );
    await pool.query(
      `INSERT INTO deliveries (telegram_user_id, post_id, via)
       SELECT $1, unnest($2::int[]), $3`,
      [telegramUserId, postIds, via],
    );
  } catch (error) {
    console.error('Database logDeliveries failed:', error);
  }
}

export async function createBulkBatch(postIds: number[]): Promise<string> {
  const cleanIds = Array.from(
    new Set(postIds.filter((n) => Number.isInteger(n) && n > 0)),
  ).slice(0, 20);
  const token = crypto.randomBytes(9).toString('base64url');

  const pool = getPool();
  if (!pool) {
    previewBatches.set(token, {
      postIds: cleanIds,
      expiresAt: Date.now() + 24 * 3600_000,
    });
    return token;
  }

  await ensureSchema();
  await pool.query(
    `INSERT INTO bulk_batches (token, post_ids) VALUES ($1, $2::int[])`,
    [token, cleanIds],
  );
  return token;
}

export async function getBulkBatch(token: string): Promise<number[] | null> {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(token)) return null;
  const pool = getPool();
  if (!pool) {
    const entry = previewBatches.get(token);
    if (!entry || entry.expiresAt < Date.now()) return null;
    return entry.postIds;
  }
  await ensureSchema();
  const res = await pool.query<{ post_ids: number[] }>(
    `SELECT post_ids FROM bulk_batches WHERE token = $1 AND expires_at > NOW()`,
    [token],
  );
  return res.rows[0]?.post_ids || null;
}

export async function getSetting(key: string): Promise<string | null> {
  const pool = getPool();
  if (!pool) {
    return previewSettings.get(key) ?? null;
  }
  await ensureSchema();
  const res = await pool.query<{ value: string }>(
    'SELECT value FROM bot_settings WHERE key = $1',
    [key],
  );
  return res.rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const pool = getPool();
  if (!pool) {
    previewSettings.set(key, value);
    return;
  }
  await ensureSchema();
  await pool.query(
    `INSERT INTO bot_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value],
  );
}

export async function getConfiguredDbChannelId(): Promise<string | null> {
  const saved = await getSetting('db_channel_id');
  if (saved) return saved;
  const envId = (process.env.DB_CHANNEL_ID || 'none').trim();
  return /^-?\d+$/.test(envId) ? envId : null;
}

export async function getConfiguredSourceChannelId(): Promise<string | null> {
  const saved = await getSetting('source_channel_id');
  if (saved) return saved;
  const envId = (process.env.SOURCE_CHANNEL_ID || 'none').trim();
  return /^-?\d+$/.test(envId) ? envId : null;
}

export async function getConfiguredLogChannelId(): Promise<string | null> {
  const saved = await getSetting('log_channel_id');
  if (saved !== null) {
    const clean = saved.trim();
    if (!clean || clean.toLowerCase() === 'none' || clean.toLowerCase() === 'off') {
      return null;
    }
    return /^-?\d+$/.test(clean) ? clean : null;
  }
  const envId = (process.env.LOG_CHANNEL_ID || 'none').trim();
  return /^-?\d+$/.test(envId) ? envId : null;
}

export async function getConfiguredDeveloperApiKey(): Promise<string | null> {
  const saved = await getSetting('filenext_developer_key');
  if (saved !== null) {
    const clean = saved.trim();
    if (!clean || clean.toLowerCase() === 'none' || clean.toLowerCase() === 'off') {
      return null;
    }
    return clean;
  }
  const envKey = (process.env.FILENEXT_DEVELOPER_KEY || 'none').trim();
  if (!envKey || envKey.toLowerCase() === 'none' || envKey.toLowerCase() === 'off') {
    return null;
  }
  return envKey;
}

export async function isAutoIndexEnabled(): Promise<boolean> {
  const saved = await getSetting('auto_index');
  if (saved === null) return true;
  return saved === 'true';
}

export const DEFAULT_AUTO_DELETE_MINUTES = 10;

const previewScheduledDeletes: Array<{
  chatId: string;
  messageId: number;
  deleteAt: number;
}> = [];

export async function getAutoDeleteMinutes(): Promise<number> {
  const saved = await getSetting('auto_delete_minutes');
  if (saved === null) return DEFAULT_AUTO_DELETE_MINUTES;
  const parsed = Number.parseInt(saved, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_AUTO_DELETE_MINUTES;
  return Math.min(1440, parsed);
}

export async function scheduleMessagesForDeletion(
  chatId: number | string,
  messageIds: number[],
  delayMinutes: number,
): Promise<void> {
  const cleanIds = Array.from(
    new Set(messageIds.filter((id) => Number.isInteger(id) && id > 0)),
  );
  if (cleanIds.length === 0 || delayMinutes <= 0) return;

  const chatIdStr = String(chatId);
  const pool = getPool();
  if (!pool) {
    const deleteAt = Date.now() + delayMinutes * 60_000;
    for (const messageId of cleanIds) {
      previewScheduledDeletes.push({ chatId: chatIdStr, messageId, deleteAt });
    }
    return;
  }

  try {
    await ensureSchema();
    await pool.query(
      `INSERT INTO scheduled_deletes (chat_id, message_id, delete_at)
       SELECT $1::bigint, unnest($2::bigint[]), NOW() + ($3::int * INTERVAL '1 minute')
       ON CONFLICT (chat_id, message_id) DO UPDATE
       SET delete_at = EXCLUDED.delete_at`,
      [chatIdStr, cleanIds, delayMinutes],
    );
  } catch (error) {
    console.error('Database scheduleMessagesForDeletion failed:', error);
  }
}

export async function popDueScheduledDeletes(
  limit = 100,
): Promise<Array<{ chatId: string; messageId: number }>> {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
  const pool = getPool();
  if (!pool) {
    const now = Date.now();
    const due: Array<{ chatId: string; messageId: number }> = [];
    for (let i = previewScheduledDeletes.length - 1; i >= 0; i--) {
      if (previewScheduledDeletes[i].deleteAt <= now) {
        due.push({
          chatId: previewScheduledDeletes[i].chatId,
          messageId: previewScheduledDeletes[i].messageId,
        });
        previewScheduledDeletes.splice(i, 1);
      }
    }
    return due;
  }

  try {
    await ensureSchema();
    const res = await pool.query<{ chat_id: string; message_id: number }>(
      `DELETE FROM scheduled_deletes
       WHERE id IN (
         SELECT id
         FROM scheduled_deletes
         WHERE delete_at <= NOW()
         ORDER BY delete_at ASC
         LIMIT $1
       )
       RETURNING chat_id::text, message_id::int`,
      [safeLimit],
    );
    return res.rows.map((r) => ({ chatId: r.chat_id, messageId: r.message_id }));
  } catch (error) {
    console.error('Database popDueScheduledDeletes failed:', error);
    return [];
  }
}

export async function getStats(): Promise<BotStats> {
  const [dbChannelId, sourceChannelId, logChannelId, developerKey, autoIndex] = await Promise.all([
    getConfiguredDbChannelId(),
    getConfiguredSourceChannelId(),
    getConfiguredLogChannelId(),
    getConfiguredDeveloperApiKey(),
    isAutoIndexEnabled(),
  ]);

  const pool = getPool();
  if (!pool) {
    const topPosts = [...previewPosts]
      .sort((a, b) => b.deliver_count - a.deliver_count)
      .slice(0, 5)
      .map((p) => ({ id: p.id, title: p.title, deliverCount: p.deliver_count }));
    return {
      totalPosts: previewPosts.length,
      totalUsers: 0,
      bannedUsers: 0,
      totalDeliveries: previewPosts.reduce((sum, p) => sum + p.deliver_count, 0),
      deliveriesToday: 0,
      dbChannelId,
      sourceChannelId,
      logChannelId,
      developerKeyConfigured: Boolean(developerKey),
      connectedApiUsers: 0,
      convertedLinksCount: 0,
      autoIndex,
      topPosts,
    };
  }

  await ensureSchema();
  const [
    postsRes,
    usersRes,
    bannedRes,
    delivRes,
    todayRes,
    topRes,
    connectedUsersRes,
    convertedRes,
  ] = await Promise.all([
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM posts'),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM bot_users'),
    pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM bot_users WHERE is_banned = TRUE',
    ),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM deliveries'),
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM deliveries WHERE delivered_at >= NOW() - INTERVAL '24 hours'`,
    ),
    pool.query<{ id: number; title: string; deliver_count: number }>(
      'SELECT id, title, deliver_count FROM posts ORDER BY deliver_count DESC, id DESC LIMIT 5',
    ),
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM bot_users WHERE filenext_api_key IS NOT NULL AND filenext_api_key <> ''`,
    ),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM converted_links'),
  ]);

  return {
    totalPosts: Number.parseInt(postsRes.rows[0]?.count || '0', 10),
    totalUsers: Number.parseInt(usersRes.rows[0]?.count || '0', 10),
    bannedUsers: Number.parseInt(bannedRes.rows[0]?.count || '0', 10),
    totalDeliveries: Number.parseInt(delivRes.rows[0]?.count || '0', 10),
    deliveriesToday: Number.parseInt(todayRes.rows[0]?.count || '0', 10),
    dbChannelId,
    sourceChannelId,
    logChannelId,
    developerKeyConfigured: Boolean(developerKey),
    connectedApiUsers: Number.parseInt(connectedUsersRes.rows[0]?.count || '0', 10),
    convertedLinksCount: Number.parseInt(convertedRes.rows[0]?.count || '0', 10),
    autoIndex,
    topPosts: topRes.rows.map((r) => ({
      id: r.id,
      title: r.title,
      deliverCount: r.deliver_count,
    })),
  };
}

export async function listCategories(): Promise<DbCategoryRecord[]> {
  const pool = getPool();
  if (!pool) {
    return previewCategories.map((c) => ({
      ...c,
      post_count: previewPosts.filter(
        (p) =>
          p.category_id === c.id ||
          (c.source_chat_id && p.source_chat_id === c.source_chat_id),
      ).length,
    }));
  }

  await ensureSchema();
  const res = await pool.query<DbCategoryRecord>(
    `SELECT c.id::int,
            c.name,
            c.source_chat_id::text,
            COUNT(p.id)::int AS post_count,
            c.created_at
     FROM categories c
     LEFT JOIN posts p
       ON p.category_id = c.id
       OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND p.source_chat_id = c.source_chat_id)
     GROUP BY c.id
     ORDER BY c.name ASC`,
  );
  return res.rows;
}

export async function getCategoryById(id: number): Promise<DbCategoryRecord | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const pool = getPool();
  if (!pool) {
    const found = previewCategories.find((c) => c.id === id);
    if (!found) return null;
    return {
      ...found,
      post_count: previewPosts.filter(
        (p) =>
          p.category_id === found.id ||
          (found.source_chat_id && p.source_chat_id === found.source_chat_id),
      ).length,
    };
  }

  await ensureSchema();
  const res = await pool.query<DbCategoryRecord>(
    `SELECT c.id::int,
            c.name,
            c.source_chat_id::text,
            COUNT(p.id)::int AS post_count,
            c.created_at
     FROM categories c
     LEFT JOIN posts p
       ON p.category_id = c.id
       OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND p.source_chat_id = c.source_chat_id)
     WHERE c.id = $1
     GROUP BY c.id`,
    [id],
  );
  return res.rows[0] || null;
}

export async function findCategoryBySourceChatId(
  sourceChatId: string,
): Promise<DbCategoryRecord | null> {
  const cleanId = sourceChatId.trim();
  if (!/^-?\d+$/.test(cleanId)) return null;

  const pool = getPool();
  if (!pool) {
    return previewCategories.find((c) => c.source_chat_id === cleanId) || null;
  }

  await ensureSchema();
  const res = await pool.query<DbCategoryRecord>(
    `SELECT id::int, name, source_chat_id::text, 0::int AS post_count, created_at
     FROM categories
     WHERE source_chat_id = $1
     LIMIT 1`,
    [cleanId],
  );
  return res.rows[0] || null;
}

export async function createCategory(
  name: string,
  sourceChatId: string | null,
): Promise<{
  ok: boolean;
  category?: DbCategoryRecord;
  linkedPosts?: number;
  error?: string;
}> {
  const cleanName = name.trim().slice(0, 60);
  if (!cleanName) {
    return { ok: false, error: 'Category name cannot be empty.' };
  }
  const cleanChannel = sourceChatId && /^-?\d+$/.test(sourceChatId.trim())
    ? sourceChatId.trim()
    : null;

  const pool = getPool();
  if (!pool) {
    if (previewCategories.some((c) => c.name.toLowerCase() === cleanName.toLowerCase())) {
      return { ok: false, error: `Category "${cleanName}" already exists.` };
    }
    if (cleanChannel && previewCategories.some((c) => c.source_chat_id === cleanChannel)) {
      return { ok: false, error: 'That Source Channel is already assigned to another category.' };
    }
    const created: DbCategoryRecord = {
      id: (previewCategories[previewCategories.length - 1]?.id || 0) + 1,
      name: cleanName,
      source_chat_id: cleanChannel,
      post_count: 0,
      created_at: new Date().toISOString(),
    };
    previewCategories.push(created);
    return { ok: true, category: created, linkedPosts: 0 };
  }

  await ensureSchema();
  try {
    const res = await pool.query<DbCategoryRecord>(
      `INSERT INTO categories (name, source_chat_id)
       VALUES ($1, $2)
       RETURNING id::int, name, source_chat_id::text, 0::int AS post_count, created_at`,
      [cleanName, cleanChannel],
    );
    const created = res.rows[0];
    let linkedPosts = 0;

    if (cleanChannel) {
      const linkRes = await pool.query(
        'UPDATE posts SET category_id = $1 WHERE source_chat_id = $2',
        [created.id, cleanChannel],
      );
      linkedPosts = linkRes.rowCount || 0;
    }

    return {
      ok: true,
      category: { ...created, post_count: linkedPosts },
      linkedPosts,
    };
  } catch (err: unknown) {
    const pgErr = err as { code?: string; constraint?: string };
    if (pgErr?.code === '23505') {
      if (pgErr.constraint?.includes('source_chat_id')) {
        return {
          ok: false,
          error: 'That Source Channel is already assigned to another category.',
        };
      }
      return { ok: false, error: `A category named "${cleanName}" already exists.` };
    }
    throw err;
  }
}

export async function renameCategory(
  id: number,
  newName: string,
): Promise<{ ok: boolean; error?: string }> {
  const cleanName = newName.trim().slice(0, 60);
  if (!cleanName) {
    return { ok: false, error: 'Category name cannot be empty.' };
  }

  const pool = getPool();
  if (!pool) {
    const target = previewCategories.find((c) => c.id === id);
    if (!target) return { ok: false, error: 'Category not found.' };
    target.name = cleanName;
    return { ok: true };
  }

  await ensureSchema();
  try {
    const res = await pool.query('UPDATE categories SET name = $1 WHERE id = $2', [
      cleanName,
      id,
    ]);
    if ((res.rowCount || 0) === 0) {
      return { ok: false, error: 'Category not found.' };
    }
    return { ok: true };
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      return { ok: false, error: `A category named "${cleanName}" already exists.` };
    }
    throw err;
  }
}

export async function setCategorySourceChannel(
  id: number,
  sourceChatId: string,
): Promise<{ ok: boolean; linkedPosts?: number; error?: string }> {
  const cleanChannel = sourceChatId.trim();
  if (!/^-?\d+$/.test(cleanChannel)) {
    return { ok: false, error: 'Invalid numeric channel ID.' };
  }

  const pool = getPool();
  if (!pool) {
    const target = previewCategories.find((c) => c.id === id);
    if (!target) return { ok: false, error: 'Category not found.' };
    target.source_chat_id = cleanChannel;
    return { ok: true, linkedPosts: 0 };
  }

  await ensureSchema();
  try {
    const res = await pool.query(
      'UPDATE categories SET source_chat_id = $1 WHERE id = $2',
      [cleanChannel, id],
    );
    if ((res.rowCount || 0) === 0) {
      return { ok: false, error: 'Category not found.' };
    }
    const linkRes = await pool.query(
      'UPDATE posts SET category_id = $1 WHERE source_chat_id = $2',
      [id, cleanChannel],
    );
    return { ok: true, linkedPosts: linkRes.rowCount || 0 };
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      return {
        ok: false,
        error: 'That Source Channel is already assigned to another category.',
      };
    }
    throw err;
  }
}

export async function deleteCategory(
  id: number,
  deletePostsToo = false,
): Promise<{ deleted: boolean; deletedPosts: number }> {
  const pool = getPool();
  if (!pool) {
    const before = previewCategories.length;
    previewCategories = previewCategories.filter((c) => c.id !== id);
    let deletedPosts = 0;
    if (deletePostsToo) {
      const beforePosts = previewPosts.length;
      previewPosts = previewPosts.filter((p) => p.category_id !== id);
      deletedPosts = beforePosts - previewPosts.length;
    } else {
      previewPosts = previewPosts.map((p) =>
        p.category_id === id ? { ...p, category_id: null } : p,
      );
    }
    return { deleted: previewCategories.length < before, deletedPosts };
  }

  await ensureSchema();
  let deletedPosts = 0;
  if (deletePostsToo) {
    const delPostsRes = await pool.query(
      `DELETE FROM posts p
       WHERE p.category_id = $1
          OR EXISTS (
            SELECT 1 FROM categories c
            WHERE c.id = $1 AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id
          )`,
      [id],
    );
    deletedPosts = delPostsRes.rowCount || 0;
  }
  const res = await pool.query('DELETE FROM categories WHERE id = $1', [id]);
  return { deleted: (res.rowCount || 0) > 0, deletedPosts };
}

export async function isForceSubEnabled(): Promise<boolean> {
  const saved = await getSetting('force_sub_enabled');
  if (saved === null) return true; // Enabled automatically once channels are added
  return saved === 'true';
}

export async function listForceSubChannels(): Promise<DbForceSubChannel[]> {
  const pool = getPool();
  if (!pool) {
    return [...previewForceSubChannels];
  }
  await ensureSchema();
  const res = await pool.query<DbForceSubChannel>(
    `SELECT id::int, chat_id::text, title, invite_link, created_at
     FROM force_sub_channels
     ORDER BY id ASC`,
  );
  return res.rows;
}

export async function getForceSubChannelById(id: number): Promise<DbForceSubChannel | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const pool = getPool();
  if (!pool) {
    return previewForceSubChannels.find((c) => c.id === id) || null;
  }
  await ensureSchema();
  const res = await pool.query<DbForceSubChannel>(
    `SELECT id::int, chat_id::text, title, invite_link, created_at
     FROM force_sub_channels
     WHERE id = $1
     LIMIT 1`,
    [id],
  );
  return res.rows[0] || null;
}

export async function findForceSubChannelByChatId(
  chatId: string,
): Promise<DbForceSubChannel | null> {
  const cleanId = chatId.trim();
  if (!/^-?\d+$/.test(cleanId)) return null;
  const pool = getPool();
  if (!pool) {
    return previewForceSubChannels.find((c) => c.chat_id === cleanId) || null;
  }
  await ensureSchema();
  const res = await pool.query<DbForceSubChannel>(
    `SELECT id::int, chat_id::text, title, invite_link, created_at
     FROM force_sub_channels
     WHERE chat_id = $1
     LIMIT 1`,
    [cleanId],
  );
  return res.rows[0] || null;
}

export async function upsertForceSubChannel(input: {
  chatId: string;
  title: string;
  inviteLink: string | null;
}): Promise<DbForceSubChannel> {
  const cleanChatId = input.chatId.trim();
  const cleanTitle = (input.title || 'Channel').trim().slice(0, 120) || 'Channel';
  const cleanLink = input.inviteLink?.trim() || null;

  const pool = getPool();
  if (!pool) {
    const existing = previewForceSubChannels.find((c) => c.chat_id === cleanChatId);
    if (existing) {
      existing.title = cleanTitle;
      existing.invite_link = cleanLink;
      return existing;
    }
    const created: DbForceSubChannel = {
      id: (previewForceSubChannels[previewForceSubChannels.length - 1]?.id || 0) + 1,
      chat_id: cleanChatId,
      title: cleanTitle,
      invite_link: cleanLink,
      created_at: new Date().toISOString(),
    };
    previewForceSubChannels.push(created);
    return created;
  }

  await ensureSchema();
  const res = await pool.query<DbForceSubChannel>(
    `INSERT INTO force_sub_channels (chat_id, title, invite_link)
     VALUES ($1, $2, $3)
     ON CONFLICT (chat_id) DO UPDATE
     SET title = EXCLUDED.title,
         invite_link = COALESCE(EXCLUDED.invite_link, force_sub_channels.invite_link)
     RETURNING id::int, chat_id::text, title, invite_link, created_at`,
    [cleanChatId, cleanTitle, cleanLink],
  );
  return res.rows[0];
}

export async function updateForceSubInviteLink(
  id: number,
  inviteLink: string,
  title?: string,
): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  const pool = getPool();
  if (!pool) {
    const target = previewForceSubChannels.find((c) => c.id === id);
    if (!target) return false;
    target.invite_link = inviteLink;
    if (title) target.title = title.slice(0, 120);
    return true;
  }
  await ensureSchema();
  const res = title
    ? await pool.query(
        'UPDATE force_sub_channels SET invite_link = $1, title = $2 WHERE id = $3',
        [inviteLink, title.slice(0, 120), id],
      )
    : await pool.query('UPDATE force_sub_channels SET invite_link = $1 WHERE id = $2', [
        inviteLink,
        id,
      ]);
  return (res.rowCount || 0) > 0;
}

export async function deleteForceSubChannelById(id: number): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  const pool = getPool();
  if (!pool) {
    const before = previewForceSubChannels.length;
    previewForceSubChannels = previewForceSubChannels.filter((c) => c.id !== id);
    return previewForceSubChannels.length < before;
  }
  await ensureSchema();
  const res = await pool.query('DELETE FROM force_sub_channels WHERE id = $1', [id]);
  return (res.rowCount || 0) > 0;
}

export async function deleteForceSubChannelByChatId(chatId: string): Promise<boolean> {
  const cleanId = chatId.trim();
  if (!/^-?\d+$/.test(cleanId)) return false;
  const pool = getPool();
  if (!pool) {
    const before = previewForceSubChannels.length;
    previewForceSubChannels = previewForceSubChannels.filter((c) => c.chat_id !== cleanId);
    return previewForceSubChannels.length < before;
  }
  await ensureSchema();
  const res = await pool.query('DELETE FROM force_sub_channels WHERE chat_id = $1', [cleanId]);
  return (res.rowCount || 0) > 0;
}

export interface UserFilenextConfig {
  apiKey: string | null;
  userId: string | null;
  keyLabel: string | null;
  convertEnabled: boolean;
  connectedAt: string | null;
}

const previewUserFilenextConfigs = new Map<number, UserFilenextConfig>();
const previewConvertedLinks = new Map<
  string,
  { convertedUrl: string; convertedFileId: string | null; developerStatus: string | null }
>();

export async function getUserFilenextConfig(
  telegramId: number,
): Promise<UserFilenextConfig | null> {
  const pool = getPool();
  if (!pool) {
    return previewUserFilenextConfigs.get(telegramId) || null;
  }
  try {
    await ensureSchema();
    const res = await pool.query<{
      filenext_api_key: string | null;
      filenext_user_id: string | null;
      filenext_key_label: string | null;
      filenext_convert_enabled: boolean;
      filenext_connected_at: string | null;
    }>(
      `SELECT filenext_api_key, filenext_user_id, filenext_key_label,
              filenext_convert_enabled, filenext_connected_at
       FROM bot_users
       WHERE telegram_id = $1
       LIMIT 1`,
      [telegramId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      apiKey: row.filenext_api_key || null,
      userId: row.filenext_user_id || null,
      keyLabel: row.filenext_key_label || null,
      convertEnabled: row.filenext_convert_enabled !== false,
      connectedAt: row.filenext_connected_at || null,
    };
  } catch (err) {
    console.error('Database getUserFilenextConfig failed:', err);
    return null;
  }
}

export async function saveUserFilenextApiKey(
  telegramId: number,
  input: {
    apiKey: string;
    userId?: string | null;
    keyLabel?: string | null;
  },
): Promise<void> {
  const pool = getPool();
  if (!pool) {
    previewUserFilenextConfigs.set(telegramId, {
      apiKey: input.apiKey.trim(),
      userId: input.userId || null,
      keyLabel: input.keyLabel || null,
      convertEnabled: true,
      connectedAt: new Date().toISOString(),
    });
    return;
  }
  await ensureSchema();
  await pool.query(
    `INSERT INTO bot_users (
       telegram_id, filenext_api_key, filenext_user_id, filenext_key_label,
       filenext_convert_enabled, filenext_connected_at, last_active_at
     )
     VALUES ($1, $2, $3, $4, TRUE, NOW(), NOW())
     ON CONFLICT (telegram_id) DO UPDATE SET
       filenext_api_key = EXCLUDED.filenext_api_key,
       filenext_user_id = EXCLUDED.filenext_user_id,
       filenext_key_label = EXCLUDED.filenext_key_label,
       filenext_convert_enabled = TRUE,
       filenext_connected_at = NOW(),
       last_active_at = NOW()`,
    [telegramId, input.apiKey.trim(), input.userId || null, input.keyLabel || null],
  );
}

export async function setUserFilenextConvertEnabled(
  telegramId: number,
  enabled: boolean,
): Promise<void> {
  const pool = getPool();
  if (!pool) {
    const existing = previewUserFilenextConfigs.get(telegramId);
    if (existing) {
      existing.convertEnabled = enabled;
    }
    return;
  }
  await ensureSchema();
  await pool.query(
    `UPDATE bot_users SET filenext_convert_enabled = $2 WHERE telegram_id = $1`,
    [telegramId, enabled],
  );
}

export async function removeUserFilenextApiKey(telegramId: number): Promise<void> {
  const pool = getPool();
  if (!pool) {
    previewUserFilenextConfigs.delete(telegramId);
    return;
  }
  await ensureSchema();
  await pool.query(
    `UPDATE bot_users
     SET filenext_api_key = NULL,
         filenext_user_id = NULL,
         filenext_key_label = NULL,
         filenext_connected_at = NULL
     WHERE telegram_id = $1`,
    [telegramId],
  );
}

export async function getCachedConvertedLink(
  telegramUserId: number,
  sourceToken: string,
  userKeyHash: string,
): Promise<{
  convertedUrl: string;
  convertedFileId: string | null;
  developerStatus: string | null;
} | null> {
  const pool = getPool();
  if (!pool) {
    return previewConvertedLinks.get(`${telegramUserId}:${sourceToken}:${userKeyHash}`) || null;
  }
  try {
    await ensureSchema();
    const res = await pool.query<{
      converted_url: string;
      converted_file_id: string | null;
      developer_status: string | null;
    }>(
      `SELECT converted_url, converted_file_id, developer_status
       FROM converted_links
       WHERE telegram_user_id = $1
         AND source_token = $2
         AND user_key_hash = $3
       LIMIT 1`,
      [telegramUserId, sourceToken, userKeyHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      convertedUrl: row.converted_url,
      convertedFileId: row.converted_file_id,
      developerStatus: row.developer_status,
    };
  } catch {
    return null;
  }
}

export async function saveConvertedLink(input: {
  telegramUserId: number;
  postId?: number | null;
  sourceToken: string;
  userKeyHash: string;
  convertedUrl: string;
  convertedFileId?: string | null;
  developerStatus?: string | null;
}): Promise<void> {
  const pool = getPool();
  if (!pool) {
    previewConvertedLinks.set(
      `${input.telegramUserId}:${input.sourceToken}:${input.userKeyHash}`,
      {
        convertedUrl: input.convertedUrl,
        convertedFileId: input.convertedFileId || null,
        developerStatus: input.developerStatus || null,
      },
    );
    return;
  }
  try {
    await ensureSchema();
    await pool.query(
      `INSERT INTO converted_links (
         telegram_user_id, post_id, source_token, user_key_hash,
         converted_url, converted_file_id, developer_status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (telegram_user_id, source_token, user_key_hash) DO UPDATE SET
         post_id = COALESCE(EXCLUDED.post_id, converted_links.post_id),
         converted_url = EXCLUDED.converted_url,
         converted_file_id = EXCLUDED.converted_file_id,
         developer_status = EXCLUDED.developer_status`,
      [
        input.telegramUserId,
        input.postId ?? null,
        input.sourceToken,
        input.userKeyHash,
        input.convertedUrl,
        input.convertedFileId ?? null,
        input.developerStatus ?? null,
      ],
    );
  } catch (err) {
    console.error('Database saveConvertedLink failed:', err);
  }
}

export async function updatePostFilenextFileId(
  postId: number,
  fileId: string,
): Promise<void> {
  if (!Number.isInteger(postId) || postId <= 0 || !fileId.trim()) return;
  const pool = getPool();
  if (!pool) {
    const found = previewPosts.find((p) => p.id === postId);
    if (found) found.filenext_file_id = fileId.trim();
    return;
  }
  try {
    await ensureSchema();
    await pool.query('UPDATE posts SET filenext_file_id = $1 WHERE id = $2', [
      fileId.trim(),
      postId,
    ]);
  } catch {
    // Non-critical cache write
  }
}

export async function findPostByShareToken(token: string): Promise<DbPostRecord | null> {
  const clean = token.trim();
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(clean)) return null;
  const pattern = `%/s/${clean}%`;
  const pool = getPool();
  if (!pool) {
    return (
      previewPosts.find(
        (p) =>
          p.video_link?.includes(`/s/${clean}`) || p.caption?.includes(`/s/${clean}`),
      ) || null
    );
  }
  try {
    await ensureSchema();
    const res = await pool.query<DbPostRecord>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id::text, source_message_id::int, db_chat_id::text,
              db_message_id::int, deliver_count, created_at
       FROM posts
       WHERE video_link LIKE $1 OR caption LIKE $1
       ORDER BY id DESC
       LIMIT 1`,
      [pattern],
    );
    return res.rows[0] || null;
  } catch {
    return null;
  }
}

export async function getUserConversionCount(telegramUserId: number): Promise<number> {
  const pool = getPool();
  if (!pool) return 0;
  try {
    await ensureSchema();
    const res = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM converted_links WHERE telegram_user_id = $1',
      [telegramUserId],
    );
    return Number.parseInt(res.rows[0]?.count || '0', 10);
  } catch {
    return 0;
  }
}

export async function getFilenextConversionStats(): Promise<{
  connectedUsers: number;
  totalConvertedLinks: number;
  convertedToday: number;
}> {
  const pool = getPool();
  if (!pool) {
    return {
      connectedUsers: previewUserFilenextConfigs.size,
      totalConvertedLinks: previewConvertedLinks.size,
      convertedToday: 0,
    };
  }
  try {
    await ensureSchema();
    const [usersRes, totalRes, todayRes] = await Promise.all([
      pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM bot_users WHERE filenext_api_key IS NOT NULL AND filenext_api_key <> ''`,
      ),
      pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM converted_links'),
      pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM converted_links WHERE created_at >= NOW() - INTERVAL '24 hours'`,
      ),
    ]);
    return {
      connectedUsers: Number.parseInt(usersRes.rows[0]?.count || '0', 10),
      totalConvertedLinks: Number.parseInt(totalRes.rows[0]?.count || '0', 10),
      convertedToday: Number.parseInt(todayRes.rows[0]?.count || '0', 10),
    };
  } catch {
    return { connectedUsers: 0, totalConvertedLinks: 0, convertedToday: 0 };
  }
}

// ============================================================================
// User Personal Delivery Channels (Default & Per-Category)
// ============================================================================

export interface UserDeliveryChannelRecord {
  id: number;
  telegramUserId: number;
  categoryId: number | null;
  channelChatId: string;
  channelTitle: string;
  updatedAt: string;
}

export interface UserDeliveryChannelSettings {
  enabled: boolean;
  defaultChannel: UserDeliveryChannelRecord | null;
  byCategoryId: Map<number, UserDeliveryChannelRecord>;
  channels: UserDeliveryChannelRecord[];
}

const previewUserDeliveryChannels = new Map<string, UserDeliveryChannelRecord>();
const previewUserDeliveryEnabled = new Map<number, boolean>();
let previewUserDeliveryChannelSeq = 1;

function previewDeliveryChannelKey(telegramUserId: number, categoryId: number | null): string {
  return `${telegramUserId}:${categoryId === null ? 'default' : categoryId}`;
}

export async function getUserDeliveryChannelSettings(
  telegramUserId: number,
): Promise<UserDeliveryChannelSettings> {
  const pool = getPool();
  if (!pool) {
    const enabled = previewUserDeliveryEnabled.get(telegramUserId) ?? true;
    const channels: UserDeliveryChannelRecord[] = [];
    let defaultChannel: UserDeliveryChannelRecord | null = null;
    const byCategoryId = new Map<number, UserDeliveryChannelRecord>();

    for (const item of previewUserDeliveryChannels.values()) {
      if (item.telegramUserId !== telegramUserId) continue;
      channels.push(item);
      if (item.categoryId === null) {
        defaultChannel = item;
      } else {
        byCategoryId.set(item.categoryId, item);
      }
    }
    return { enabled, defaultChannel, byCategoryId, channels };
  }

  try {
    await ensureSchema();
    const [userRes, channelsRes] = await Promise.all([
      pool.query<{ delivery_to_channel_enabled: boolean }>(
        `SELECT COALESCE(delivery_to_channel_enabled, TRUE) AS delivery_to_channel_enabled
         FROM bot_users
         WHERE telegram_id = $1
         LIMIT 1`,
        [telegramUserId],
      ),
      pool.query<{
        id: number;
        telegram_user_id: string;
        category_id: number | null;
        channel_chat_id: string;
        channel_title: string;
        updated_at: Date | string;
      }>(
        `SELECT id, telegram_user_id::text, category_id, channel_chat_id::text, channel_title, updated_at
         FROM user_delivery_channels
         WHERE telegram_user_id = $1
         ORDER BY category_id NULLS FIRST, id ASC`,
        [telegramUserId],
      ),
    ]);

    const enabled = userRes.rows[0]?.delivery_to_channel_enabled !== false;
    let defaultChannel: UserDeliveryChannelRecord | null = null;
    const byCategoryId = new Map<number, UserDeliveryChannelRecord>();
    const channels: UserDeliveryChannelRecord[] = [];

    for (const row of channelsRes.rows) {
      const record: UserDeliveryChannelRecord = {
        id: Number(row.id),
        telegramUserId: Number(row.telegram_user_id),
        categoryId: row.category_id === null ? null : Number(row.category_id),
        channelChatId: String(row.channel_chat_id),
        channelTitle: row.channel_title || 'My Channel',
        updatedAt:
          typeof row.updated_at === 'string'
            ? row.updated_at
            : new Date(row.updated_at).toISOString(),
      };
      channels.push(record);
      if (record.categoryId === null) {
        defaultChannel = record;
      } else {
        byCategoryId.set(record.categoryId, record);
      }
    }

    return { enabled, defaultChannel, byCategoryId, channels };
  } catch (err) {
    console.warn('getUserDeliveryChannelSettings warning:', err);
    return {
      enabled: true,
      defaultChannel: null,
      byCategoryId: new Map(),
      channels: [],
    };
  }
}

export async function setUserDeliveryChannel(params: {
  telegramUserId: number;
  categoryId: number | null;
  channelChatId: string;
  channelTitle: string;
}): Promise<UserDeliveryChannelRecord> {
  const cleanTitle = (params.channelTitle || 'My Channel').trim().slice(0, 120) || 'My Channel';
  const pool = getPool();

  if (!pool) {
    const key = previewDeliveryChannelKey(params.telegramUserId, params.categoryId);
    const existing = previewUserDeliveryChannels.get(key);
    const record: UserDeliveryChannelRecord = {
      id: existing?.id ?? previewUserDeliveryChannelSeq++,
      telegramUserId: params.telegramUserId,
      categoryId: params.categoryId,
      channelChatId: params.channelChatId,
      channelTitle: cleanTitle,
      updatedAt: new Date().toISOString(),
    };
    previewUserDeliveryChannels.set(key, record);
    return record;
  }

  await ensureSchema();
  const sql =
    params.categoryId === null
      ? `INSERT INTO user_delivery_channels (telegram_user_id, category_id, channel_chat_id, channel_title, updated_at)
         VALUES ($1, NULL, $2, $3, NOW())
         ON CONFLICT (telegram_user_id) WHERE category_id IS NULL
         DO UPDATE SET
           channel_chat_id = EXCLUDED.channel_chat_id,
           channel_title = EXCLUDED.channel_title,
           updated_at = NOW()
         RETURNING id, telegram_user_id::text, category_id, channel_chat_id::text, channel_title, updated_at`
      : `INSERT INTO user_delivery_channels (telegram_user_id, category_id, channel_chat_id, channel_title, updated_at)
         VALUES ($1, $4, $2, $3, NOW())
         ON CONFLICT (telegram_user_id, category_id) WHERE category_id IS NOT NULL
         DO UPDATE SET
           channel_chat_id = EXCLUDED.channel_chat_id,
           channel_title = EXCLUDED.channel_title,
           updated_at = NOW()
         RETURNING id, telegram_user_id::text, category_id, channel_chat_id::text, channel_title, updated_at`;

  const values =
    params.categoryId === null
      ? [params.telegramUserId, params.channelChatId, cleanTitle]
      : [params.telegramUserId, params.channelChatId, cleanTitle, params.categoryId];

  const res = await pool.query<{
    id: number;
    telegram_user_id: string;
    category_id: number | null;
    channel_chat_id: string;
    channel_title: string;
    updated_at: Date | string;
  }>(sql, values);

  const row = res.rows[0];
  return {
    id: Number(row.id),
    telegramUserId: Number(row.telegram_user_id),
    categoryId: row.category_id === null ? null : Number(row.category_id),
    channelChatId: String(row.channel_chat_id),
    channelTitle: row.channel_title || cleanTitle,
    updatedAt:
      typeof row.updated_at === 'string'
        ? row.updated_at
        : new Date(row.updated_at).toISOString(),
  };
}

export async function removeUserDeliveryChannel(
  telegramUserId: number,
  categoryId: number | null,
): Promise<boolean> {
  const pool = getPool();
  if (!pool) {
    return previewUserDeliveryChannels.delete(
      previewDeliveryChannelKey(telegramUserId, categoryId),
    );
  }
  await ensureSchema();
  const res =
    categoryId === null
      ? await pool.query(
          `DELETE FROM user_delivery_channels
           WHERE telegram_user_id = $1 AND category_id IS NULL`,
          [telegramUserId],
        )
      : await pool.query(
          `DELETE FROM user_delivery_channels
           WHERE telegram_user_id = $1 AND category_id = $2`,
          [telegramUserId, categoryId],
        );
  return (res.rowCount || 0) > 0;
}

export async function clearAllUserDeliveryChannels(telegramUserId: number): Promise<number> {
  const pool = getPool();
  if (!pool) {
    let removed = 0;
    for (const [k, item] of previewUserDeliveryChannels.entries()) {
      if (item.telegramUserId === telegramUserId) {
        previewUserDeliveryChannels.delete(k);
        removed += 1;
      }
    }
    return removed;
  }
  await ensureSchema();
  const res = await pool.query(
    'DELETE FROM user_delivery_channels WHERE telegram_user_id = $1',
    [telegramUserId],
  );
  return res.rowCount || 0;
}

export async function setUserDeliveryChannelEnabled(
  telegramUserId: number,
  enabled: boolean,
): Promise<boolean> {
  const pool = getPool();
  if (!pool) {
    previewUserDeliveryEnabled.set(telegramUserId, enabled);
    return true;
  }
  await ensureSchema();
  await pool.query(
    `INSERT INTO bot_users (telegram_id, delivery_to_channel_enabled, last_active_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (telegram_id) DO UPDATE SET
       delivery_to_channel_enabled = EXCLUDED.delivery_to_channel_enabled,
       last_active_at = NOW()`,
    [telegramUserId, enabled],
  );
  return true;
}
