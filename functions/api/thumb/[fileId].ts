import { type CfPagesContext, getBotToken } from '../../_lib/cf';

interface CachedThumb {
  bytes: Uint8Array;
  contentType: string;
  expiresAt: number;
}

interface CfRequestInit extends RequestInit {
  cf?: {
    cacheEverything?: boolean;
    cacheTtl?: number;
  };
}

const FILE_PATH_TTL_MS = 45 * 60_000; // Telegram file_path is valid for >= 1 hour
const THUMB_MEM_TTL_MS = 60 * 60_000;
const MAX_MEM_CACHE_BYTES = 24 * 1024 * 1024; // 24 MB safe LRU budget per isolate
const MAX_SINGLE_CACHEABLE_BYTES = 2 * 1024 * 1024; // Don't hog memory with >2 MB files

const filePathCache = new Map<string, { filePath: string; expiresAt: number }>();
const thumbMemCache = new Map<string, CachedThumb>();
const inFlightFetches = new Map<string, Promise<CachedThumb | null>>();
let thumbMemCacheBytes = 0;

function getCachedThumb(fileId: string): CachedThumb | null {
  const entry = thumbMemCache.get(fileId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    thumbMemCache.delete(fileId);
    thumbMemCacheBytes = Math.max(0, thumbMemCacheBytes - entry.bytes.byteLength);
    return null;
  }
  // Refresh LRU order
  thumbMemCache.delete(fileId);
  thumbMemCache.set(fileId, entry);
  return entry;
}

function setCachedThumb(fileId: string, bytes: Uint8Array, contentType: string): void {
  if (bytes.byteLength > MAX_SINGLE_CACHEABLE_BYTES) return;

  const existing = thumbMemCache.get(fileId);
  if (existing) {
    thumbMemCacheBytes = Math.max(0, thumbMemCacheBytes - existing.bytes.byteLength);
    thumbMemCache.delete(fileId);
  }

  while (thumbMemCacheBytes + bytes.byteLength > MAX_MEM_CACHE_BYTES && thumbMemCache.size > 0) {
    const oldestKey = thumbMemCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = thumbMemCache.get(oldestKey);
    thumbMemCache.delete(oldestKey);
    if (oldest) {
      thumbMemCacheBytes = Math.max(0, thumbMemCacheBytes - oldest.bytes.byteLength);
    }
  }

  thumbMemCache.set(fileId, {
    bytes,
    contentType,
    expiresAt: Date.now() + THUMB_MEM_TTL_MS,
  });
  thumbMemCacheBytes += bytes.byteLength;
}

function detectImageMime(bytes: Uint8Array, headerType: string, filePath: string): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }

  const normalizedHeader = headerType.toLowerCase();
  if (normalizedHeader.startsWith('image/')) {
    return normalizedHeader.split(';')[0].trim();
  }

  const lowerPath = filePath.toLowerCase();
  if (lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerPath.endsWith('.png')) return 'image/png';
  if (lowerPath.endsWith('.webp')) return 'image/webp';
  if (lowerPath.endsWith('.gif')) return 'image/gif';

  return null;
}

async function resolveTelegramFilePath(
  token: string,
  fileId: string,
  bypassCache = false,
): Promise<string | null> {
  const now = Date.now();
  if (!bypassCache) {
    const cached = filePathCache.get(fileId);
    if (cached && cached.expiresAt > now) {
      return cached.filePath;
    }
  }

  const url = `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`;
  const init: CfRequestInit = bypassCache
    ? { method: 'GET', cache: 'no-store' }
    : {
        method: 'GET',
        cf: { cacheEverything: true, cacheTtl: 2700 },
      };

  const resp = await fetch(url, init);
  if (!resp.ok) return null;

  const data = (await resp.json()) as {
    ok?: boolean;
    result?: { file_path?: string };
  };
  const filePath = data?.ok ? data.result?.file_path || '' : '';
  if (!filePath || filePath.includes('..')) {
    return null;
  }

  filePathCache.set(fileId, { filePath, expiresAt: now + FILE_PATH_TTL_MS });
  if (filePathCache.size > 2000) {
    const oldest = filePathCache.keys().next().value;
    if (oldest) filePathCache.delete(oldest);
  }

  return filePath;
}

async function fetchThumbnailFromTelegram(
  token: string,
  fileId: string,
): Promise<CachedThumb | null> {
  let filePath = await resolveTelegramFilePath(token, fileId, false);
  if (!filePath) return null;

  let fileResp = await fetch(
    `https://api.telegram.org/file/bot${token}/${filePath}`,
    {
      method: 'GET',
      cf: { cacheEverything: true, cacheTtl: 2700 },
    } as CfRequestInit,
  );

  // If cached file_path expired early on Telegram's side, refresh once
  if (!fileResp.ok && (fileResp.status === 404 || fileResp.status === 410)) {
    filePathCache.delete(fileId);
    filePath = await resolveTelegramFilePath(token, fileId, true);
    if (!filePath) return null;
    fileResp = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, {
      method: 'GET',
    });
  }

  if (!fileResp.ok) {
    return null;
  }

  const arrayBuf = await fileResp.arrayBuffer();
  const bytes = new Uint8Array(arrayBuf);
  const detectedType = detectImageMime(
    bytes,
    fileResp.headers.get('content-type') || '',
    filePath,
  );

  if (!detectedType) {
    return null;
  }

  const result: CachedThumb = {
    bytes,
    contentType: detectedType,
    expiresAt: Date.now() + THUMB_MEM_TTL_MS,
  };
  setCachedThumb(fileId, bytes, detectedType);
  return result;
}

function buildThumbResponse(
  thumb: CachedThumb,
  etag: string,
  isHead: boolean,
): Response {
  const headers: Record<string, string> = {
    'Content-Type': thumb.contentType,
    'Content-Length': String(thumb.bytes.byteLength),
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    // Telegram file_id values are immutable; cache aggressively in browser & CDN
    'Cache-Control': 'public, max-age=31536000, s-maxage=2592000, immutable',
  };

  if (isHead) {
    return new Response(null, { status: 200, headers });
  }
  return new Response(thumb.bytes as BodyInit, { status: 200, headers });
}

function getEdgeCache(): Cache | null {
  try {
    const cfCaches = caches as unknown as { default?: Cache };
    return cfCaches?.default ?? null;
  } catch {
    return null;
  }
}

export async function onRequestGet(context: CfPagesContext): Promise<Response> {
  const rawFileId = context.params?.fileId;
  const fileId = Array.isArray(rawFileId) ? rawFileId[0] || '' : rawFileId || '';

  if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) {
    return new Response('Invalid file id', { status: 400 });
  }

  const etag = `"${fileId}"`;
  const ifNoneMatch = context.request.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch.includes(etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': 'public, max-age=31536000, s-maxage=2592000, immutable',
      },
    });
  }

  const isHead = context.request.method === 'HEAD';

  // 1. Check in-isolate memory LRU cache first (fastest, <1ms)
  const memHit = getCachedThumb(fileId);
  if (memHit) {
    return buildThumbResponse(memHit, etag, isHead);
  }

  // 2. Check Cloudflare Edge Cache API (active on custom domains)
  const edgeCache = getEdgeCache();
  const cacheKey = new Request(new URL(context.request.url).toString(), { method: 'GET' });
  if (edgeCache) {
    try {
      const edgeHit = await edgeCache.match(cacheKey);
      if (edgeHit) {
        if (isHead) {
          return new Response(null, { status: 200, headers: edgeHit.headers });
        }
        return edgeHit;
      }
    } catch {
      // Ignore edge cache read failures
    }
  }

  const token = getBotToken(context.env);
  if (!token) {
    return new Response('Not available', { status: 404 });
  }

  try {
    // 3. Deduplicate concurrent fetches for the same fileId within this isolate
    let pending = inFlightFetches.get(fileId);
    if (!pending) {
      pending = fetchThumbnailFromTelegram(token, fileId).finally(() => {
        inFlightFetches.delete(fileId);
      });
      inFlightFetches.set(fileId, pending);
    }

    const thumb = await pending;
    if (!thumb) {
      return new Response('Thumbnail not found', {
        status: 404,
        headers: { 'Cache-Control': 'public, max-age=60' },
      });
    }

    const response = buildThumbResponse(thumb, etag, isHead);

    // Populate Cloudflare Edge Cache asynchronously without delaying the response
    if (edgeCache && !isHead) {
      const putPromise = edgeCache.put(cacheKey, response.clone()).catch(() => {});
      if (context.waitUntil) {
        context.waitUntil(putPromise);
      }
    }

    return response;
  } catch (error) {
    console.error('CF GET /api/thumb error:', error);
    return new Response('Thumbnail fetch failed', { status: 502 });
  }
}
