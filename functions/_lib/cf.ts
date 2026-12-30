import type { CatalogPost, DbPostRecord } from '../../src/shared/types';

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{
    results?: T[];
    success?: boolean;
    meta?: { changes?: number; last_row_id?: number };
  }>;
  run(): Promise<{
    success?: boolean;
    meta?: { changes?: number; last_row_id?: number };
  }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface CfEnv {
  DB?: D1DatabaseLike;
  BOT_TOKEN?: string;
  BOT_USERNAME?: string;
  ADMIN_IDS?: string;
  LOG_CHANNEL_ID?: string;
  FILENEXT_DEVELOPER_KEY?: string;
}

export interface CfPagesContext {
  request: Request;
  env: CfEnv;
  params: Record<string, string | string[]>;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface CfTelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
}

export const MAX_BULK_SELECTION = 20;
const DEFAULT_AUTO_DELETE_MINUTES = 10;

let cachedBotUsername: string | null = null;

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function getDb(env: CfEnv): D1DatabaseLike | null {
  return env.DB ?? null;
}

export function getBotToken(env: CfEnv): string | null {
  const token = (env.BOT_TOKEN || '').trim();
  return token || null;
}

export function normalizePostRowCf(row: Record<string, unknown>): DbPostRecord {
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
      typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
  };
}

export function toCatalogPost(row: DbPostRecord): CatalogPost {
  const thumbUrl = row.thumbnail_file_id
    ? `/api/thumb/${encodeURIComponent(row.thumbnail_file_id)}`
    : row.thumbnail_url || null;

  return {
    id: Number(row.id),
    title: String(row.title),
    thumbnailUrl: thumbUrl,
    hasVideoLink: Boolean(row.video_link),
    categoryId: row.category_id ? Number(row.category_id) : null,
    categoryName: row.category_name || null,
    createdAt:
      typeof row.created_at === 'string'
        ? row.created_at
        : new Date(row.created_at).toISOString(),
  };
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function tgCall<T>(
  botToken: string,
  method: string,
  payload?: Record<string, unknown>,
): Promise<T> {
  const resp = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  });

  const data = (await resp.json()) as {
    ok: boolean;
    result?: T;
    description?: string;
    error_code?: number;
  };

  if (!data.ok) {
    throw new Error(data.description || `Telegram API ${method} failed (${resp.status})`);
  }

  return data.result as T;
}

export async function ensureBotUsername(env: CfEnv): Promise<string | null> {
  if (cachedBotUsername) return cachedBotUsername;

  const rawEnv = (env.BOT_USERNAME || '').trim().replace(/^@/, '');
  if (rawEnv && rawEnv.toLowerCase() !== 'auto' && rawEnv.toLowerCase() !== 'none') {
    cachedBotUsername = rawEnv;
    return cachedBotUsername;
  }

  const token = getBotToken(env);
  if (!token) return null;

  try {
    const me = await tgCall<{ username?: string }>(token, 'getMe');
    if (me?.username) {
      cachedBotUsername = me.username;
      return cachedBotUsername;
    }
  } catch {
    // Ignore transient Telegram lookup errors
  }

  return null;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function hmacSha256(
  keyData: Uint8Array<ArrayBuffer>,
  message: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, message);
  return new Uint8Array(sig);
}

export async function verifyTelegramInitData(
  initData: string,
  botToken: string | null,
): Promise<{ user: CfTelegramUser; authDate: number } | null> {
  if (!botToken || !initData || initData.length > 8192) {
    return null;
  }

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
      return null;
    }

    const pairs: string[] = [];
    for (const [key, value] of params.entries()) {
      if (key !== 'hash') {
        pairs.push(`${key}=${value}`);
      }
    }
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const encoder = new TextEncoder();
    const secretKey = await hmacSha256(
      encoder.encode('WebAppData'),
      encoder.encode(botToken),
    );
    const computedBytes = await hmacSha256(secretKey, encoder.encode(dataCheckString));
    const expectedBytes = hexToBytes(hash);
    if (!expectedBytes || !timingSafeEqualBytes(computedBytes, expectedBytes)) {
      return null;
    }

    const authDate = Number.parseInt(params.get('auth_date') || '0', 10);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!authDate || nowSec - authDate > 86400) {
      return null;
    }

    const userRaw = params.get('user');
    if (!userRaw) return null;
    const user = JSON.parse(userRaw) as CfTelegramUser;
    if (!user || typeof user.id !== 'number') return null;

    return { user, authDate };
  } catch {
    return null;
  }
}

export async function upsertBotUserCf(
  db: D1DatabaseLike,
  user: CfTelegramUser,
): Promise<{ isNew: boolean }> {
  const nowIso = new Date().toISOString();
  const ins = await db
    .prepare(
      `INSERT OR IGNORE INTO bot_users (telegram_id, username, first_name, first_seen_at, last_active_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(user.id, user.username || null, user.first_name || null, nowIso, nowIso)
    .run();

  const isNew = Number(ins.meta?.changes || 0) > 0;
  if (!isNew) {
    await db
      .prepare(
        `UPDATE bot_users
         SET username = COALESCE(?, username),
             first_name = COALESCE(?, first_name),
             last_active_at = ?
         WHERE telegram_id = ?`,
      )
      .bind(user.username || null, user.first_name || null, nowIso, user.id)
      .run();
  }
  return { isNew };
}

function normalizeOptionalChannelId(raw?: string | null): string | null {
  const cleaned = (raw || '').trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (lower === 'none' || lower === 'off') return null;
  return cleaned;
}

export async function getConfiguredLogChannelIdCf(
  db: D1DatabaseLike,
  env: CfEnv,
): Promise<string | null> {
  try {
    const row = await db
      .prepare(`SELECT value FROM bot_settings WHERE key = 'log_channel_id' LIMIT 1`)
      .first<{ value: string }>();
    if (row?.value !== undefined) {
      return normalizeOptionalChannelId(row.value);
    }
  } catch {
    // Fallback to env var if table query fails
  }
  return normalizeOptionalChannelId(env.LOG_CHANNEL_ID);
}

function formatLogTimestampCf(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function formatUserDisplayCf(user: CfTelegramUser): string {
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  const namePart = fullName ? `<b>${escapeHtml(fullName)}</b>` : '<b>Unknown</b>';
  const usernamePart = user.username ? ` (@${escapeHtml(user.username)})` : '';
  return `${namePart}${usernamePart} · <code>${user.id}</code>`;
}

export async function sendNewUserLogCf(
  botToken: string,
  db: D1DatabaseLike,
  env: CfEnv,
  user: CfTelegramUser,
  source = 'Mini App',
): Promise<void> {
  try {
    const logChannelId = await getConfiguredLogChannelIdCf(db, env);
    if (!logChannelId) return;

    const fullName =
      [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || 'Unknown';
    const lines = [
      '<b>👤 New User Joined</b> #NewUser',
      '',
      `Name: <b>${escapeHtml(fullName)}</b>`,
      `Username: ${user.username ? `@${escapeHtml(user.username)}` : '<i>None</i>'}`,
      `User ID: <code>${user.id}</code>`,
      `Source: <code>${escapeHtml(source)}</code>`,
      `Time: <code>${formatLogTimestampCf()}</code>`,
    ];

    await tgCall(botToken, 'sendMessage', {
      chat_id: logChannelId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }).catch(() => {});
  } catch {
    // Logging must never disrupt user flows
  }
}

export async function sendFileDeliveryLogCf(
  botToken: string,
  db: D1DatabaseLike,
  env: CfEnv,
  params: {
    user: CfTelegramUser;
    posts: Array<{ id: number; title: string }>;
    via?: 'miniapp' | 'bot' | 'deeplink';
    convertedCount?: number;
  },
): Promise<void> {
  if (params.posts.length === 0) return;
  try {
    const logChannelId = await getConfiguredLogChannelIdCf(db, env);
    if (!logChannelId) return;

    const via = params.via || 'miniapp';
    const viaLabel =
      via === 'miniapp'
        ? 'Mini App'
        : via === 'deeplink'
          ? 'Website / Deep Link'
          : 'Bot Search';

    const shownPosts = params.posts.slice(0, 8);
    const postLines = shownPosts.map(
      (p) =>
        `• <code>#${p.id}</code> — ${escapeHtml(p.title.slice(0, 80))}${p.title.length > 80 ? '…' : ''}`,
    );
    if (params.posts.length > shownPosts.length) {
      postLines.push(`<i>…and ${params.posts.length - shownPosts.length} more</i>`);
    }

    const lines = [
      '<b>📦 File Delivered</b> #Delivery',
      '',
      `User: ${formatUserDisplayCf(params.user)}`,
      `Via: <code>${viaLabel}</code>`,
      `Count: <b>${params.posts.length} ${params.posts.length === 1 ? 'post' : 'posts'}</b>${
        params.convertedCount && params.convertedCount > 0
          ? ` · Converted: <b>${params.convertedCount}</b>`
          : ''
      }`,
      '',
      ...postLines,
      '',
      `Time: <code>${formatLogTimestampCf()}</code>`,
    ];

    await tgCall(botToken, 'sendMessage', {
      chat_id: logChannelId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }).catch(() => {});
  } catch {
    // Logging must never disrupt file delivery
  }
}

export async function isUserBannedCf(
  db: D1DatabaseLike,
  telegramUserId: number,
): Promise<boolean> {
  const row = await db
    .prepare(`SELECT is_banned FROM bot_users WHERE telegram_id = ? LIMIT 1`)
    .bind(telegramUserId)
    .first<{ is_banned: number }>();
  return Boolean(Number(row?.is_banned || 0));
}

export async function getPostsByIdsCf(
  db: D1DatabaseLike,
  ids: number[],
): Promise<DbPostRecord[]> {
  const cleanIds = Array.from(
    new Set(ids.filter((id) => Number.isInteger(id) && id > 0)),
  ).slice(0, MAX_BULK_SELECTION);
  if (cleanIds.length === 0) return [];

  const placeholders = cleanIds.map(() => '?').join(', ');
  const res = await db
    .prepare(`SELECT * FROM posts WHERE id IN (${placeholders})`)
    .bind(...cleanIds)
    .all<Record<string, unknown>>();

  const rows = (res.results || []).map(normalizePostRowCf);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return cleanIds
    .map((id) => byId.get(id))
    .filter((item): item is DbPostRecord => Boolean(item));
}

export async function createBulkBatchCf(
  db: D1DatabaseLike,
  postIds: number[],
): Promise<string> {
  const limited = postIds.slice(0, MAX_BULK_SELECTION);
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const expiresAtIso = new Date(Date.now() + 24 * 3600_000).toISOString();

  await db
    .prepare(`INSERT INTO bulk_batches (token, post_ids, expires_at) VALUES (?, ?, ?)`)
    .bind(token, JSON.stringify(limited), expiresAtIso)
    .run();

  return token;
}

async function getAutoDeleteMinutesCf(db: D1DatabaseLike): Promise<number> {
  const row = await db
    .prepare(`SELECT value FROM bot_settings WHERE key = 'auto_delete_minutes' LIMIT 1`)
    .first<{ value: string }>();
  if (!row?.value) return DEFAULT_AUTO_DELETE_MINUTES;
  const parsed = Number.parseInt(row.value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_AUTO_DELETE_MINUTES;
  return Math.min(1440, parsed);
}

const ALLOWED_FILENEXT_HOSTS_CF = new Set([
  'videonext.in',
  'www.videonext.in',
  'filenext.in',
  'www.filenext.in',
  'openfile.one',
  'www.openfile.one',
]);

const URL_FINDER_REGEX_CF = /https?:\/\/[^\s<>"')]+/gi;

function isValidFilenextApiKeyCf(raw?: string | null): boolean {
  if (!raw) return false;
  return /^fn_live_[A-Za-z0-9_-]{12,160}$/.test(raw.trim());
}

async function sha256HexCf(input: string): Promise<string> {
  const data = new TextEncoder().encode(input.trim());
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseFilenextShareUrlCf(rawUrl?: string | null): {
  url: string;
  token: string;
} | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!ALLOWED_FILENEXT_HOSTS_CF.has(parsed.hostname.toLowerCase())) return null;
    const match = parsed.pathname.match(/^\/s\/([A-Za-z0-9_-]{3,128})\/?$/);
    if (!match) return null;
    return { url: parsed.toString(), token: match[1] };
  } catch {
    return null;
  }
}

function extractFilenextShareLinksCf(
  text?: string | null,
  primaryVideoLink?: string | null,
): Array<{ url: string; token: string }> {
  const seen = new Set<string>();
  const results: Array<{ url: string; token: string }> = [];

  const pushCandidate = (candidate?: string | null) => {
    const parsed = parseFilenextShareUrlCf(candidate);
    if (parsed && !seen.has(parsed.token)) {
      seen.add(parsed.token);
      results.push(parsed);
    }
  };

  pushCandidate(primaryVideoLink);
  if (text) {
    const matches = text.match(URL_FINDER_REGEX_CF) || [];
    for (const m of matches) {
      pushCandidate(m);
    }
  }
  return results;
}

function replaceFilenextUrlsInCaptionCf(
  caption: string,
  tokenToNewUrl: Map<string, string>,
  fallbackTitle: string,
  primaryNewUrl: string,
): string {
  const raw = (caption || '').trim();
  if (!raw) {
    return `${fallbackTitle}\n\n${primaryNewUrl}`;
  }

  let replacedAny = false;
  const updated = raw.replace(URL_FINDER_REGEX_CF, (matched) => {
    const parsed = parseFilenextShareUrlCf(matched);
    if (parsed) {
      const replacement = tokenToNewUrl.get(parsed.token);
      if (replacement) {
        replacedAny = true;
        return replacement;
      }
    }
    return matched;
  });

  return replacedAny ? updated : `${updated}\n\n${primaryNewUrl}`;
}

export async function getConfiguredDeveloperApiKeyCf(
  db: D1DatabaseLike,
  env: CfEnv,
): Promise<string | null> {
  try {
    const row = await db
      .prepare(`SELECT value FROM bot_settings WHERE key = 'filenext_developer_key' LIMIT 1`)
      .first<{ value: string }>();
    if (row?.value !== undefined) {
      const val = row.value.trim();
      if (!val || val.toLowerCase() === 'none' || val.toLowerCase() === 'off') {
        return null;
      }
      return isValidFilenextApiKeyCf(val) ? val : null;
    }
  } catch {
    // Fallback to env var if table query fails
  }
  const envVal = (env.FILENEXT_DEVELOPER_KEY || '').trim();
  if (!envVal || envVal.toLowerCase() === 'none' || envVal.toLowerCase() === 'off') {
    return null;
  }
  return isValidFilenextApiKeyCf(envVal) ? envVal : null;
}

export async function getUserFilenextConfigCf(
  db: D1DatabaseLike,
  telegramUserId: number,
): Promise<{ apiKey: string | null; convertEnabled: boolean } | null> {
  try {
    const row = await db
      .prepare(
        `SELECT filenext_api_key, COALESCE(filenext_convert_enabled, 1) AS filenext_convert_enabled
         FROM bot_users
         WHERE telegram_id = ?
         LIMIT 1`,
      )
      .bind(telegramUserId)
      .first<{
        filenext_api_key: string | null;
        filenext_convert_enabled: number;
      }>();
    if (!row) return null;
    const apiKey = row.filenext_api_key?.trim() || null;
    return {
      apiKey: isValidFilenextApiKeyCf(apiKey) ? apiKey : null,
      convertEnabled: Number(row.filenext_convert_enabled ?? 1) !== 0,
    };
  } catch {
    return null;
  }
}

export interface CfConvertedPostPayload {
  caption: string;
  primaryUrl: string;
}

export async function resolveCachedConvertedLinksCf(
  db: D1DatabaseLike,
  telegramUserId: number,
  userApiKey: string,
  posts: DbPostRecord[],
): Promise<{
  allCached: boolean;
  hasAnyFilenextLink: boolean;
  convertedByPostId: Map<number, CfConvertedPostPayload>;
}> {
  const postLinks = new Map<number, Array<{ url: string; token: string }>>();
  const allTokens = new Set<string>();

  for (const post of posts) {
    const links = extractFilenextShareLinksCf(post.caption, post.video_link);
    if (links.length > 0) {
      postLinks.set(Number(post.id), links);
      for (const l of links) {
        allTokens.add(l.token);
      }
    }
  }

  const convertedByPostId = new Map<number, CfConvertedPostPayload>();
  if (allTokens.size === 0) {
    return { allCached: true, hasAnyFilenextLink: false, convertedByPostId };
  }

  const userKeyHash = await sha256HexCf(userApiKey);
  const tokenList = Array.from(allTokens);
  const placeholders = tokenList.map(() => '?').join(', ');

  let cachedRows: Array<{ source_token: string; converted_url: string }> = [];
  try {
    const res = await db
      .prepare(
        `SELECT source_token, converted_url
         FROM converted_links
         WHERE telegram_user_id = ?
           AND user_key_hash = ?
           AND source_token IN (${placeholders})`,
      )
      .bind(telegramUserId, userKeyHash, ...tokenList)
      .all<{ source_token: string; converted_url: string }>();
    cachedRows = res.results || [];
  } catch {
    return { allCached: false, hasAnyFilenextLink: true, convertedByPostId };
  }

  const tokenToNewUrl = new Map<string, string>();
  for (const row of cachedRows) {
    if (row.source_token && row.converted_url) {
      tokenToNewUrl.set(row.source_token, row.converted_url);
    }
  }

  for (const token of allTokens) {
    if (!tokenToNewUrl.has(token)) {
      return { allCached: false, hasAnyFilenextLink: true, convertedByPostId };
    }
  }

  for (const post of posts) {
    const postId = Number(post.id);
    const links = postLinks.get(postId);
    if (!links || links.length === 0) continue;
    const primaryUrl = tokenToNewUrl.get(links[0].token);
    if (!primaryUrl) continue;

    const caption = replaceFilenextUrlsInCaptionCf(
      post.caption,
      tokenToNewUrl,
      post.title,
      primaryUrl,
    );
    convertedByPostId.set(postId, { caption, primaryUrl });
  }

  return { allCached: true, hasAnyFilenextLink: true, convertedByPostId };
}

export interface CfUserDeliveryChannelTarget {
  chatId: string;
  title: string;
}

export interface CfUserDeliveryChannelSettings {
  enabled: boolean;
  defaultChannel: CfUserDeliveryChannelTarget | null;
  byCategoryId: Map<number, CfUserDeliveryChannelTarget>;
}

async function getUserDeliveryChannelsCf(
  db: D1DatabaseLike,
  telegramUserId: number,
): Promise<CfUserDeliveryChannelSettings> {
  try {
    const [userRow, channelRes] = await Promise.all([
      db
        .prepare(
          `SELECT COALESCE(delivery_to_channel_enabled, 1) AS delivery_to_channel_enabled
           FROM bot_users
           WHERE telegram_id = ?
           LIMIT 1`,
        )
        .bind(telegramUserId)
        .first<{ delivery_to_channel_enabled: number }>(),
      db
        .prepare(
          `SELECT category_id, channel_chat_id, channel_title
           FROM user_delivery_channels
           WHERE telegram_user_id = ?`,
        )
        .bind(telegramUserId)
        .all<{
          category_id: number | null;
          channel_chat_id: string;
          channel_title: string;
        }>(),
    ]);

    const enabled = Number(userRow?.delivery_to_channel_enabled ?? 1) !== 0;
    let defaultChannel: CfUserDeliveryChannelTarget | null = null;
    const byCategoryId = new Map<number, CfUserDeliveryChannelTarget>();

    for (const row of channelRes.results || []) {
      const target: CfUserDeliveryChannelTarget = {
        chatId: String(row.channel_chat_id),
        title: row.channel_title || 'My Channel',
      };
      if (row.category_id === null || row.category_id === undefined) {
        defaultChannel = target;
      } else {
        byCategoryId.set(Number(row.category_id), target);
      }
    }

    return { enabled, defaultChannel, byCategoryId };
  } catch {
    return { enabled: true, defaultChannel: null, byCategoryId: new Map() };
  }
}

function resolvePostTargetChannelCf(
  post: DbPostRecord,
  settings: CfUserDeliveryChannelSettings,
): CfUserDeliveryChannelTarget | null {
  if (!settings.enabled) return null;
  const catId = post.category_id ? Number(post.category_id) : null;
  if (catId && settings.byCategoryId.has(catId)) {
    return settings.byCategoryId.get(catId)!;
  }
  return settings.defaultChannel;
}

async function sendConvertedPostMessageCf(
  botToken: string,
  targetChatId: number | string,
  post: DbPostRecord,
  converted: CfConvertedPostPayload,
): Promise<number[]> {
  const sentIds: number[] = [];
  const replyMarkup = {
    inline_keyboard: [[{ text: '▶️ Open Your FileNext Link', url: converted.primaryUrl }]],
  };
  const safeHtmlCaption = escapeHtml(converted.caption);

  if (post.thumbnail_file_id) {
    if (safeHtmlCaption.length <= 1024) {
      try {
        const sent = await tgCall<{ message_id: number }>(botToken, 'sendPhoto', {
          chat_id: targetChatId,
          photo: post.thumbnail_file_id,
          caption: safeHtmlCaption,
          parse_mode: 'HTML',
          reply_markup: replyMarkup,
        });
        if (sent?.message_id) sentIds.push(sent.message_id);
        return sentIds;
      } catch {
        // Fall through to text message below
      }
    } else {
      try {
        const photoMsg = await tgCall<{ message_id: number }>(botToken, 'sendPhoto', {
          chat_id: targetChatId,
          photo: post.thumbnail_file_id,
          caption: `<b>${escapeHtml(post.title.slice(0, 900))}</b>`,
          parse_mode: 'HTML',
        });
        if (photoMsg?.message_id) sentIds.push(photoMsg.message_id);
      } catch {
        // Ignore photo failure and send text
      }
    }
  }

  const textMsg = await tgCall<{ message_id: number }>(botToken, 'sendMessage', {
    chat_id: targetChatId,
    text: safeHtmlCaption,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: replyMarkup,
  });
  if (textMsg?.message_id) sentIds.push(textMsg.message_id);
  return sentIds;
}

export async function deliverPostsToUserCf(
  botToken: string,
  db: D1DatabaseLike,
  telegramUserId: number,
  posts: DbPostRecord[],
  convertedByPostId?: Map<number, CfConvertedPostPayload>,
): Promise<{
  delivered: number;
  failed: number;
  converted: number;
  channelDelivered: number;
  deliveredPosts: Array<{ id: number; title: string }>;
}> {
  const channelSettings = await getUserDeliveryChannelsCf(db, telegramUserId);

  let delivered = 0;
  let failed = 0;
  let converted = 0;
  let channelDelivered = 0;
  const deliveredIds: number[] = [];
  const deliveredPosts: Array<{ id: number; title: string }> = [];
  const sentDmMessageIds: number[] = [];
  const channelDeliveredCounts = new Map<string, number>();
  const channelFallbacks = new Set<string>();

  for (let i = 0; i < posts.length; i++) {
    const post = posts[i];
    const postId = Number(post.id);
    const convertedPayload = convertedByPostId?.get(postId);
    const targetChannel = resolvePostTargetChannelCf(post, channelSettings);
    let deliveredThisPost = false;

    if (convertedPayload) {
      if (targetChannel) {
        try {
          const ids = await sendConvertedPostMessageCf(
            botToken,
            targetChannel.chatId,
            post,
            convertedPayload,
          );
          if (ids.length > 0) {
            delivered += 1;
            converted += 1;
            channelDelivered += 1;
            channelDeliveredCounts.set(
              targetChannel.title,
              (channelDeliveredCounts.get(targetChannel.title) || 0) + 1,
            );
            deliveredIds.push(postId);
            deliveredPosts.push({ id: postId, title: String(post.title) });
            deliveredThisPost = true;
          }
        } catch {
          channelFallbacks.add(targetChannel.title);
        }
      }

      if (!deliveredThisPost) {
        try {
          const ids = await sendConvertedPostMessageCf(
            botToken,
            telegramUserId,
            post,
            convertedPayload,
          );
          if (ids.length > 0) {
            sentDmMessageIds.push(...ids);
            delivered += 1;
            converted += 1;
            deliveredIds.push(postId);
            deliveredPosts.push({ id: postId, title: String(post.title) });
            deliveredThisPost = true;
          }
        } catch {
          // Fall through to normal copyMessage delivery
        }
      }
    }

    if (!deliveredThisPost && targetChannel) {
      try {
        await tgCall<{ message_id: number }>(botToken, 'copyMessage', {
          chat_id: targetChannel.chatId,
          from_chat_id: post.db_chat_id,
          message_id: Number(post.db_message_id),
        });
        delivered += 1;
        channelDelivered += 1;
        channelDeliveredCounts.set(
          targetChannel.title,
          (channelDeliveredCounts.get(targetChannel.title) || 0) + 1,
        );
        deliveredIds.push(postId);
        deliveredPosts.push({ id: postId, title: String(post.title) });
        deliveredThisPost = true;
      } catch {
        if (post.video_link) {
          try {
            await tgCall<{ message_id: number }>(botToken, 'sendMessage', {
              chat_id: targetChannel.chatId,
              text: `<b>${escapeHtml(post.title)}</b>\n${escapeHtml(post.video_link)}`,
              parse_mode: 'HTML',
              disable_web_page_preview: true,
            });
            delivered += 1;
            channelDelivered += 1;
            channelDeliveredCounts.set(
              targetChannel.title,
              (channelDeliveredCounts.get(targetChannel.title) || 0) + 1,
            );
            deliveredIds.push(postId);
            deliveredPosts.push({ id: postId, title: String(post.title) });
            deliveredThisPost = true;
          } catch {
            channelFallbacks.add(targetChannel.title);
          }
        } else {
          channelFallbacks.add(targetChannel.title);
        }
      }
    }

    if (!deliveredThisPost) {
      try {
        const copied = await tgCall<{ message_id: number }>(botToken, 'copyMessage', {
          chat_id: telegramUserId,
          from_chat_id: post.db_chat_id,
          message_id: Number(post.db_message_id),
        });
        if (copied?.message_id) {
          sentDmMessageIds.push(copied.message_id);
        }
        delivered += 1;
        deliveredIds.push(postId);
        deliveredPosts.push({ id: postId, title: String(post.title) });
      } catch {
        if (post.video_link) {
          try {
            const sent = await tgCall<{ message_id: number }>(botToken, 'sendMessage', {
              chat_id: telegramUserId,
              text: `<b>${escapeHtml(post.title)}</b>\n${escapeHtml(post.video_link)}`,
              parse_mode: 'HTML',
              disable_web_page_preview: true,
            });
            if (sent?.message_id) {
              sentDmMessageIds.push(sent.message_id);
            }
            delivered += 1;
            deliveredIds.push(postId);
            deliveredPosts.push({ id: postId, title: String(post.title) });
          } catch {
            failed += 1;
          }
        } else {
          failed += 1;
        }
      }
    }

    if (posts.length > 1 && i < posts.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }

  if (deliveredIds.length > 0) {
    const placeholders = deliveredIds.map(() => '?').join(', ');
    await db
      .prepare(`UPDATE posts SET deliver_count = deliver_count + 1 WHERE id IN (${placeholders})`)
      .bind(...deliveredIds)
      .run()
      .catch(() => {});

    const nowIso = new Date().toISOString();
    const tuples = deliveredIds.map(() => '(?, ?, ?, ?)').join(', ');
    const params: unknown[] = [];
    for (const pid of deliveredIds) {
      params.push(telegramUserId, pid, 'miniapp', nowIso);
    }
    await db
      .prepare(
        `INSERT INTO deliveries (telegram_user_id, post_id, via, delivered_at) VALUES ${tuples}`,
      )
      .bind(...params)
      .run()
      .catch(() => {});
  }

  if (channelDeliveredCounts.size > 0) {
    const entries = Array.from(channelDeliveredCounts.entries());
    const summaryText =
      entries.length === 1
        ? `📢 <b>Posted to your channel:</b> <b>${escapeHtml(entries[0][0])}</b> (${entries[0][1]} ${entries[0][1] === 1 ? 'post' : 'posts'})`
        : [
            `📢 <b>Posted to your channels (${channelDelivered} posts):</b>`,
            ...entries.map(
              ([title, count]) =>
                `• <b>${escapeHtml(title)}</b> — ${count} ${count === 1 ? 'post' : 'posts'}`,
            ),
          ].join('\n');
    await tgCall(botToken, 'sendMessage', {
      chat_id: telegramUserId,
      text: summaryText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [[{ text: '📢 Manage Delivery Channels', callback_data: 'uch:menu' }]],
      },
    }).catch(() => {});
  }

  if (channelFallbacks.size > 0) {
    const failedNames = Array.from(channelFallbacks)
      .map((name) => `<b>${escapeHtml(name)}</b>`)
      .join(', ');
    await tgCall(botToken, 'sendMessage', {
      chat_id: telegramUserId,
      text: `⚠️ Could not post to ${failedNames}. Make sure this bot is still an Admin with <b>Post Messages</b> permission, then check /channels. Delivered to your chat instead.`,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }).catch(() => {});
  }

  if (sentDmMessageIds.length > 0) {
    const autoDeleteMinutes = await getAutoDeleteMinutesCf(db).catch(
      () => DEFAULT_AUTO_DELETE_MINUTES,
    );
    if (autoDeleteMinutes > 0) {
      try {
        const notice = await tgCall<{ message_id: number }>(botToken, 'sendMessage', {
          chat_id: telegramUserId,
          text: `<i>${
            sentDmMessageIds.length === 1 ? 'This post' : `These ${sentDmMessageIds.length} posts`
          } will auto-delete in ${autoDeleteMinutes} ${
            autoDeleteMinutes === 1 ? 'minute' : 'minutes'
          }.</i>`,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        });
        if (notice?.message_id) {
          sentDmMessageIds.push(notice.message_id);
        }
      } catch {
        // Still schedule deletion even if notice fails
      }

      const deleteAtIso = new Date(Date.now() + autoDeleteMinutes * 60_000).toISOString();
      const tuples = sentDmMessageIds.map(() => '(?, ?, ?)').join(', ');
      const params: unknown[] = [];
      for (const mid of sentDmMessageIds) {
        params.push(String(telegramUserId), mid, deleteAtIso);
      }
      await db
        .prepare(
          `INSERT INTO scheduled_deletes (chat_id, message_id, delete_at)
           VALUES ${tuples}
           ON CONFLICT (chat_id, message_id) DO UPDATE SET delete_at = excluded.delete_at`,
        )
        .bind(...params)
        .run()
        .catch(() => {});
    }
  }

  return { delivered, failed, converted, channelDelivered, deliveredPosts };
}

export interface CfForceSubChannel {
  id: number;
  chat_id: string;
  title: string;
  invite_link: string | null;
}

function isAdminCf(env: CfEnv, userId: number): boolean {
  const raw = env.ADMIN_IDS || '';
  if (!raw) return false;
  return raw
    .split(',')
    .map((p) => Number.parseInt(p.trim(), 10))
    .includes(userId);
}

export async function getMissingForceSubChannelsCf(
  botToken: string,
  db: D1DatabaseLike,
  env: CfEnv,
  userId: number,
): Promise<CfForceSubChannel[]> {
  if (isAdminCf(env, userId)) return [];

  let channels: CfForceSubChannel[] = [];
  try {
    const [enabledRow, channelRes] = await Promise.all([
      db
        .prepare(`SELECT value FROM bot_settings WHERE key = 'force_sub_enabled' LIMIT 1`)
        .first<{ value: string }>(),
      db
        .prepare(`SELECT id, chat_id, title, invite_link FROM force_sub_channels ORDER BY id ASC`)
        .all<{ id: number; chat_id: string; title: string; invite_link: string | null }>(),
    ]);
    if (enabledRow?.value === 'false') return [];
    channels = (channelRes.results || []).map((c) => ({
      id: Number(c.id),
      chat_id: String(c.chat_id),
      title: String(c.title || 'Channel'),
      invite_link: c.invite_link ? String(c.invite_link) : null,
    }));
  } catch {
    return [];
  }

  if (channels.length === 0) return [];

  const missing: CfForceSubChannel[] = [];
  for (const ch of channels) {
    let joined = false;
    try {
      const member = await tgCall<{
        status: string;
        is_member?: boolean;
      }>(botToken, 'getChatMember', {
        chat_id: ch.chat_id,
        user_id: userId,
      });
      joined =
        member.status === 'creator' ||
        member.status === 'administrator' ||
        member.status === 'member' ||
        (member.status === 'restricted' && member.is_member === true);
    } catch (err) {
      const desc = err instanceof Error ? err.message.toLowerCase() : '';
      if (desc.includes('user not found') || desc.includes('participant')) {
        joined = false;
      } else {
        joined = true;
      }
    }

    if (!joined) {
      let inviteLink = ch.invite_link;
      if (!inviteLink) {
        try {
          const created = await tgCall<{ invite_link?: string }>(
            botToken,
            'createChatInviteLink',
            { chat_id: ch.chat_id, name: 'Force Subscribe' },
          );
          if (created?.invite_link) {
            inviteLink = created.invite_link;
            await db
              .prepare(`UPDATE force_sub_channels SET invite_link = ? WHERE id = ?`)
              .bind(inviteLink, ch.id)
              .run()
              .catch(() => {});
          }
        } catch {
          // Ignore invite link generation failure here
        }
      }
      if (inviteLink) {
        missing.push({ ...ch, invite_link: inviteLink });
      }
    }
  }

  return missing;
}

export async function sendForceSubPromptCf(
  botToken: string,
  chatId: number,
  missingChannels: CfForceSubChannel[],
  resumeAction: string,
): Promise<void> {
  const plural = missingChannels.length > 1;
  const text = [
    '<b>🔒 Join Required Channel' + (plural ? 's' : '') + '</b>',
    '',
    `Please join ${plural ? 'all channels' : 'our channel'} below to use the bot and receive files.`,
    'After joining, tap <b>✅ I Joined — Verify</b>.',
  ].join('\n');

  const rows: Array<Array<{ text: string; url?: string; callback_data?: string }>> =
    missingChannels
      .filter((ch) => Boolean(ch.invite_link))
      .map((ch, idx) => [
        {
          text: `🔗 Join ${ch.title || `Channel ${idx + 1}`}`,
          url: ch.invite_link!,
        },
      ]);

  rows.push([
    {
      text: '✅ I Joined — Verify',
      callback_data: `fsub:check:${resumeAction}`,
    },
  ]);

  await tgCall(botToken, 'sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: rows },
  });
}
