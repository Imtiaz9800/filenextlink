import crypto from 'node:crypto';
import { d1ExecBatch, d1Query, hasD1Database } from './d1.ts';
import type {
  BotStats,
  CatalogCategory,
  CatalogPost,
  DbCategoryRecord,
  DbForceSubChannel,
  DbPostRecord,
} from '../shared/types.ts';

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

export function hasDatabase(): boolean {
  return hasD1Database();
}

export { hasD1Database };

const D1_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    source_chat_id TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TABLE IF NOT EXISTS posts (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_posts_title_lower ON posts (LOWER(title))`,
  `CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_posts_category_id ON posts (category_id)`,
  `CREATE INDEX IF NOT EXISTS idx_posts_source_chat_id ON posts (source_chat_id)`,
  `CREATE TABLE IF NOT EXISTS bot_users (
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
  )`,
  `CREATE TABLE IF NOT EXISTS deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_user_id INTEGER NOT NULL,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    via TEXT NOT NULL DEFAULT 'miniapp',
    delivered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_deliveries_delivered_at ON deliveries (delivered_at DESC)`,
  `CREATE TABLE IF NOT EXISTS bulk_batches (
    token TEXT PRIMARY KEY,
    post_ids TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TABLE IF NOT EXISTS scheduled_deletes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    delete_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (chat_id, message_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scheduled_deletes_due ON scheduled_deletes (delete_at)`,
  `CREATE TABLE IF NOT EXISTS force_sub_channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT 'Channel',
    invite_link TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TABLE IF NOT EXISTS converted_links (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_converted_links_user ON converted_links (telegram_user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS user_delivery_channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_user_id INTEGER NOT NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
    channel_chat_id TEXT NOT NULL,
    channel_title TEXT NOT NULL DEFAULT 'My Channel',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_delivery_channels_default ON user_delivery_channels (telegram_user_id) WHERE category_id IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_delivery_channels_category ON user_delivery_channels (telegram_user_id, category_id) WHERE category_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_user_delivery_channels_user ON user_delivery_channels (telegram_user_id)`,
];

function normalizePostRow(row: Record<string, unknown>): DbPostRecord {
  return {
    id: Number(row.id),
    title: String(row.title ?? ''),
    caption: String(row.caption ?? ''),
    thumbnail_file_id: row.thumbnail_file_id ? String(row.thumbnail_file_id) : null,
    thumbnail_url: row.thumbnail_url ? String(row.thumbnail_url) : null,
    video_link: row.video_link ? String(row.video_link) : null,
    filenext_file_id: row.filenext_file_id ? String(row.filenext_file_id) : null,
    source_chat_id:
      row.source_chat_id !== null && row.source_chat_id !== undefined
        ? String(row.source_chat_id)
        : null,
    source_message_id:
      row.source_message_id !== null && row.source_message_id !== undefined
        ? Number(row.source_message_id)
        : null,
    db_chat_id: String(row.db_chat_id ?? ''),
    db_message_id: Number(row.db_message_id ?? 0),
    category_id:
      row.category_id !== null && row.category_id !== undefined
        ? Number(row.category_id)
        : null,
    category_name: row.category_name ? String(row.category_name) : null,
    deliver_count: Number(row.deliver_count ?? 0),
    created_at:
      typeof row.created_at === 'string'
        ? row.created_at
        : row.created_at
          ? new Date(String(row.created_at)).toISOString()
          : new Date().toISOString(),
  };
}

function normalizeCategoryRow(row: Record<string, unknown>): DbCategoryRecord {
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    source_chat_id:
      row.source_chat_id !== null && row.source_chat_id !== undefined
        ? String(row.source_chat_id)
        : null,
    post_count: Number(row.post_count ?? 0),
    created_at:
      typeof row.created_at === 'string'
        ? row.created_at
        : new Date().toISOString(),
  };
}

function normalizeForceSubRow(row: Record<string, unknown>): DbForceSubChannel {
  return {
    id: Number(row.id),
    chat_id: String(row.chat_id ?? ''),
    title: String(row.title ?? 'Channel'),
    invite_link: row.invite_link ? String(row.invite_link) : null,
    created_at:
      typeof row.created_at === 'string'
        ? row.created_at
        : new Date().toISOString(),
  };
}

function isUniqueConstraintError(err: unknown): { isUnique: boolean; message: string } {
  const message = err instanceof Error ? err.message : String(err || '');
  return {
    isUnique: message.toLowerCase().includes('unique constraint'),
    message: message.toLowerCase(),
  };
}

export async function ensureSchema(): Promise<void> {
  if (!hasD1Database()) return;
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await d1ExecBatch(D1_SCHEMA_STATEMENTS);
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

  if (!hasD1Database()) {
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
      const lower = trimmed.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(lower) || p.caption.toLowerCase().includes(lower),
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
      values.push(categoryId, categoryId);
      conditions.push(
        `(p.category_id = ? OR EXISTS (SELECT 1 FROM categories fc WHERE fc.id = ? AND fc.source_chat_id IS NOT NULL AND fc.source_chat_id = p.source_chat_id))`,
      );
    }

    if (trimmed) {
      const pattern = `%${trimmed.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`;
      values.push(pattern, pattern);
      conditions.push(
        `(LOWER(p.title) LIKE ? ESCAPE '\\' OR LOWER(p.caption) LIKE ? ESCAPE '\\')`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRes, rowsRes] = await Promise.all([
      d1Query<{ total: number }>(
        `SELECT COUNT(*) AS total FROM posts p ${whereClause}`,
        values,
      ),
      d1Query<Record<string, unknown>>(
        `SELECT p.id, p.title, p.caption, p.thumbnail_file_id, p.thumbnail_url, p.video_link,
                p.filenext_file_id, p.source_chat_id, p.source_message_id, p.db_chat_id,
                p.db_message_id,
                COALESCE(p.category_id, c.id) AS category_id,
                c.name AS category_name,
                p.deliver_count, p.created_at
         FROM posts p
         LEFT JOIN categories c
           ON c.id = p.category_id
           OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id)
         ${whereClause}
         ORDER BY p.id DESC
         LIMIT ? OFFSET ?`,
        [...values, limit, offset],
      ),
    ]);

    return {
      items: rowsRes.results.map(normalizePostRow),
      total: Number(countRes.results[0]?.total || 0),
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
  if (!hasD1Database()) {
    return previewPosts.find((p) => p.id === id) || null;
  }
  try {
    await ensureSchema();
    const res = await d1Query<Record<string, unknown>>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id, source_message_id,
              db_chat_id, db_message_id, deliver_count, created_at
       FROM posts
       WHERE id = ?
       LIMIT 1`,
      [id],
    );
    return res.results[0] ? normalizePostRow(res.results[0]) : null;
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

  if (!hasD1Database()) {
    const map = new Map(previewPosts.map((p) => [p.id, p]));
    return uniqueValidIds.map((id) => map.get(id)).filter(Boolean) as DbPostRecord[];
  }

  try {
    await ensureSchema();
    const placeholders = uniqueValidIds.map(() => '?').join(', ');
    const res = await d1Query<Record<string, unknown>>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id, source_message_id,
              db_chat_id, db_message_id, deliver_count, created_at
       FROM posts
       WHERE id IN (${placeholders})`,
      uniqueValidIds,
    );
    const map = new Map(res.results.map((r) => {
      const normalized = normalizePostRow(r);
      return [normalized.id, normalized] as const;
    }));
    return uniqueValidIds.map((id) => map.get(id)).filter(Boolean) as DbPostRecord[];
  } catch (error) {
    console.error('Database getPostsByIds failed:', error);
    throw new Error('Failed to load selected posts.', { cause: error });
  }
}

export async function getRandomPosts(limit = 10): Promise<DbPostRecord[]> {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(limit || 10)));

  if (!hasD1Database()) {
    const shuffled = [...previewPosts];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, safeLimit);
  }

  try {
    await ensureSchema();
    const res = await d1Query<Record<string, unknown>>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id, source_message_id,
              db_chat_id, db_message_id, deliver_count, created_at
       FROM posts
       ORDER BY RANDOM()
       LIMIT ?`,
      [safeLimit],
    );
    return res.results.map(normalizePostRow);
  } catch (error) {
    console.error('Database getRandomPosts failed:', error);
    throw new Error('Failed to load random posts.', { cause: error });
  }
}

export async function findPostByChannelMessage(
  chatId: string,
  messageId: number,
): Promise<DbPostRecord | null> {
  if (!/^-?\d+$/.test(chatId) || !Number.isInteger(messageId) || messageId <= 0) {
    return null;
  }
  if (!hasD1Database()) {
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
    const res = await d1Query<Record<string, unknown>>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id, source_message_id,
              db_chat_id, db_message_id, deliver_count, created_at
       FROM posts
       WHERE (source_chat_id = ? AND source_message_id = ?)
          OR (db_chat_id = ? AND db_message_id = ?)
       LIMIT 1`,
      [chatId, messageId, chatId, messageId],
    );
    return res.results[0] ? normalizePostRow(res.results[0]) : null;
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
  if (!hasD1Database()) {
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
      const catRes = await d1Query<{ id: number }>(
        'SELECT id FROM categories WHERE source_chat_id = ? LIMIT 1',
        [input.sourceChatId],
      );
      resolvedCategoryId = catRes.results[0]?.id ? Number(catRes.results[0].id) : null;
    }

    const res = await d1Query<Record<string, unknown>>(
      `INSERT OR IGNORE INTO posts (
         title, caption, thumbnail_file_id, thumbnail_url, video_link,
         source_chat_id, source_message_id, db_chat_id, db_message_id, category_id
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
                 filenext_file_id, source_chat_id, source_message_id, db_chat_id,
                 db_message_id, category_id, deliver_count, created_at`,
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
    if (res.results[0]) {
      return { record: normalizePostRow(res.results[0]), inserted: true };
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
  if (!hasD1Database()) {
    return previewPosts.some(
      (p) => p.source_chat_id === sourceChatId && p.source_message_id === sourceMessageId,
    );
  }
  await ensureSchema();
  const res = await d1Query<{ found: number }>(
    'SELECT 1 AS found FROM posts WHERE source_chat_id = ? AND source_message_id = ? LIMIT 1',
    [sourceChatId, sourceMessageId],
  );
  return res.results.length > 0;
}

export async function getHighestSourceMessageId(sourceChatId: string): Promise<number> {
  if (!hasD1Database()) {
    const matches = previewPosts
      .filter((p) => p.source_chat_id === sourceChatId && p.source_message_id)
      .map((p) => p.source_message_id || 0);
    return matches.length ? Math.max(...matches) : 0;
  }
  await ensureSchema();
  const res = await d1Query<{ max_id: number | null }>(
    'SELECT MAX(source_message_id) AS max_id FROM posts WHERE source_chat_id = ?',
    [sourceChatId],
  );
  return Number(res.results[0]?.max_id || 0);
}

export async function deletePostById(id: number): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  if (!hasD1Database()) {
    const before = previewPosts.length;
    previewPosts = previewPosts.filter((p) => p.id !== id);
    return previewPosts.length < before;
  }
  await ensureSchema();
  const res = await d1Query('DELETE FROM posts WHERE id = ?', [id]);
  return Number(res.meta.changes || 0) > 0;
}

export async function updatePostTitle(id: number, title: string): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0 || !title.trim()) return false;
  if (!hasD1Database()) {
    const target = previewPosts.find((p) => p.id === id);
    if (!target) return false;
    target.title = title.trim();
    return true;
  }
  await ensureSchema();
  const res = await d1Query('UPDATE posts SET title = ? WHERE id = ?', [
    title.trim(),
    id,
  ]);
  return Number(res.meta.changes || 0) > 0;
}

export async function reparseAllPostTitles(
  titleExtractor: (caption: string, fallbackId: number) => string,
): Promise<{ total: number; updated: number }> {
  if (!hasD1Database()) {
    return { total: previewPosts.length, updated: 0 };
  }

  await ensureSchema();
  const res = await d1Query<{
    id: number;
    title: string;
    caption: string;
    source_message_id: number | null;
  }>('SELECT id, title, caption, source_message_id FROM posts');

  const updates: Array<{ id: number; title: string }> = [];
  for (const row of res.results) {
    if (!row.caption) continue;
    const nextTitle = titleExtractor(row.caption, Number(row.source_message_id || row.id));
    if (nextTitle && nextTitle !== row.title) {
      updates.push({ id: Number(row.id), title: nextTitle });
    }
  }

  const chunkSize = 10;
  for (let i = 0; i < updates.length; i += chunkSize) {
    const slice = updates.slice(i, i + chunkSize);
    await Promise.all(
      slice.map((u) => d1Query('UPDATE posts SET title = ? WHERE id = ?', [u.title, u.id])),
    );
  }

  return { total: res.results.length, updated: updates.length };
}

export async function clearAllPosts(): Promise<number> {
  if (!hasD1Database()) {
    const count = previewPosts.length;
    previewPosts = [];
    return count;
  }
  await ensureSchema();
  const res = await d1Query('DELETE FROM posts');
  return Number(res.meta.changes || 0);
}

export async function upsertBotUser(user: {
  id: number;
  username?: string;
  first_name?: string;
}): Promise<{ isNew: boolean }> {
  if (!hasD1Database()) return { isNew: false };
  try {
    await ensureSchema();
    const nowIso = new Date().toISOString();
    const insRes = await d1Query(
      `INSERT OR IGNORE INTO bot_users (telegram_id, username, first_name, first_seen_at, last_active_at)
       VALUES (?, ?, ?, ?, ?)`,
      [user.id, user.username || null, user.first_name || null, nowIso, nowIso],
    );
    const isNew = Number(insRes.meta.changes || 0) > 0;
    if (!isNew) {
      await d1Query(
        `UPDATE bot_users
         SET username = COALESCE(?, username),
             first_name = COALESCE(?, first_name),
             last_active_at = ?
         WHERE telegram_id = ?`,
        [user.username || null, user.first_name || null, nowIso, user.id],
      );
    }
    return { isNew };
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
  if (!hasD1Database()) return null;
  try {
    await ensureSchema();
    const res = await d1Query<{
      telegram_id: number;
      username: string | null;
      first_name: string | null;
    }>(
      'SELECT telegram_id, username, first_name FROM bot_users WHERE telegram_id = ? LIMIT 1',
      [telegramId],
    );
    const row = res.results[0];
    if (!row) return null;
    return {
      id: Number(row.telegram_id),
      username: row.username || null,
      first_name: row.first_name || null,
    };
  } catch {
    return null;
  }
}

export async function isUserBanned(telegramId: number): Promise<boolean> {
  if (!hasD1Database()) return false;
  await ensureSchema();
  const res = await d1Query<{ is_banned: number }>(
    'SELECT is_banned FROM bot_users WHERE telegram_id = ? LIMIT 1',
    [telegramId],
  );
  return Boolean(Number(res.results[0]?.is_banned || 0));
}

export async function setUserBanned(
  telegramId: number,
  banned: boolean,
): Promise<void> {
  if (!hasD1Database()) return;
  await ensureSchema();
  await d1Query(
    `INSERT INTO bot_users (telegram_id, is_banned)
     VALUES (?, ?)
     ON CONFLICT (telegram_id) DO UPDATE SET is_banned = excluded.is_banned`,
    [telegramId, banned ? 1 : 0],
  );
}

export async function getAllActiveUserIds(): Promise<number[]> {
  if (!hasD1Database()) return [];
  await ensureSchema();
  const res = await d1Query<{ telegram_id: number }>(
    'SELECT telegram_id FROM bot_users WHERE is_banned = 0',
  );
  return res.results
    .map((r) => Number(r.telegram_id))
    .filter((n) => Number.isFinite(n) && n > 0);
}

export async function logDeliveries(
  telegramUserId: number,
  postIds: number[],
  via: 'miniapp' | 'bot' | 'deeplink',
): Promise<void> {
  const cleanIds = Array.from(
    new Set(postIds.filter((n) => Number.isInteger(n) && n > 0)),
  );
  if (cleanIds.length === 0) return;

  if (!hasD1Database()) {
    for (const id of cleanIds) {
      const post = previewPosts.find((p) => p.id === id);
      if (post) post.deliver_count += 1;
    }
    return;
  }

  try {
    await ensureSchema();
    const placeholders = cleanIds.map(() => '?').join(', ');
    await d1Query(
      `UPDATE posts SET deliver_count = deliver_count + 1 WHERE id IN (${placeholders})`,
      cleanIds,
    );

    const nowIso = new Date().toISOString();
    const valueTuples = cleanIds.map(() => '(?, ?, ?, ?)').join(', ');
    const insertParams: unknown[] = [];
    for (const postId of cleanIds) {
      insertParams.push(telegramUserId, postId, via, nowIso);
    }
    await d1Query(
      `INSERT INTO deliveries (telegram_user_id, post_id, via, delivered_at)
       VALUES ${valueTuples}`,
      insertParams,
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

  if (!hasD1Database()) {
    previewBatches.set(token, {
      postIds: cleanIds,
      expiresAt: Date.now() + 24 * 3600_000,
    });
    return token;
  }

  await ensureSchema();
  const expiresAtIso = new Date(Date.now() + 24 * 3600_000).toISOString();
  await d1Query(
    `INSERT INTO bulk_batches (token, post_ids, expires_at) VALUES (?, ?, ?)`,
    [token, JSON.stringify(cleanIds), expiresAtIso],
  );
  return token;
}

export async function getBulkBatch(token: string): Promise<number[] | null> {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(token)) return null;
  if (!hasD1Database()) {
    const entry = previewBatches.get(token);
    if (!entry || entry.expiresAt < Date.now()) return null;
    return entry.postIds;
  }
  await ensureSchema();
  const res = await d1Query<{ post_ids: string }>(
    `SELECT post_ids FROM bulk_batches WHERE token = ? AND expires_at > ? LIMIT 1`,
    [token, new Date().toISOString()],
  );
  const raw = res.results[0]?.post_ids;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const ids = parsed.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}

export async function getSetting(key: string): Promise<string | null> {
  if (!hasD1Database()) {
    return previewSettings.get(key) ?? null;
  }
  await ensureSchema();
  const res = await d1Query<{ value: string }>(
    'SELECT value FROM bot_settings WHERE key = ? LIMIT 1',
    [key],
  );
  return res.results[0]?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  if (!hasD1Database()) {
    previewSettings.set(key, value);
    return;
  }
  await ensureSchema();
  const nowIso = new Date().toISOString();
  await d1Query(
    `INSERT INTO bot_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, nowIso],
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

type ScheduledDeleteListener = (nextDueMs: number) => void;
let scheduledDeleteListener: ScheduledDeleteListener | null = null;

export function setScheduledDeleteListener(listener: ScheduledDeleteListener | null): void {
  scheduledDeleteListener = listener;
}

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
  const deleteAtMs = Date.now() + delayMinutes * 60_000;
  const deleteAtIso = new Date(deleteAtMs).toISOString();

  if (!hasD1Database()) {
    for (const messageId of cleanIds) {
      previewScheduledDeletes.push({ chatId: chatIdStr, messageId, deleteAt: deleteAtMs });
    }
    scheduledDeleteListener?.(deleteAtMs);
    return;
  }

  try {
    await ensureSchema();
    const valueTuples = cleanIds.map(() => '(?, ?, ?)').join(', ');
    const params: unknown[] = [];
    for (const messageId of cleanIds) {
      params.push(chatIdStr, messageId, deleteAtIso);
    }
    await d1Query(
      `INSERT INTO scheduled_deletes (chat_id, message_id, delete_at)
       VALUES ${valueTuples}
       ON CONFLICT (chat_id, message_id) DO UPDATE
       SET delete_at = excluded.delete_at`,
      params,
    );
    scheduledDeleteListener?.(deleteAtMs);
  } catch (error) {
    console.error('Database scheduleMessagesForDeletion failed:', error);
  }
}

export async function getNextScheduledDeleteAt(): Promise<number | null> {
  if (!hasD1Database()) {
    if (previewScheduledDeletes.length === 0) return null;
    return Math.min(...previewScheduledDeletes.map((d) => d.deleteAt));
  }
  try {
    await ensureSchema();
    const res = await d1Query<{ next_at: string | null }>(
      `SELECT MIN(delete_at) AS next_at FROM scheduled_deletes`,
    );
    const raw = res.results[0]?.next_at;
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

export async function popDueScheduledDeletes(
  limit = 100,
): Promise<Array<{ chatId: string; messageId: number }>> {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
  if (!hasD1Database()) {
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
    const nowIso = new Date().toISOString();
    const found = await d1Query<{ id: number; chat_id: string; message_id: number }>(
      `SELECT id, chat_id, message_id
       FROM scheduled_deletes
       WHERE delete_at <= ?
       ORDER BY delete_at ASC
       LIMIT ?`,
      [nowIso, safeLimit],
    );
    if (found.results.length === 0) return [];

    const ids = found.results.map((r) => Number(r.id));
    const placeholders = ids.map(() => '?').join(', ');
    await d1Query(`DELETE FROM scheduled_deletes WHERE id IN (${placeholders})`, ids);

    return found.results.map((r) => ({
      chatId: String(r.chat_id),
      messageId: Number(r.message_id),
    }));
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

  if (!hasD1Database()) {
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
  const since24hIso = new Date(Date.now() - 24 * 3600_000).toISOString();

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
    d1Query<{ count: number }>('SELECT COUNT(*) AS count FROM posts'),
    d1Query<{ count: number }>('SELECT COUNT(*) AS count FROM bot_users'),
    d1Query<{ count: number }>('SELECT COUNT(*) AS count FROM bot_users WHERE is_banned = 1'),
    d1Query<{ count: number }>('SELECT COUNT(*) AS count FROM deliveries'),
    d1Query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM deliveries WHERE delivered_at >= ?`,
      [since24hIso],
    ),
    d1Query<{ id: number; title: string; deliver_count: number }>(
      'SELECT id, title, deliver_count FROM posts ORDER BY deliver_count DESC, id DESC LIMIT 5',
    ),
    d1Query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM bot_users WHERE filenext_api_key IS NOT NULL AND filenext_api_key <> ''`,
    ),
    d1Query<{ count: number }>('SELECT COUNT(*) AS count FROM converted_links'),
  ]);

  return {
    totalPosts: Number(postsRes.results[0]?.count || 0),
    totalUsers: Number(usersRes.results[0]?.count || 0),
    bannedUsers: Number(bannedRes.results[0]?.count || 0),
    totalDeliveries: Number(delivRes.results[0]?.count || 0),
    deliveriesToday: Number(todayRes.results[0]?.count || 0),
    dbChannelId,
    sourceChannelId,
    logChannelId,
    developerKeyConfigured: Boolean(developerKey),
    connectedApiUsers: Number(connectedUsersRes.results[0]?.count || 0),
    convertedLinksCount: Number(convertedRes.results[0]?.count || 0),
    autoIndex,
    topPosts: topRes.results.map((r) => ({
      id: Number(r.id),
      title: String(r.title),
      deliverCount: Number(r.deliver_count || 0),
    })),
  };
}

export async function listCategories(): Promise<DbCategoryRecord[]> {
  if (!hasD1Database()) {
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
  const res = await d1Query<Record<string, unknown>>(
    `SELECT c.id,
            c.name,
            c.source_chat_id,
            COUNT(p.id) AS post_count,
            c.created_at
     FROM categories c
     LEFT JOIN posts p
       ON p.category_id = c.id
       OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND p.source_chat_id = c.source_chat_id)
     GROUP BY c.id
     ORDER BY c.name ASC`,
  );
  return res.results.map(normalizeCategoryRow);
}

export async function getCategoryById(id: number): Promise<DbCategoryRecord | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  if (!hasD1Database()) {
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
  const res = await d1Query<Record<string, unknown>>(
    `SELECT c.id,
            c.name,
            c.source_chat_id,
            COUNT(p.id) AS post_count,
            c.created_at
     FROM categories c
     LEFT JOIN posts p
       ON p.category_id = c.id
       OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND p.source_chat_id = c.source_chat_id)
     WHERE c.id = ?
     GROUP BY c.id`,
    [id],
  );
  return res.results[0] ? normalizeCategoryRow(res.results[0]) : null;
}

export async function findCategoryBySourceChatId(
  sourceChatId: string,
): Promise<DbCategoryRecord | null> {
  const cleanId = sourceChatId.trim();
  if (!/^-?\d+$/.test(cleanId)) return null;

  if (!hasD1Database()) {
    return previewCategories.find((c) => c.source_chat_id === cleanId) || null;
  }

  await ensureSchema();
  const res = await d1Query<Record<string, unknown>>(
    `SELECT id, name, source_chat_id, 0 AS post_count, created_at
     FROM categories
     WHERE source_chat_id = ?
     LIMIT 1`,
    [cleanId],
  );
  return res.results[0] ? normalizeCategoryRow(res.results[0]) : null;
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
  const cleanChannel =
    sourceChatId && /^-?\d+$/.test(sourceChatId.trim()) ? sourceChatId.trim() : null;

  if (!hasD1Database()) {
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
    const res = await d1Query<Record<string, unknown>>(
      `INSERT INTO categories (name, source_chat_id)
       VALUES (?, ?)
       RETURNING id, name, source_chat_id, 0 AS post_count, created_at`,
      [cleanName, cleanChannel],
    );
    const created = normalizeCategoryRow(res.results[0]);
    let linkedPosts = 0;

    if (cleanChannel) {
      const linkRes = await d1Query(
        'UPDATE posts SET category_id = ? WHERE source_chat_id = ?',
        [created.id, cleanChannel],
      );
      linkedPosts = Number(linkRes.meta.changes || 0);
    }

    return {
      ok: true,
      category: { ...created, post_count: linkedPosts },
      linkedPosts,
    };
  } catch (err: unknown) {
    const info = isUniqueConstraintError(err);
    if (info.isUnique) {
      if (info.message.includes('source_chat_id')) {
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

  if (!hasD1Database()) {
    const target = previewCategories.find((c) => c.id === id);
    if (!target) return { ok: false, error: 'Category not found.' };
    target.name = cleanName;
    return { ok: true };
  }

  await ensureSchema();
  try {
    const res = await d1Query('UPDATE categories SET name = ? WHERE id = ?', [
      cleanName,
      id,
    ]);
    if (Number(res.meta.changes || 0) === 0) {
      return { ok: false, error: 'Category not found.' };
    }
    return { ok: true };
  } catch (err: unknown) {
    if (isUniqueConstraintError(err).isUnique) {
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

  if (!hasD1Database()) {
    const target = previewCategories.find((c) => c.id === id);
    if (!target) return { ok: false, error: 'Category not found.' };
    target.source_chat_id = cleanChannel;
    return { ok: true, linkedPosts: 0 };
  }

  await ensureSchema();
  try {
    const res = await d1Query(
      'UPDATE categories SET source_chat_id = ? WHERE id = ?',
      [cleanChannel, id],
    );
    if (Number(res.meta.changes || 0) === 0) {
      return { ok: false, error: 'Category not found.' };
    }
    const linkRes = await d1Query(
      'UPDATE posts SET category_id = ? WHERE source_chat_id = ?',
      [id, cleanChannel],
    );
    return { ok: true, linkedPosts: Number(linkRes.meta.changes || 0) };
  } catch (err: unknown) {
    if (isUniqueConstraintError(err).isUnique) {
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
  if (!hasD1Database()) {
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
    const delPostsRes = await d1Query(
      `DELETE FROM posts
       WHERE category_id = ?
          OR EXISTS (
            SELECT 1 FROM categories c
            WHERE c.id = ? AND c.source_chat_id IS NOT NULL AND c.source_chat_id = posts.source_chat_id
          )`,
      [id, id],
    );
    deletedPosts = Number(delPostsRes.meta.changes || 0);
  }
  const res = await d1Query('DELETE FROM categories WHERE id = ?', [id]);
  return { deleted: Number(res.meta.changes || 0) > 0, deletedPosts };
}

export async function isForceSubEnabled(): Promise<boolean> {
  const saved = await getSetting('force_sub_enabled');
  if (saved === null) return true;
  return saved === 'true';
}

export async function listForceSubChannels(): Promise<DbForceSubChannel[]> {
  if (!hasD1Database()) {
    return [...previewForceSubChannels];
  }
  await ensureSchema();
  const res = await d1Query<Record<string, unknown>>(
    `SELECT id, chat_id, title, invite_link, created_at
     FROM force_sub_channels
     ORDER BY id ASC`,
  );
  return res.results.map(normalizeForceSubRow);
}

export async function getForceSubChannelById(id: number): Promise<DbForceSubChannel | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  if (!hasD1Database()) {
    return previewForceSubChannels.find((c) => c.id === id) || null;
  }
  await ensureSchema();
  const res = await d1Query<Record<string, unknown>>(
    `SELECT id, chat_id, title, invite_link, created_at
     FROM force_sub_channels
     WHERE id = ?
     LIMIT 1`,
    [id],
  );
  return res.results[0] ? normalizeForceSubRow(res.results[0]) : null;
}

export async function findForceSubChannelByChatId(
  chatId: string,
): Promise<DbForceSubChannel | null> {
  const cleanId = chatId.trim();
  if (!/^-?\d+$/.test(cleanId)) return null;
  if (!hasD1Database()) {
    return previewForceSubChannels.find((c) => c.chat_id === cleanId) || null;
  }
  await ensureSchema();
  const res = await d1Query<Record<string, unknown>>(
    `SELECT id, chat_id, title, invite_link, created_at
     FROM force_sub_channels
     WHERE chat_id = ?
     LIMIT 1`,
    [cleanId],
  );
  return res.results[0] ? normalizeForceSubRow(res.results[0]) : null;
}

export async function upsertForceSubChannel(input: {
  chatId: string;
  title: string;
  inviteLink: string | null;
}): Promise<DbForceSubChannel> {
  const cleanChatId = input.chatId.trim();
  const cleanTitle = (input.title || 'Channel').trim().slice(0, 120) || 'Channel';
  const cleanLink = input.inviteLink?.trim() || null;

  if (!hasD1Database()) {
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
  const res = await d1Query<Record<string, unknown>>(
    `INSERT INTO force_sub_channels (chat_id, title, invite_link)
     VALUES (?, ?, ?)
     ON CONFLICT (chat_id) DO UPDATE
     SET title = excluded.title,
         invite_link = COALESCE(excluded.invite_link, force_sub_channels.invite_link)
     RETURNING id, chat_id, title, invite_link, created_at`,
    [cleanChatId, cleanTitle, cleanLink],
  );
  return normalizeForceSubRow(res.results[0]);
}

export async function updateForceSubInviteLink(
  id: number,
  inviteLink: string,
  title?: string,
): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  if (!hasD1Database()) {
    const target = previewForceSubChannels.find((c) => c.id === id);
    if (!target) return false;
    target.invite_link = inviteLink;
    if (title) target.title = title.slice(0, 120);
    return true;
  }
  await ensureSchema();
  const res = title
    ? await d1Query(
        'UPDATE force_sub_channels SET invite_link = ?, title = ? WHERE id = ?',
        [inviteLink, title.slice(0, 120), id],
      )
    : await d1Query('UPDATE force_sub_channels SET invite_link = ? WHERE id = ?', [
        inviteLink,
        id,
      ]);
  return Number(res.meta.changes || 0) > 0;
}

export async function deleteForceSubChannelById(id: number): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  if (!hasD1Database()) {
    const before = previewForceSubChannels.length;
    previewForceSubChannels = previewForceSubChannels.filter((c) => c.id !== id);
    return previewForceSubChannels.length < before;
  }
  await ensureSchema();
  const res = await d1Query('DELETE FROM force_sub_channels WHERE id = ?', [id]);
  return Number(res.meta.changes || 0) > 0;
}

export async function deleteForceSubChannelByChatId(chatId: string): Promise<boolean> {
  const cleanId = chatId.trim();
  if (!/^-?\d+$/.test(cleanId)) return false;
  if (!hasD1Database()) {
    const before = previewForceSubChannels.length;
    previewForceSubChannels = previewForceSubChannels.filter((c) => c.chat_id !== cleanId);
    return previewForceSubChannels.length < before;
  }
  await ensureSchema();
  const res = await d1Query('DELETE FROM force_sub_channels WHERE chat_id = ?', [cleanId]);
  return Number(res.meta.changes || 0) > 0;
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
  if (!hasD1Database()) {
    return previewUserFilenextConfigs.get(telegramId) || null;
  }
  try {
    await ensureSchema();
    const res = await d1Query<{
      filenext_api_key: string | null;
      filenext_user_id: string | null;
      filenext_key_label: string | null;
      filenext_convert_enabled: number;
      filenext_connected_at: string | null;
    }>(
      `SELECT filenext_api_key, filenext_user_id, filenext_key_label,
              filenext_convert_enabled, filenext_connected_at
       FROM bot_users
       WHERE telegram_id = ?
       LIMIT 1`,
      [telegramId],
    );
    const row = res.results[0];
    if (!row) return null;
    return {
      apiKey: row.filenext_api_key || null,
      userId: row.filenext_user_id || null,
      keyLabel: row.filenext_key_label || null,
      convertEnabled: Number(row.filenext_convert_enabled ?? 1) !== 0,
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
  if (!hasD1Database()) {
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
  const nowIso = new Date().toISOString();
  await d1Query(
    `INSERT INTO bot_users (
       telegram_id, filenext_api_key, filenext_user_id, filenext_key_label,
       filenext_convert_enabled, filenext_connected_at, last_active_at
     )
     VALUES (?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT (telegram_id) DO UPDATE SET
       filenext_api_key = excluded.filenext_api_key,
       filenext_user_id = excluded.filenext_user_id,
       filenext_key_label = excluded.filenext_key_label,
       filenext_convert_enabled = 1,
       filenext_connected_at = excluded.filenext_connected_at,
       last_active_at = excluded.last_active_at`,
    [telegramId, input.apiKey.trim(), input.userId || null, input.keyLabel || null, nowIso, nowIso],
  );
}

export async function setUserFilenextConvertEnabled(
  telegramId: number,
  enabled: boolean,
): Promise<void> {
  if (!hasD1Database()) {
    const existing = previewUserFilenextConfigs.get(telegramId);
    if (existing) {
      existing.convertEnabled = enabled;
    }
    return;
  }
  await ensureSchema();
  await d1Query(
    `UPDATE bot_users SET filenext_convert_enabled = ? WHERE telegram_id = ?`,
    [enabled ? 1 : 0, telegramId],
  );
}

export async function removeUserFilenextApiKey(telegramId: number): Promise<void> {
  if (!hasD1Database()) {
    previewUserFilenextConfigs.delete(telegramId);
    return;
  }
  await ensureSchema();
  await d1Query(
    `UPDATE bot_users
     SET filenext_api_key = NULL,
         filenext_user_id = NULL,
         filenext_key_label = NULL,
         filenext_connected_at = NULL
     WHERE telegram_id = ?`,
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
  if (!hasD1Database()) {
    return previewConvertedLinks.get(`${telegramUserId}:${sourceToken}:${userKeyHash}`) || null;
  }
  try {
    await ensureSchema();
    const res = await d1Query<{
      converted_url: string;
      converted_file_id: string | null;
      developer_status: string | null;
    }>(
      `SELECT converted_url, converted_file_id, developer_status
       FROM converted_links
       WHERE telegram_user_id = ?
         AND source_token = ?
         AND user_key_hash = ?
       LIMIT 1`,
      [telegramUserId, sourceToken, userKeyHash],
    );
    const row = res.results[0];
    if (!row) return null;
    return {
      convertedUrl: row.converted_url,
      convertedFileId: row.converted_file_id || null,
      developerStatus: row.developer_status || null,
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
  if (!hasD1Database()) {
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
    await d1Query(
      `INSERT INTO converted_links (
         telegram_user_id, post_id, source_token, user_key_hash,
         converted_url, converted_file_id, developer_status
       )
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (telegram_user_id, source_token, user_key_hash) DO UPDATE SET
         post_id = COALESCE(excluded.post_id, converted_links.post_id),
         converted_url = excluded.converted_url,
         converted_file_id = excluded.converted_file_id,
         developer_status = excluded.developer_status`,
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
  if (!hasD1Database()) {
    const found = previewPosts.find((p) => p.id === postId);
    if (found) found.filenext_file_id = fileId.trim();
    return;
  }
  try {
    await ensureSchema();
    await d1Query('UPDATE posts SET filenext_file_id = ? WHERE id = ?', [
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
  if (!hasD1Database()) {
    return (
      previewPosts.find(
        (p) =>
          p.video_link?.includes(`/s/${clean}`) || p.caption?.includes(`/s/${clean}`),
      ) || null
    );
  }
  try {
    await ensureSchema();
    const res = await d1Query<Record<string, unknown>>(
      `SELECT id, title, caption, thumbnail_file_id, thumbnail_url, video_link,
              filenext_file_id, category_id, source_chat_id, source_message_id,
              db_chat_id, db_message_id, deliver_count, created_at
       FROM posts
       WHERE video_link LIKE ? OR caption LIKE ?
       ORDER BY id DESC
       LIMIT 1`,
      [pattern, pattern],
    );
    return res.results[0] ? normalizePostRow(res.results[0]) : null;
  } catch {
    return null;
  }
}

export async function getUserConversionCount(telegramUserId: number): Promise<number> {
  if (!hasD1Database()) return 0;
  try {
    await ensureSchema();
    const res = await d1Query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM converted_links WHERE telegram_user_id = ?',
      [telegramUserId],
    );
    return Number(res.results[0]?.count || 0);
  } catch {
    return 0;
  }
}

export async function getFilenextConversionStats(): Promise<{
  connectedUsers: number;
  totalConvertedLinks: number;
  convertedToday: number;
}> {
  if (!hasD1Database()) {
    return {
      connectedUsers: previewUserFilenextConfigs.size,
      totalConvertedLinks: previewConvertedLinks.size,
      convertedToday: 0,
    };
  }
  try {
    await ensureSchema();
    const since24hIso = new Date(Date.now() - 24 * 3600_000).toISOString();
    const [usersRes, totalRes, todayRes] = await Promise.all([
      d1Query<{ count: number }>(
        `SELECT COUNT(*) AS count FROM bot_users WHERE filenext_api_key IS NOT NULL AND filenext_api_key <> ''`,
      ),
      d1Query<{ count: number }>('SELECT COUNT(*) AS count FROM converted_links'),
      d1Query<{ count: number }>(
        `SELECT COUNT(*) AS count FROM converted_links WHERE created_at >= ?`,
        [since24hIso],
      ),
    ]);
    return {
      connectedUsers: Number(usersRes.results[0]?.count || 0),
      totalConvertedLinks: Number(totalRes.results[0]?.count || 0),
      convertedToday: Number(todayRes.results[0]?.count || 0),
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
  if (!hasD1Database()) {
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
      d1Query<{ delivery_to_channel_enabled: number }>(
        `SELECT COALESCE(delivery_to_channel_enabled, 1) AS delivery_to_channel_enabled
         FROM bot_users
         WHERE telegram_id = ?
         LIMIT 1`,
        [telegramUserId],
      ),
      d1Query<{
        id: number;
        telegram_user_id: number;
        category_id: number | null;
        channel_chat_id: string;
        channel_title: string;
        updated_at: string;
      }>(
        `SELECT id, telegram_user_id, category_id, channel_chat_id, channel_title, updated_at
         FROM user_delivery_channels
         WHERE telegram_user_id = ?
         ORDER BY CASE WHEN category_id IS NULL THEN 0 ELSE 1 END, id ASC`,
        [telegramUserId],
      ),
    ]);

    const enabled = Number(userRes.results[0]?.delivery_to_channel_enabled ?? 1) !== 0;
    let defaultChannel: UserDeliveryChannelRecord | null = null;
    const byCategoryId = new Map<number, UserDeliveryChannelRecord>();
    const channels: UserDeliveryChannelRecord[] = [];

    for (const row of channelsRes.results) {
      const record: UserDeliveryChannelRecord = {
        id: Number(row.id),
        telegramUserId: Number(row.telegram_user_id),
        categoryId:
          row.category_id === null || row.category_id === undefined
            ? null
            : Number(row.category_id),
        channelChatId: String(row.channel_chat_id),
        channelTitle: row.channel_title || 'My Channel',
        updatedAt: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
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

  if (!hasD1Database()) {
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
  const nowIso = new Date().toISOString();
  const sql =
    params.categoryId === null
      ? `INSERT INTO user_delivery_channels (telegram_user_id, category_id, channel_chat_id, channel_title, updated_at)
         VALUES (?, NULL, ?, ?, ?)
         ON CONFLICT (telegram_user_id) WHERE category_id IS NULL
         DO UPDATE SET
           channel_chat_id = excluded.channel_chat_id,
           channel_title = excluded.channel_title,
           updated_at = excluded.updated_at
         RETURNING id, telegram_user_id, category_id, channel_chat_id, channel_title, updated_at`
      : `INSERT INTO user_delivery_channels (telegram_user_id, category_id, channel_chat_id, channel_title, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (telegram_user_id, category_id) WHERE category_id IS NOT NULL
         DO UPDATE SET
           channel_chat_id = excluded.channel_chat_id,
           channel_title = excluded.channel_title,
           updated_at = excluded.updated_at
         RETURNING id, telegram_user_id, category_id, channel_chat_id, channel_title, updated_at`;

  const values =
    params.categoryId === null
      ? [params.telegramUserId, params.channelChatId, cleanTitle, nowIso]
      : [params.telegramUserId, params.categoryId, params.channelChatId, cleanTitle, nowIso];

  const res = await d1Query<{
    id: number;
    telegram_user_id: number;
    category_id: number | null;
    channel_chat_id: string;
    channel_title: string;
    updated_at: string;
  }>(sql, values);

  const row = res.results[0];
  return {
    id: Number(row.id),
    telegramUserId: Number(row.telegram_user_id),
    categoryId:
      row.category_id === null || row.category_id === undefined
        ? null
        : Number(row.category_id),
    channelChatId: String(row.channel_chat_id),
    channelTitle: row.channel_title || cleanTitle,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : nowIso,
  };
}

export async function removeUserDeliveryChannel(
  telegramUserId: number,
  categoryId: number | null,
): Promise<boolean> {
  if (!hasD1Database()) {
    return previewUserDeliveryChannels.delete(
      previewDeliveryChannelKey(telegramUserId, categoryId),
    );
  }
  await ensureSchema();
  const res =
    categoryId === null
      ? await d1Query(
          `DELETE FROM user_delivery_channels
           WHERE telegram_user_id = ? AND category_id IS NULL`,
          [telegramUserId],
        )
      : await d1Query(
          `DELETE FROM user_delivery_channels
           WHERE telegram_user_id = ? AND category_id = ?`,
          [telegramUserId, categoryId],
        );
  return Number(res.meta.changes || 0) > 0;
}

export async function clearAllUserDeliveryChannels(telegramUserId: number): Promise<number> {
  if (!hasD1Database()) {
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
  const res = await d1Query('DELETE FROM user_delivery_channels WHERE telegram_user_id = ?', [
    telegramUserId,
  ]);
  return Number(res.meta.changes || 0);
}

export async function setUserDeliveryChannelEnabled(
  telegramUserId: number,
  enabled: boolean,
): Promise<boolean> {
  if (!hasD1Database()) {
    previewUserDeliveryEnabled.set(telegramUserId, enabled);
    return true;
  }
  await ensureSchema();
  const nowIso = new Date().toISOString();
  await d1Query(
    `INSERT INTO bot_users (telegram_id, delivery_to_channel_enabled, last_active_at)
     VALUES (?, ?, ?)
     ON CONFLICT (telegram_id) DO UPDATE SET
       delivery_to_channel_enabled = excluded.delivery_to_channel_enabled,
       last_active_at = excluded.last_active_at`,
    [telegramUserId, enabled ? 1 : 0, nowIso],
  );
  return true;
}
