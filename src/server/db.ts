import crypto from 'node:crypto';
import { Pool } from 'pg';
import type { BotStats, CatalogPost, DbPostRecord } from '../shared/types.ts';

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
          deliver_count INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (source_chat_id, source_message_id),
          UNIQUE (db_chat_id, db_message_id)
        );

        CREATE INDEX IF NOT EXISTS idx_posts_title_lower ON posts (LOWER(title));
        CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC, id DESC);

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
      `);
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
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
    createdAt:
      typeof row.created_at === 'string'
        ? row.created_at
        : new Date(row.created_at).toISOString(),
  };
}

export async function listPosts(params: {
  query?: string;
  page?: number;
  limit?: number;
}): Promise<{ items: DbPostRecord[]; total: number; page: number; limit: number }> {
  const page = Math.max(1, Math.floor(params.page || 1));
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit || 24)));
  const offset = (page - 1) * limit;
  const trimmed = (params.query || '').trim();

  const pool = getPool();
  if (!pool) {
    const filtered = trimmed
      ? previewPosts.filter(
          (p) =>
            p.title.toLowerCase().includes(trimmed.toLowerCase()) ||
            p.caption.toLowerCase().includes(trimmed.toLowerCase()),
        )
      : previewPosts;
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      page,
      limit,
    };
  }

  try {
    await ensureSchema();
    if (trimmed) {
      const pattern = `%${trimmed.replace(/[%_\\]/g, '\\$&')}%`;
      const [countRes, rowsRes] = await Promise.all([
        pool.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM posts
           WHERE title ILIKE $1 ESCAPE '\\' OR caption ILIKE $1 ESCAPE '\\'`,
          [pattern],
        ),
        pool.query<DbPostRecord>(
          `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
                  source_chat_id::text, source_message_id::int, db_chat_id::text,
                  db_message_id::int, deliver_count, created_at
           FROM posts
           WHERE title ILIKE $1 ESCAPE '\\' OR caption ILIKE $1 ESCAPE '\\'
           ORDER BY id DESC
           LIMIT $2 OFFSET $3`,
          [pattern, limit, offset],
        ),
      ]);
      return {
        items: rowsRes.rows,
        total: Number.parseInt(countRes.rows[0]?.count || '0', 10),
        page,
        limit,
      };
    }

    const [countRes, rowsRes] = await Promise.all([
      pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM posts'),
      pool.query<DbPostRecord>(
        `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
                source_chat_id::text, source_message_id::int, db_chat_id::text,
                db_message_id::int, deliver_count, created_at
         FROM posts
         ORDER BY id DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset],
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
              source_chat_id::text, source_message_id::int, db_chat_id::text,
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
              source_chat_id::text, source_message_id::int, db_chat_id::text,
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
      deliver_count: 0,
      created_at: new Date().toISOString(),
    };
    previewPosts = [created, ...previewPosts];
    return { record: created, inserted: true };
  }

  try {
    await ensureSchema();
    const res = await pool.query<DbPostRecord>(
      `INSERT INTO posts (
         title, caption, thumbnail_file_id, thumbnail_url, video_link,
         source_chat_id, source_message_id, db_chat_id, db_message_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT DO NOTHING
       RETURNING id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
                 source_chat_id::text, source_message_id::int, db_chat_id::text,
                 db_message_id::int, deliver_count, created_at`,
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
}): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  try {
    await ensureSchema();
    await pool.query(
      `INSERT INTO bot_users (telegram_id, username, first_name, last_active_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (telegram_id) DO UPDATE
       SET username = EXCLUDED.username,
           first_name = EXCLUDED.first_name,
           last_active_at = NOW()`,
      [user.id, user.username || null, user.first_name || null],
    );
  } catch (error) {
    console.error('Database upsertBotUser failed:', error);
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
  const [dbChannelId, sourceChannelId, autoIndex] = await Promise.all([
    getConfiguredDbChannelId(),
    getConfiguredSourceChannelId(),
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
      autoIndex,
      topPosts,
    };
  }

  await ensureSchema();
  const [postsRes, usersRes, bannedRes, delivRes, todayRes, topRes] = await Promise.all([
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
  ]);

  return {
    totalPosts: Number.parseInt(postsRes.rows[0]?.count || '0', 10),
    totalUsers: Number.parseInt(usersRes.rows[0]?.count || '0', 10),
    bannedUsers: Number.parseInt(bannedRes.rows[0]?.count || '0', 10),
    totalDeliveries: Number.parseInt(delivRes.rows[0]?.count || '0', 10),
    deliveriesToday: Number.parseInt(todayRes.rows[0]?.count || '0', 10),
    dbChannelId,
    sourceChannelId,
    autoIndex,
    topPosts: topRes.rows.map((r) => ({
      id: r.id,
      title: r.title,
      deliverCount: r.deliver_count,
    })),
  };
}
