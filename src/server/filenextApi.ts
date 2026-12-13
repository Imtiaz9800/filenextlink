import crypto from 'node:crypto';

export const FILENEXT_API_BASE = 'https://videonext.in/api';
export const FILENEXT_V1_BASE = `${FILENEXT_API_BASE}/v1`;
const ONE_REQUEST_MAX_BYTES = 90 * 1024 * 1024; // 90 MB (FileNext /v1/upload limit is 100 MB)

const ALLOWED_FILENEXT_HOSTS = new Set([
  'videonext.in',
  'www.videonext.in',
  'filenext.in',
  'www.filenext.in',
  'openfile.one',
  'www.openfile.one',
]);

const URL_FINDER_REGEX = /https?:\/\/[^\s<>"')]+/gi;

// In-memory cache mapping share token -> resolved source file metadata (1 hour TTL)
const shareTokenCache = new Map<
  string,
  {
    fileId: string;
    name: string;
    size: number;
    mime: string;
    downloadUrl?: string;
    expiresAt: number;
  }
>();

export interface FilenextMeResponse {
  ok: boolean;
  userId?: string;
  keyId?: string;
  keyLabel?: string;
  referredBy?: string | null;
  error?: string;
  status?: number;
}

export interface FilenextDeveloperStats {
  ok: boolean;
  approved?: boolean;
  commissionPercent?: number;
  earningFiles?: number;
  todayMicros?: number;
  last7DaysMicros?: number;
  totalMicros?: number;
  error?: string;
  status?: number;
}

export interface FilenextUploadResult {
  fileId: string;
  name: string;
  size: number;
  mime: string;
  shareUrl: string;
  developerId: string | null;
  developerStatus: string | null;
}

export interface FilenextConvertResult {
  ok: boolean;
  sourceUrl: string;
  sourceFileId?: string;
  convertedUrl?: string;
  fileId?: string;
  name?: string;
  size?: number;
  developerStatus?: string | null;
  error?: string;
  code?: string;
}

export function isValidFilenextApiKey(raw?: string | null): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  return /^fn_live_[A-Za-z0-9_-]{12,160}$/.test(trimmed);
}

export function maskFilenextApiKey(raw?: string | null): string {
  if (!raw) return 'Not set';
  const trimmed = raw.trim();
  if (trimmed.length <= 14) return 'fn_live_••••';
  return `${trimmed.slice(0, 12)}••••${trimmed.slice(-4)}`;
}

export function hashFilenextApiKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey.trim()).digest('hex');
}

export function formatMicrosUsd(micros?: number | null): string {
  const val = Number(micros || 0) / 1_000_000;
  return `$${val.toFixed(2)}`;
}

export function parseFilenextShareUrl(rawUrl?: string | null): {
  url: string;
  token: string;
} | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (!ALLOWED_FILENEXT_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    const match = parsed.pathname.match(/^\/s\/([A-Za-z0-9_-]{3,128})\/?$/);
    if (!match) return null;
    return {
      url: parsed.toString(),
      token: match[1],
    };
  } catch {
    return null;
  }
}

export function extractFilenextShareLinks(
  text?: string | null,
  primaryVideoLink?: string | null,
): Array<{ url: string; token: string }> {
  const seenTokens = new Set<string>();
  const results: Array<{ url: string; token: string }> = [];

  const pushCandidate = (candidate?: string | null) => {
    const parsed = parseFilenextShareUrl(candidate);
    if (parsed && !seenTokens.has(parsed.token)) {
      seenTokens.add(parsed.token);
      results.push(parsed);
    }
  };

  pushCandidate(primaryVideoLink);

  if (text) {
    const matches = text.match(URL_FINDER_REGEX) || [];
    for (const match of matches) {
      pushCandidate(match);
    }
  }

  return results;
}

function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^0\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function sanitizeFileName(rawName: string, fallback = 'video.mp4'): string {
  const cleaned = rawName
    .replace(/[\r\n\t/\\:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
  if (!cleaned) return fallback;
  return cleaned;
}

async function fetchWithRateLimitRetry(
  url: string,
  init: RequestInit,
  maxAttempts = 3,
): Promise<Response> {
  let lastResp: Response | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const resp = await fetch(url, init);
    lastResp = resp;
    if (resp.status === 429 && attempt < maxAttempts) {
      const retryAfter = Number.parseInt(resp.headers.get('retry-after') || '2', 10);
      const waitMs = Math.min(15_000, Math.max(1000, (Number.isFinite(retryAfter) ? retryAfter : 2) * 1000));
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    if (resp.status >= 500 && resp.status < 600 && attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
      continue;
    }
    return resp;
  }
  return lastResp!;
}

export async function verifyFilenextUserKey(apiKey: string): Promise<FilenextMeResponse> {
  const cleanKey = apiKey.trim();
  if (!isValidFilenextApiKey(cleanKey)) {
    return {
      ok: false,
      error: 'Invalid key format. Keys start with fn_live_',
      status: 400,
    };
  }

  try {
    const resp = await fetchWithRateLimitRetry(`${FILENEXT_V1_BASE}/me`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        Accept: 'application/json',
      },
    });
    const data = (await resp.json().catch(() => ({}))) as {
      user_id?: string;
      key_id?: string;
      key_label?: string;
      referred_by?: string | null;
      error?: string;
    };

    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        error: data.error || `API key rejected (HTTP ${resp.status})`,
      };
    }

    return {
      ok: true,
      status: resp.status,
      userId: data.user_id,
      keyId: data.key_id,
      keyLabel: data.key_label,
      referredBy: data.referred_by ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not reach FileNext API',
    };
  }
}

export async function getFilenextDeveloperStats(
  developerApiKey: string,
): Promise<FilenextDeveloperStats> {
  const cleanKey = developerApiKey.trim();
  if (!isValidFilenextApiKey(cleanKey)) {
    return { ok: false, error: 'Invalid Developer API key format.' };
  }

  try {
    const resp = await fetchWithRateLimitRetry(`${FILENEXT_V1_BASE}/developer`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        Accept: 'application/json',
      },
    });
    const data = (await resp.json().catch(() => ({}))) as {
      approved?: boolean;
      commission_percent?: number;
      earning_files?: number;
      today_micros?: number;
      last_7_days_micros?: number;
      total_micros?: number;
      error?: string;
    };

    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        error: data.error || `Developer API check failed (HTTP ${resp.status})`,
      };
    }

    return {
      ok: true,
      status: resp.status,
      approved: Boolean(data.approved),
      commissionPercent: Number(data.commission_percent ?? 7),
      earningFiles: Number(data.earning_files ?? 0),
      todayMicros: Number(data.today_micros ?? 0),
      last7DaysMicros: Number(data.last_7_days_micros ?? 0),
      totalMicros: Number(data.total_micros ?? 0),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not reach FileNext Developer API',
    };
  }
}

interface ResolvedSourceFile {
  fileId: string;
  name: string;
  size: number;
  mime: string;
  downloadUrl?: string;
}

function extractFileMetaFromUnknown(obj: unknown): Partial<ResolvedSourceFile> {
  if (!obj || typeof obj !== 'object') return {};
  const rec = obj as Record<string, unknown>;
  const nested =
    (rec.file && typeof rec.file === 'object' ? (rec.file as Record<string, unknown>) : null) ||
    (rec.node && typeof rec.node === 'object' ? (rec.node as Record<string, unknown>) : null) ||
    (rec.item && typeof rec.item === 'object' ? (rec.item as Record<string, unknown>) : null) ||
    (rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : null);

  const src = nested || rec;
  const fileId =
    typeof src.file_id === 'string'
      ? src.file_id
      : typeof src.id === 'string'
        ? src.id
        : typeof rec.file_id === 'string'
          ? rec.file_id
          : typeof rec.node_id === 'string'
            ? rec.node_id
            : undefined;
  const name =
    typeof src.name === 'string'
      ? src.name
      : typeof src.filename === 'string'
        ? src.filename
        : typeof rec.name === 'string'
          ? rec.name
          : undefined;
  const rawSize = src.size ?? rec.size;
  const size = typeof rawSize === 'number' && Number.isFinite(rawSize) ? rawSize : undefined;
  const mime =
    typeof src.mime === 'string'
      ? src.mime
      : typeof src.mime_type === 'string'
        ? src.mime_type
        : typeof rec.mime === 'string'
          ? rec.mime
          : undefined;
  const downloadUrl =
    typeof src.download_url === 'string'
      ? src.download_url
      : typeof src.content_url === 'string'
        ? src.content_url
        : typeof rec.download_url === 'string'
          ? rec.download_url
          : undefined;

  return { fileId, name, size, mime, downloadUrl };
}

async function lookupFileInAdminDriveByShareToken(
  token: string,
  adminKey: string,
): Promise<ResolvedSourceFile | null> {
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ limit: '200' });
    if (cursor) qs.set('cursor', cursor);

    const resp = await fetchWithRateLimitRetry(`${FILENEXT_V1_BASE}/files?${qs.toString()}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${adminKey}`,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) return null;

    const data = (await resp.json().catch(() => ({}))) as {
      files?: Array<{
        id?: string;
        file_id?: string;
        name?: string;
        size?: number;
        mime?: string;
        share_url?: string;
      }>;
      items?: Array<{
        id?: string;
        file_id?: string;
        name?: string;
        size?: number;
        mime?: string;
        share_url?: string;
      }>;
      next_cursor?: string | null;
      cursor?: string | null;
    };

    const list = Array.isArray(data.files)
      ? data.files
      : Array.isArray(data.items)
        ? data.items
        : [];

    for (const item of list) {
      const parsedShare = parseFilenextShareUrl(item.share_url);
      const id = item.id || item.file_id;
      if (parsedShare && id) {
        // Opportunistically cache every file we scan from the admin drive
        shareTokenCache.set(parsedShare.token, {
          fileId: id,
          name: item.name || 'video.mp4',
          size: Number(item.size || 0),
          mime: item.mime || 'video/mp4',
          expiresAt: Date.now() + 60 * 60_000,
        });
        if (shareTokenCache.size > 5000) {
          const oldest = shareTokenCache.keys().next().value;
          if (oldest) shareTokenCache.delete(oldest);
        }
        if (parsedShare.token === token) {
          return {
            fileId: id,
            name: item.name || 'video.mp4',
            size: Number(item.size || 0),
            mime: item.mime || 'video/mp4',
          };
        }
      }
    }

    const nextCursor = data.next_cursor || data.cursor || null;
    if (!nextCursor || list.length === 0) break;
    cursor = nextCursor;
  }

  return null;
}

async function resolveSourceFileMetadata(
  token: string,
  adminKey: string,
  knownFileId?: string | null,
  fallbackTitle?: string,
): Promise<ResolvedSourceFile | null> {
  const cached = shareTokenCache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      fileId: cached.fileId,
      name: cached.name,
      size: cached.size,
      mime: cached.mime,
      downloadUrl: cached.downloadUrl,
    };
  }

  let fileId = knownFileId?.trim() || undefined;
  let name: string | undefined;
  let size: number | undefined;
  let mime: string | undefined;
  let downloadUrl: string | undefined;

  // 1. Try FileNext public share metadata endpoint (/api/s/{token})
  if (!fileId) {
    try {
      const shareResp = await fetchWithRateLimitRetry(
        `${FILENEXT_API_BASE}/s/${encodeURIComponent(token)}`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${adminKey}`,
          },
        },
      );
      if (shareResp.ok) {
        const shareJson = await shareResp.json().catch(() => null);
        const extracted = extractFileMetaFromUnknown(shareJson);
        if (extracted.fileId) fileId = extracted.fileId;
        if (extracted.name) name = extracted.name;
        if (typeof extracted.size === 'number') size = extracted.size;
        if (extracted.mime) mime = extracted.mime;
        if (extracted.downloadUrl) downloadUrl = extracted.downloadUrl;
      }
    } catch {
      // Fall through to admin drive file scan
    }
  }

  // 2. If we have fileId, enrich via authenticated GET /api/v1/files/{id}
  if (fileId && (!size || !name || !mime)) {
    try {
      const metaResp = await fetchWithRateLimitRetry(
        `${FILENEXT_V1_BASE}/files/${encodeURIComponent(fileId)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${adminKey}`,
            Accept: 'application/json',
          },
        },
      );
      if (metaResp.ok) {
        const metaJson = await metaResp.json().catch(() => null);
        const extracted = extractFileMetaFromUnknown(metaJson);
        if (extracted.name) name = extracted.name;
        if (typeof extracted.size === 'number' && extracted.size > 0) size = extracted.size;
        if (extracted.mime) mime = extracted.mime;
        if (extracted.downloadUrl) downloadUrl = extracted.downloadUrl;
      }
    } catch {
      // Continue with what we have
    }
  }

  // 3. Fallback: scan admin's FileNext drive files matching this share token
  if (!fileId) {
    const found = await lookupFileInAdminDriveByShareToken(token, adminKey);
    if (found) {
      return found;
    }
    return null;
  }

  const resolved: ResolvedSourceFile = {
    fileId,
    name: sanitizeFileName(name || `${fallbackTitle || 'video'}.mp4`),
    size: Number(size || 0),
    mime: mime || 'video/mp4',
    downloadUrl,
  };

  shareTokenCache.set(token, {
    ...resolved,
    expiresAt: Date.now() + 60 * 60_000,
  });

  return resolved;
}

function buildUploadAuthHeaders(
  userApiKey: string,
  developerApiKey?: string | null,
): Record<string, string> {
  const cleanUser = userApiKey.trim();
  const cleanDev = developerApiKey?.trim() || '';
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cleanUser}`,
  };
  if (cleanDev && isValidFilenextApiKey(cleanDev) && cleanDev !== cleanUser) {
    headers['X-FileNext-Developer'] = cleanDev;
  }
  return headers;
}

async function fetchSourceContentStream(
  meta: ResolvedSourceFile,
  adminKey: string,
): Promise<{ response: Response; contentLength: number; contentType: string } | null> {
  const candidates: Array<{ url: string; withAuth: boolean }> = [
    {
      url: `${FILENEXT_API_BASE}/files/${encodeURIComponent(meta.fileId)}/content?download=1`,
      withAuth: true,
    },
    {
      url: `${FILENEXT_API_BASE}/files/${encodeURIComponent(meta.fileId)}/content`,
      withAuth: true,
    },
  ];

  if (meta.downloadUrl && isSafeExternalHttpsUrl(meta.downloadUrl)) {
    candidates.push({ url: meta.downloadUrl, withAuth: false });
  }

  for (const candidate of candidates) {
    try {
      const resp = await fetch(candidate.url, {
        method: 'GET',
        headers: candidate.withAuth ? { Authorization: `Bearer ${adminKey}` } : undefined,
        redirect: 'follow',
      });
      if (!resp.ok || !resp.body) {
        await resp.body?.cancel().catch(() => {});
        continue;
      }

      // Guard against HTML login pages masquerading as binary downloads
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json')) {
        await resp.body.cancel().catch(() => {});
        continue;
      }

      const clHeader = Number.parseInt(resp.headers.get('content-length') || '0', 10);
      const contentLength =
        Number.isFinite(clHeader) && clHeader > 0 ? clHeader : meta.size || 0;

      return {
        response: resp,
        contentLength,
        contentType: ct.split(';')[0].trim() || meta.mime || 'video/mp4',
      };
    } catch {
      // Try next candidate
    }
  }

  return null;
}

export async function uploadBufferToFilenext(params: {
  buffer: Uint8Array;
  fileName: string;
  mime: string;
  userApiKey: string;
  developerApiKey?: string | null;
}): Promise<FilenextUploadResult> {
  const safeName = sanitizeFileName(params.fileName);
  const form = new FormData();
  const blob = new Blob([params.buffer as Uint8Array<ArrayBuffer>], {
    type: params.mime || 'application/octet-stream',
  });
  form.set('file', blob, safeName);
  form.set('name', safeName);

  const resp = await fetchWithRateLimitRetry(`${FILENEXT_V1_BASE}/upload`, {
    method: 'POST',
    headers: buildUploadAuthHeaders(params.userApiKey, params.developerApiKey),
    body: form,
  });

  const data = (await resp.json().catch(() => ({}))) as {
    file_id?: string;
    name?: string;
    size?: number;
    mime?: string;
    share_url?: string;
    developer_id?: string | null;
    developer_status?: string | null;
    error?: string;
  };

  if (!resp.ok || !data.share_url || !data.file_id) {
    throw new Error(data.error || `FileNext upload failed (HTTP ${resp.status})`);
  }

  return {
    fileId: data.file_id,
    name: data.name || safeName,
    size: Number(data.size || params.buffer.byteLength),
    mime: data.mime || params.mime,
    shareUrl: data.share_url,
    developerId: data.developer_id ?? null,
    developerStatus: data.developer_status ?? null,
  };
}

async function uploadStreamChunkedToFilenext(params: {
  stream: ReadableStream<Uint8Array>;
  totalSize: number;
  fileName: string;
  mime: string;
  userApiKey: string;
  developerApiKey?: string | null;
  onProgress?: (percent: number) => void;
}): Promise<FilenextUploadResult> {
  const safeName = sanitizeFileName(params.fileName);
  const authHeaders = buildUploadAuthHeaders(params.userApiKey, params.developerApiKey);

  // Step 1: Start chunked upload (developer commission header is fixed here)
  const startResp = await fetchWithRateLimitRetry(`${FILENEXT_V1_BASE}/uploads`, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: safeName,
      size: params.totalSize,
      mime: params.mime || 'video/mp4',
    }),
  });

  const startData = (await startResp.json().catch(() => ({}))) as {
    upload_id?: string;
    part_size?: number;
    part_count?: number;
    parts?: Array<{ part_number: number; url: string }>;
    error?: string;
  };

  if (
    !startResp.ok ||
    !startData.upload_id ||
    !startData.part_size ||
    !startData.part_count
  ) {
    throw new Error(startData.error || `Could not start chunked upload (HTTP ${startResp.status})`);
  }

  const uploadId = startData.upload_id;
  const partSize = startData.part_size;
  const partCount = startData.part_count;
  const partUrls = new Map<number, string>(
    (startData.parts || []).map((p) => [p.part_number, p.url]),
  );

  const putPart = async (partNumber: number, payload: Uint8Array) => {
    for (let attempt = 1; attempt <= 4; attempt++) {
      let url = partUrls.get(partNumber);
      if (!url) {
        const wanted: number[] = [];
        for (let n = partNumber; n < partNumber + 20 && n <= partCount; n++) {
          wanted.push(n);
        }
        const moreResp = await fetchWithRateLimitRetry(
          `${FILENEXT_V1_BASE}/uploads/${encodeURIComponent(uploadId)}/parts`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${params.userApiKey.trim()}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ part_numbers: wanted }),
          },
        );
        const moreData = (await moreResp.json().catch(() => ({}))) as {
          parts?: Array<{ part_number: number; url: string }>;
          error?: string;
        };
        if (!moreResp.ok || !Array.isArray(moreData.parts)) {
          throw new Error(moreData.error || `Could not fetch signed URL for part ${partNumber}`);
        }
        for (const p of moreData.parts) {
          partUrls.set(p.part_number, p.url);
        }
        url = partUrls.get(partNumber);
      }

      if (!url || !isSafeExternalHttpsUrl(url)) {
        throw new Error(`Invalid signed upload URL for part ${partNumber}`);
      }

      try {
        const putResp = await fetch(url, {
          method: 'PUT',
          body: payload as Uint8Array<ArrayBuffer>,
        });
        if (putResp.ok) {
          return;
        }
        partUrls.delete(partNumber);
        if (attempt === 4) {
          throw new Error(`Uploading part ${partNumber} failed (HTTP ${putResp.status})`);
        }
      } catch (err) {
        partUrls.delete(partNumber);
        if (attempt === 4) throw err;
      }

      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  };

  // Step 2: Stream incoming bytes into exact partSize chunks (constant ~10 MB memory)
  const reader = params.stream.getReader();
  const pendingChunks: Uint8Array[] = [];
  let pendingBytes = 0;
  let currentPart = 1;
  let uploadedBytes = 0;

  const takeBytes = (count: number): Uint8Array => {
    const out = new Uint8Array(count);
    let offset = 0;
    while (offset < count && pendingChunks.length > 0) {
      const head = pendingChunks[0];
      const needed = count - offset;
      if (head.byteLength <= needed) {
        out.set(head, offset);
        offset += head.byteLength;
        pendingChunks.shift();
      } else {
        out.set(head.subarray(0, needed), offset);
        pendingChunks[0] = head.subarray(needed);
        offset += needed;
      }
    }
    pendingBytes -= count;
    return out;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value && value.byteLength > 0) {
        pendingChunks.push(value);
        pendingBytes += value.byteLength;
      }

      while (pendingBytes >= partSize && currentPart < partCount) {
        const partBuf = takeBytes(partSize);
        await putPart(currentPart, partBuf);
        uploadedBytes += partBuf.byteLength;
        currentPart += 1;
        params.onProgress?.(Math.min(99, Math.round((uploadedBytes / params.totalSize) * 100)));
      }

      if (done) break;
    }

    if (pendingBytes > 0) {
      const lastBuf = takeBytes(pendingBytes);
      await putPart(currentPart, lastBuf);
      uploadedBytes += lastBuf.byteLength;
      params.onProgress?.(99);
    }

    // Step 3: Complete chunked upload
    const doneResp = await fetchWithRateLimitRetry(
      `${FILENEXT_V1_BASE}/uploads/${encodeURIComponent(uploadId)}/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.userApiKey.trim()}`,
        },
      },
    );
    const doneData = (await doneResp.json().catch(() => ({}))) as {
      file_id?: string;
      name?: string;
      size?: number;
      mime?: string;
      share_url?: string;
      developer_id?: string | null;
      developer_status?: string | null;
      error?: string;
    };

    if (!doneResp.ok || !doneData.share_url || !doneData.file_id) {
      throw new Error(doneData.error || `Could not complete upload (HTTP ${doneResp.status})`);
    }

    params.onProgress?.(100);
    return {
      fileId: doneData.file_id,
      name: doneData.name || safeName,
      size: Number(doneData.size || params.totalSize),
      mime: doneData.mime || params.mime,
      shareUrl: doneData.share_url,
      developerId: doneData.developer_id ?? null,
      developerStatus: doneData.developer_status ?? null,
    };
  } catch (err) {
    // Clean up unfinished upload on FileNext
    await fetch(`${FILENEXT_V1_BASE}/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${params.userApiKey.trim()}` },
    }).catch(() => {});
    throw err;
  } finally {
    reader.releaseLock();
  }
}

export async function convertFilenextShareLink(params: {
  shareUrl: string;
  userApiKey: string;
  developerApiKey: string;
  fallbackTitle?: string;
  knownFileId?: string | null;
  onProgress?: (percent: number) => void;
}): Promise<FilenextConvertResult> {
  const parsed = parseFilenextShareUrl(params.shareUrl);
  if (!parsed) {
    return {
      ok: false,
      sourceUrl: params.shareUrl,
      code: 'invalid_url',
      error: 'Not a valid FileNext share link.',
    };
  }

  if (!isValidFilenextApiKey(params.userApiKey)) {
    return {
      ok: false,
      sourceUrl: parsed.url,
      code: 'invalid_user_key',
      error: 'Your FileNext API key is invalid. Reconnect it with /key fn_live_...',
    };
  }

  if (!isValidFilenextApiKey(params.developerApiKey)) {
    return {
      ok: false,
      sourceUrl: parsed.url,
      code: 'missing_dev_key',
      error: 'Bot owner has not configured their FileNext Developer API key yet.',
    };
  }

  try {
    const meta = await resolveSourceFileMetadata(
      parsed.token,
      params.developerApiKey,
      params.knownFileId,
      params.fallbackTitle,
    );
    if (!meta) {
      return {
        ok: false,
        sourceUrl: parsed.url,
        code: 'source_not_found',
        error: 'Could not find this file in the source FileNext account.',
      };
    }

    const download = await fetchSourceContentStream(meta, params.developerApiKey);
    if (!download || !download.response.body) {
      return {
        ok: false,
        sourceUrl: parsed.url,
        sourceFileId: meta.fileId,
        code: 'download_failed',
        error: 'Could not read source file bytes from FileNext. Check the admin Developer API key.',
      };
    }

    const totalSize = download.contentLength;
    const mime = download.contentType || meta.mime || 'video/mp4';
    const fileName = sanitizeFileName(
      meta.name || `${params.fallbackTitle || 'video'}.mp4`,
    );

    let uploaded: FilenextUploadResult;
    if (totalSize > ONE_REQUEST_MAX_BYTES) {
      uploaded = await uploadStreamChunkedToFilenext({
        stream: download.response.body,
        totalSize,
        fileName,
        mime,
        userApiKey: params.userApiKey,
        developerApiKey: params.developerApiKey,
        onProgress: params.onProgress,
      });
    } else {
      // Read stream up to ONE_REQUEST_MAX_BYTES for single-request /v1/upload
      const chunks: Uint8Array[] = [];
      let received = 0;
      const reader = download.response.body.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (value && value.byteLength > 0) {
            received += value.byteLength;
            if (received > ONE_REQUEST_MAX_BYTES + 8 * 1024 * 1024) {
              throw new Error('Source file exceeds 100 MB without Content-Length header.');
            }
            chunks.push(value);
          }
          if (done) break;
        }
      } finally {
        reader.releaseLock();
      }
      const fullBuffer = new Uint8Array(received);
      let pos = 0;
      for (const c of chunks) {
        fullBuffer.set(c, pos);
        pos += c.byteLength;
      }

      uploaded = await uploadBufferToFilenext({
        buffer: fullBuffer,
        fileName,
        mime,
        userApiKey: params.userApiKey,
        developerApiKey: params.developerApiKey,
      });
    }

    return {
      ok: true,
      sourceUrl: parsed.url,
      sourceFileId: meta.fileId,
      convertedUrl: uploaded.shareUrl,
      fileId: uploaded.fileId,
      name: uploaded.name,
      size: uploaded.size,
      developerStatus: uploaded.developerStatus,
    };
  } catch (err) {
    return {
      ok: false,
      sourceUrl: parsed.url,
      code: 'convert_failed',
      error: err instanceof Error ? err.message : 'Conversion failed.',
    };
  }
}

export function replaceFilenextUrlsInCaption(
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
  const updated = raw.replace(URL_FINDER_REGEX, (matched) => {
    const parsed = parseFilenextShareUrl(matched);
    if (parsed) {
      const replacement = tokenToNewUrl.get(parsed.token);
      if (replacement) {
        replacedAny = true;
        return replacement;
      }
    }
    return matched;
  });

  if (replacedAny) {
    return updated;
  }

  return `${updated}\n\n${primaryNewUrl}`;
}
