import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import {
  createBulkBatch,
  ensureSchema,
  getPostById,
  getPostsByIds,
  getSetting,
  hasDatabase,
  isUserBanned,
  listCategories,
  listPosts,
  reparseAllPostTitles,
  setSetting,
  toCatalogCategory,
  toCatalogPost,
  upsertBotUser,
} from './src/server/db.ts';
import { extractCleanTitle } from './src/server/postParser.ts';
import {
  deliverPostsToTelegramUser,
  getMissingForceSubChannels,
  processTelegramUpdate,
  sendForceSubPrompt,
  sendNewUserLog,
  setBotRuntimeUsername,
  startAutoDeleteSweeper,
} from './src/server/bot.ts';
import {
  type TelegramUpdate,
  deleteWebhook,
  getBotToken,
  getFilePath,
  getMe,
  getUpdates,
  getWebhookSecret,
  setChatMenuButton,
  setMyCommands,
  setWebhook,
  verifyTelegramInitData,
} from './src/server/telegramApi.ts';
import {
  type DeliverResponse,
  MAX_BULK_SELECTION,
  type PaginatedPostsResponse,
} from './src/shared/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const isProduction = process.env.NODE_ENV === 'production';

// Caches for fast thumbnail serving (Telegram file_id values are immutable)
const thumbPathCache = new Map<string, { filePath: string; expiresAt: number }>();
const thumbBufferCache = new Map<
  string,
  { buffer: Buffer; contentType: string; expiresAt: number }
>();
const inFlightThumbFetches = new Map<
  string,
  Promise<{ buffer: Buffer; contentType: string } | null>
>();
let thumbBufferCacheBytes = 0;
const MAX_THUMB_BUFFER_CACHE_BYTES = 48 * 1024 * 1024; // 48 MB LRU budget

function getCachedThumbBuffer(fileId: string) {
  const hit = thumbBufferCache.get(fileId);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    thumbBufferCache.delete(fileId);
    thumbBufferCacheBytes = Math.max(0, thumbBufferCacheBytes - hit.buffer.byteLength);
    return null;
  }
  // Refresh LRU recency
  thumbBufferCache.delete(fileId);
  thumbBufferCache.set(fileId, hit);
  return hit;
}

function setCachedThumbBuffer(fileId: string, buffer: Buffer, contentType: string) {
  if (buffer.byteLength > 2 * 1024 * 1024) return;
  const existing = thumbBufferCache.get(fileId);
  if (existing) {
    thumbBufferCacheBytes = Math.max(0, thumbBufferCacheBytes - existing.buffer.byteLength);
    thumbBufferCache.delete(fileId);
  }
  while (
    thumbBufferCacheBytes + buffer.byteLength > MAX_THUMB_BUFFER_CACHE_BYTES &&
    thumbBufferCache.size > 0
  ) {
    const oldestKey = thumbBufferCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = thumbBufferCache.get(oldestKey);
    thumbBufferCache.delete(oldestKey);
    if (oldest) {
      thumbBufferCacheBytes = Math.max(0, thumbBufferCacheBytes - oldest.buffer.byteLength);
    }
  }
  thumbBufferCache.set(fileId, {
    buffer,
    contentType,
    expiresAt: Date.now() + 60 * 60_000,
  });
  thumbBufferCacheBytes += buffer.byteLength;
}

function parseOptionalBotUsername(raw: string): string | null {
  const clean = raw.trim().replace(/^@/, '');
  if (!clean || clean.toLowerCase() === 'auto' || clean.toLowerCase() === 'none') {
    return null;
  }
  return clean;
}

let resolvedBotUsername: string | null = parseOptionalBotUsername(
  process.env.BOT_USERNAME || 'auto',
);
if (resolvedBotUsername) {
  setBotRuntimeUsername(resolvedBotUsername);
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

let pollingActive = false;

function resolveOptionalWebhookUrl(): string | null {
  const explicitWebhook = (process.env.WEBHOOK_URL || 'none').trim();
  if (explicitWebhook && explicitWebhook.toLowerCase() !== 'none') {
    try {
      const parsed = new URL(explicitWebhook);
      if (parsed.protocol === 'https:') {
        return parsed.toString();
      }
      console.warn('Ignoring WEBHOOK_URL because it must use https://');
    } catch {
      console.warn('Ignoring invalid WEBHOOK_URL');
    }
  }

  const botMode = (process.env.BOT_MODE || 'polling').trim().toLowerCase();
  const appUrl = (process.env.APP_URL || 'none').trim();
  if (botMode === 'webhook' && appUrl && appUrl.startsWith('https://')) {
    return `${appUrl.replace(/\/$/, '')}/api/telegram/webhook`;
  }

  return null;
}

async function initTelegramTransport(): Promise<void> {
  const token = getBotToken();
  if (!token) {
    return;
  }

  try {
    const me = await getMe();
    if (me.username) {
      resolvedBotUsername = me.username;
      setBotRuntimeUsername(me.username);
    }

    await setMyCommands([
      { command: 'start', description: 'Open catalog or start bot' },
      { command: 'search', description: 'Search posts by title' },
      { command: 'recent', description: 'Browse recent posts' },
      { command: 'random', description: 'Get 10 random posts' },
      { command: 'api', description: 'Connect your FileNext API key' },
      { command: 'channels', description: 'Set your own delivery channels' },
      { command: 'convert', description: 'Convert a FileNext link to yours' },
      { command: 'admin', description: 'Admin control panel' },
    ]).catch(() => {});

    const appUrl = (process.env.APP_URL || 'none').trim();
    if (appUrl && appUrl.startsWith('https://')) {
      const cleanUrl = appUrl.replace(/\/$/, '');
      await setChatMenuButton(cleanUrl).catch(() => {});
    }

    const webhookUrl = resolveOptionalWebhookUrl();
    if (webhookUrl) {
      pollingActive = false;
      await setWebhook(webhookUrl, getWebhookSecret());
      console.log(`Telegram bot running in webhook mode at ${webhookUrl}`);
      return;
    }

    // Default: Long Polling
    await deleteWebhook().catch(() => {});
    if (!pollingActive) {
      pollingActive = true;
      console.log('Telegram bot started in long-polling mode.');
      void startPollingLoop();
    }
  } catch (err) {
    console.error('Telegram bot startup warning:', err);
  }
}

async function startPollingLoop(): Promise<void> {
  let offset = 0;
  while (pollingActive && getBotToken()) {
    try {
      const updates = await getUpdates(offset, 25);
      for (const update of updates) {
        offset = update.update_id + 1;
        await processTelegramUpdate(update);
      }
    } catch (err) {
      console.error('Telegram polling error:', err);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

let stopAutoDeleteSweeper: (() => void) | null = null;

process.once('SIGINT', () => {
  pollingActive = false;
  stopAutoDeleteSweeper?.();
});
process.once('SIGTERM', () => {
  pollingActive = false;
  stopAutoDeleteSweeper?.();
});

async function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // CORS for split frontend hosting (e.g. Cloudflare Pages catalog calling this bot API server)
  const rawCorsOrigins = (process.env.CORS_ORIGINS || '*').trim();
  const allowAllOrigins = rawCorsOrigins === '*' || rawCorsOrigins.toLowerCase() === 'none';
  const allowedOriginSet = new Set<string>();
  if (!allowAllOrigins) {
    for (const entry of rawCorsOrigins.split(',')) {
      const cleaned = entry.trim().replace(/\/$/, '');
      if (cleaned) allowedOriginSet.add(cleaned);
    }
    const configuredAppUrl = (process.env.APP_URL || 'none').trim();
    if (configuredAppUrl && configuredAppUrl.startsWith('https://')) {
      try {
        allowedOriginSet.add(new URL(configuredAppUrl).origin);
      } catch {
        // Ignore invalid APP_URL
      }
    }
  }

  app.use('/api', (req: Request, res: Response, next) => {
    // Webhook is server-to-server from Telegram; skip browser CORS headers
    if (req.path === '/telegram/webhook') {
      next();
      return;
    }

    const origin = req.headers.origin;
    if (allowAllOrigins) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (origin && allowedOriginSet.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Telegram-Init-Data');
    res.setHeader('Access-Control-Max-Age', '86400');

    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }

    next();
  });

  // 1. Public Catalog API (paginated + search + category filter)
  app.get('/api/posts', async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
      const page = Number.parseInt(String(req.query.page || '1'), 10) || 1;
      const limit = Number.parseInt(String(req.query.limit || '24'), 10) || 24;
      const rawCat = Number.parseInt(String(req.query.category || ''), 10);
      const categoryId = Number.isInteger(rawCat) && rawCat > 0 ? rawCat : null;

      const [result, rawCategories] = await Promise.all([
        listPosts({ query: q, categoryId, page, limit }),
        listCategories(),
      ]);
      const payload: PaginatedPostsResponse = {
        items: result.items.map(toCatalogPost),
        categories: rawCategories.map(toCatalogCategory),
        page: result.page,
        limit: result.limit,
        total: result.total,
        hasMore: result.page * result.limit < result.total,
        botUsername: resolvedBotUsername,
      };
      res.json(payload);
    } catch (error) {
      console.error('GET /api/posts error:', error);
      res.status(500).json({ error: 'Unable to load catalog.' });
    }
  });

  // 2. Secure Telegram Thumbnail Proxy (hides BOT_TOKEN, LRU + ETag + immutable caching)
  app.get('/api/thumb/:fileId', async (req: Request, res: Response) => {
    const fileId = String(req.params.fileId || '');
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) {
      res.status(400).send('Invalid file id');
      return;
    }

    const etag = `"${fileId}"`;
    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.includes(etag)) {
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.sendStatus(304);
      return;
    }

    const memHit = getCachedThumbBuffer(fileId);
    if (memHit) {
      res.setHeader('Content-Type', memHit.contentType);
      res.setHeader('ETag', etag);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(memHit.buffer);
      return;
    }

    const token = getBotToken();
    if (!token) {
      res.status(404).send('Not available');
      return;
    }

    try {
      let pending = inFlightThumbFetches.get(fileId);
      if (!pending) {
        pending = (async () => {
          const now = Date.now();
          let cached = thumbPathCache.get(fileId);
          if (!cached || cached.expiresAt < now) {
            const filePath = await getFilePath(fileId);
            if (!filePath || filePath.includes('..')) {
              return null;
            }
            cached = { filePath, expiresAt: now + 45 * 60_000 };
            thumbPathCache.set(fileId, cached);
            if (thumbPathCache.size > 2000) {
              const oldest = thumbPathCache.keys().next().value;
              if (oldest) thumbPathCache.delete(oldest);
            }
          }

          let fileResp = await fetch(
            `https://api.telegram.org/file/bot${token}/${cached.filePath}`,
          );
          if (!fileResp.ok && (fileResp.status === 404 || fileResp.status === 410)) {
            thumbPathCache.delete(fileId);
            const freshPath = await getFilePath(fileId);
            if (!freshPath || freshPath.includes('..')) {
              return null;
            }
            cached = { filePath: freshPath, expiresAt: Date.now() + 45 * 60_000 };
            thumbPathCache.set(fileId, cached);
            fileResp = await fetch(
              `https://api.telegram.org/file/bot${token}/${cached.filePath}`,
            );
          }

          if (!fileResp.ok) {
            thumbPathCache.delete(fileId);
            return null;
          }

          const buffer = Buffer.from(await fileResp.arrayBuffer());
          const headerType = (fileResp.headers.get('content-type') || '').toLowerCase();

          let detectedType: string | null = null;
          if (
            buffer.length >= 3 &&
            buffer[0] === 0xff &&
            buffer[1] === 0xd8 &&
            buffer[2] === 0xff
          ) {
            detectedType = 'image/jpeg';
          } else if (
            buffer.length >= 4 &&
            buffer[0] === 0x89 &&
            buffer[1] === 0x50 &&
            buffer[2] === 0x4e &&
            buffer[3] === 0x47
          ) {
            detectedType = 'image/png';
          } else if (
            buffer.length >= 12 &&
            buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
            buffer.subarray(8, 12).toString('ascii') === 'WEBP'
          ) {
            detectedType = 'image/webp';
          } else if (
            buffer.length >= 6 &&
            (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
              buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
          ) {
            detectedType = 'image/gif';
          } else if (headerType.startsWith('image/')) {
            detectedType = headerType.split(';')[0].trim();
          } else {
            const lowerPath = cached.filePath.toLowerCase();
            if (lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg')) {
              detectedType = 'image/jpeg';
            } else if (lowerPath.endsWith('.png')) {
              detectedType = 'image/png';
            } else if (lowerPath.endsWith('.webp')) {
              detectedType = 'image/webp';
            } else if (lowerPath.endsWith('.gif')) {
              detectedType = 'image/gif';
            }
          }

          if (!detectedType) {
            return null;
          }

          setCachedThumbBuffer(fileId, buffer, detectedType);
          return { buffer, contentType: detectedType };
        })().finally(() => {
          inFlightThumbFetches.delete(fileId);
        });
        inFlightThumbFetches.set(fileId, pending);
      }

      const result = await pending;
      if (!result) {
        res.status(404).send('Thumbnail unavailable');
        return;
      }

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('ETag', etag);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(result.buffer);
    } catch (error) {
      console.error('Thumbnail proxy error:', error);
      res.status(502).send('Thumbnail fetch failed');
    }
  });

  async function ensureBotUsername(): Promise<string | null> {
    if (resolvedBotUsername) return resolvedBotUsername;
    if (!getBotToken()) return null;
    try {
      const me = await getMe();
      if (me.username) {
        resolvedBotUsername = me.username;
        setBotRuntimeUsername(me.username);
      }
    } catch {
      // Ignore transient lookup failure
    }
    return resolvedBotUsername;
  }

  // 3. Single Post Delivery to User's Telegram Chat
  app.post('/api/deliver', async (req: Request, res: Response) => {
    try {
      const postId = Number(req.body?.postId);
      if (!Number.isInteger(postId) || postId <= 0) {
        res.status(400).json({ error: 'Invalid postId' });
        return;
      }

      const post = await getPostById(postId);
      if (!post) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }

      const initDataRaw =
        String(req.headers['x-telegram-init-data'] || '').trim() ||
        (typeof req.body?.initData === 'string' ? req.body.initData.trim() : '');
      const verified = verifyTelegramInitData(initDataRaw);
      const botUsername = await ensureBotUsername();

      if (verified) {
        const { isNew } = await upsertBotUser(verified.user);
        if (isNew) {
          void sendNewUserLog(verified.user, 'Mini App');
        }
        if (await isUserBanned(verified.user.id)) {
          res.status(403).json({ error: 'Your account is restricted.' });
          return;
        }

        const missingFsub = await getMissingForceSubChannels(verified.user.id);
        if (missingFsub.length > 0) {
          if (botUsername) {
            const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=post_${post.id}`;
            const payload: DeliverResponse = {
              ok: true,
              deliveredCount: 1,
              deepLink,
              mode: 'deeplink',
              message: 'Join the required channel(s) in Telegram first to unlock this file',
            };
            res.json(payload);
            return;
          }
          await sendForceSubPrompt(verified.user.id, missingFsub, `post:${post.id}`).catch(
            () => {},
          );
          res.status(403).json({
            error: 'Please join the required channel(s) in Telegram first.',
          });
          return;
        }

        const result = await deliverPostsToTelegramUser(
          verified.user.id,
          [post.id],
          'miniapp',
          verified.user,
        );
        if (result.delivered > 0) {
          const msg =
            result.channelDelivered > 0
              ? result.converted > 0
                ? 'Converted & posted to your channel'
                : 'Posted to your channel'
              : result.converted > 0
                ? 'Converted & sent to your Telegram chat'
                : 'Sent to your Telegram chat';
          const payload: DeliverResponse = {
            ok: true,
            deliveredCount: result.delivered,
            failedCount: result.failed,
            mode: 'telegram',
            message: msg,
          };
          res.json(payload);
          return;
        }

        // User may not have pressed Start in the bot yet -> provide one-tap deep link
        if (botUsername) {
          const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=post_${post.id}`;
          const payload: DeliverResponse = {
            ok: true,
            deliveredCount: 1,
            deepLink,
            mode: 'deeplink',
            message: 'Tap Open in Telegram to start the bot and receive this post',
          };
          res.json(payload);
          return;
        }

        res.status(422).json({
          ok: false,
          deliveredCount: 0,
          failedCount: 1,
          mode: 'telegram',
          message: 'Open the bot and press Start first, then try again.',
        } satisfies DeliverResponse);
        return;
      }

      // Opened outside Telegram Mini App -> generate deep link if bot username is configured
      if (botUsername) {
        const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=post_${post.id}`;
        const payload: DeliverResponse = {
          ok: true,
          deliveredCount: 1,
          deepLink,
          mode: 'deeplink',
          message: 'Open in Telegram to receive this post',
        };
        res.json(payload);
        return;
      }

      // Preview mode when BOT_TOKEN / BOT_USERNAME is not configured yet
      const payload: DeliverResponse = {
        ok: true,
        deliveredCount: 1,
        mode: 'preview',
        message: `"${post.title}" queued for Telegram delivery`,
      };
      res.json(payload);
    } catch (error) {
      console.error('POST /api/deliver error:', error);
      res.status(500).json({ error: 'Delivery failed. Please try again.' });
    }
  });

  // 4. Bulk Delivery (up to 20 posts) to User's Telegram Chat
  app.post('/api/deliver/bulk', async (req: Request, res: Response) => {
    try {
      const rawIds = req.body?.postIds;
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        res.status(400).json({ error: 'Select at least 1 post.' });
        return;
      }
      if (rawIds.length > MAX_BULK_SELECTION) {
        res.status(400).json({
          error: `Maximum ${MAX_BULK_SELECTION} posts allowed per batch.`,
        });
        return;
      }

      const postIds = Array.from(
        new Set(
          rawIds
            .map((v) => Number(v))
            .filter((n) => Number.isInteger(n) && n > 0),
        ),
      ).slice(0, MAX_BULK_SELECTION);

      if (postIds.length === 0) {
        res.status(400).json({ error: 'No valid post IDs provided.' });
        return;
      }

      const posts = await getPostsByIds(postIds);
      if (posts.length === 0) {
        res.status(404).json({ error: 'Selected posts were not found.' });
        return;
      }

      const initDataRaw =
        String(req.headers['x-telegram-init-data'] || '').trim() ||
        (typeof req.body?.initData === 'string' ? req.body.initData.trim() : '');
      const verified = verifyTelegramInitData(initDataRaw);
      const botUsername = await ensureBotUsername();

      if (verified) {
        const { isNew } = await upsertBotUser(verified.user);
        if (isNew) {
          void sendNewUserLog(verified.user, 'Mini App');
        }
        if (await isUserBanned(verified.user.id)) {
          res.status(403).json({ error: 'Your account is restricted.' });
          return;
        }

        const missingFsub = await getMissingForceSubChannels(verified.user.id);
        if (missingFsub.length > 0) {
          const batchToken = await createBulkBatch(posts.map((p) => p.id));
          if (botUsername) {
            const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=batch_${batchToken}`;
            const payload: DeliverResponse = {
              ok: true,
              deliveredCount: posts.length,
              deepLink,
              mode: 'deeplink',
              message: 'Join the required channel(s) in Telegram first to unlock these files',
            };
            res.json(payload);
            return;
          }
          await sendForceSubPrompt(verified.user.id, missingFsub, `batch:${batchToken}`).catch(
            () => {},
          );
          res.status(403).json({
            error: 'Please join the required channel(s) in Telegram first.',
          });
          return;
        }

        const result = await deliverPostsToTelegramUser(
          verified.user.id,
          posts.map((p) => p.id),
          'miniapp',
          verified.user,
        );
        if (result.delivered > 0) {
          const plural = result.delivered === 1 ? '' : 's';
          const msg =
            result.channelDelivered === result.delivered
              ? result.converted > 0
                ? `Converted & posted ${result.delivered} post${plural} to your channel(s)`
                : `Posted ${result.delivered} post${plural} to your channel(s)`
              : result.channelDelivered > 0
                ? `Delivered ${result.delivered} post${plural} (${result.channelDelivered} to your channel(s))`
                : result.converted > 0
                  ? `Converted & sent ${result.delivered} post${plural} to your Telegram chat`
                  : `Sent ${result.delivered} post${plural} to your Telegram chat`;
          const payload: DeliverResponse = {
            ok: true,
            deliveredCount: result.delivered,
            failedCount: result.failed,
            mode: 'telegram',
            message: msg,
          };
          res.json(payload);
          return;
        }

        if (botUsername) {
          const batchToken = await createBulkBatch(posts.map((p) => p.id));
          const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=batch_${batchToken}`;
          const payload: DeliverResponse = {
            ok: true,
            deliveredCount: posts.length,
            deepLink,
            mode: 'deeplink',
            message: `Tap Open in Telegram to receive ${posts.length} post${posts.length === 1 ? '' : 's'}`,
          };
          res.json(payload);
          return;
        }

        res.status(422).json({
          ok: false,
          deliveredCount: 0,
          failedCount: posts.length,
          mode: 'telegram',
          message: 'Open the bot and press Start first, then try again.',
        } satisfies DeliverResponse);
        return;
      }

      if (botUsername) {
        const batchToken = await createBulkBatch(posts.map((p) => p.id));
        const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=batch_${batchToken}`;
        const payload: DeliverResponse = {
          ok: true,
          deliveredCount: posts.length,
          deepLink,
          mode: 'deeplink',
          message: `Open in Telegram to receive ${posts.length} post${posts.length === 1 ? '' : 's'}`,
        };
        res.json(payload);
        return;
      }

      const payload: DeliverResponse = {
        ok: true,
        deliveredCount: posts.length,
        mode: 'preview',
        message: `${posts.length} post${posts.length === 1 ? '' : 's'} queued for Telegram delivery`,
      };
      res.json(payload);
    } catch (error) {
      console.error('POST /api/deliver/bulk error:', error);
      res.status(500).json({ error: 'Bulk delivery failed. Please try again.' });
    }
  });

  // 5. Telegram Webhook Endpoint (verified with secret header)
  app.post('/api/telegram/webhook', async (req: Request, res: Response) => {
    const incomingSecret = String(
      req.headers['x-telegram-bot-api-secret-token'] || '',
    );
    const expectedSecret = getWebhookSecret();

    if (!incomingSecret || !timingSafeStringEqual(incomingSecret, expectedSecret)) {
      res.status(401).json({ error: 'Unauthorized webhook' });
      return;
    }

    // Respond 200 immediately so Telegram doesn't retry while indexing/delivering
    res.sendStatus(200);

    const update = req.body as TelegramUpdate;
    if (update && typeof update.update_id === 'number') {
      void processTelegramUpdate(update);
    }
  });

  const distPath = path.resolve(__dirname, 'dist');
  const distIndexPath = path.join(distPath, 'index.html');
  const isDevLifecycle = process.env.npm_lifecycle_event === 'dev';
  const serveBuiltAssets = isProduction || (!isDevLifecycle && fs.existsSync(distIndexPath));

  if (serveBuiltAssets) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(distIndexPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Filenext server listening on http://0.0.0.0:${PORT}`);
    if (hasDatabase()) {
      void ensureSchema()
        .then(async () => {
          const migrated = await getSetting('title_parser_v2_migrated');
          if (migrated !== 'true') {
            const res = await reparseAllPostTitles(extractCleanTitle);
            await setSetting('title_parser_v2_migrated', 'true');
            console.log(`Reparsed ${res.updated}/${res.total} post titles.`);
          }
        })
        .catch((err) => {
          console.error('Cloudflare D1 schema init deferred error:', err);
        });
    }
    void initTelegramTransport();
    stopAutoDeleteSweeper = startAutoDeleteSweeper();
  });
}

void createApp();
