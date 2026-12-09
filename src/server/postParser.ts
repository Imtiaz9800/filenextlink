import type { TelegramMessage, TelegramMessageEntity } from './telegramApi.ts';

export interface ParsedChannelPost {
  title: string;
  caption: string;
  thumbnailFileId: string | null;
  videoLink: string | null;
}

const URL_REGEX = /https?:\/\/[^\s<>"')]+/gi;

export function sanitizeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function extractUrlsFromEntities(
  text: string,
  entities?: TelegramMessageEntity[],
): string[] {
  if (!entities?.length) return [];
  const urls: string[] = [];
  for (const entity of entities) {
    if (entity.type === 'text_link' && entity.url) {
      const safe = sanitizeHttpUrl(entity.url);
      if (safe) urls.push(safe);
    } else if (entity.type === 'url') {
      const slice = text.slice(entity.offset, entity.offset + entity.length);
      const safe = sanitizeHttpUrl(slice);
      if (safe) urls.push(safe);
    }
  }
  return urls;
}

function extractUrlsFromKeyboard(msg: TelegramMessage): string[] {
  const rows = msg.reply_markup?.inline_keyboard;
  if (!rows) return [];
  const urls: string[] = [];
  for (const row of rows) {
    for (const btn of row) {
      if (btn.url) {
        const safe = sanitizeHttpUrl(btn.url);
        if (safe) urls.push(safe);
      }
    }
  }
  return urls;
}

function extractThumbnailFileId(msg: TelegramMessage): string | null {
  if (msg.photo && msg.photo.length > 0) {
    // Prefer a balanced resolution (around 600-1280px) so thumbnails load quickly
    const sorted = [...msg.photo].sort((a, b) => a.width - b.width);
    const preferred =
      sorted.find((p) => p.width >= 480) || sorted[sorted.length - 1];
    return preferred.file_id;
  }
  const mediaThumb =
    msg.video?.thumbnail ||
    msg.video?.thumb ||
    msg.animation?.thumbnail ||
    msg.animation?.thumb ||
    msg.document?.thumbnail ||
    msg.document?.thumb;

  return mediaThumb?.file_id || null;
}

const TITLE_MARKER_REGEX = /^(?:[🎬🎥🎞📹📽▶]|(?:title|name|video)\s*[:\-–—])/iu;
const DURATION_ONLY_REGEX =
  /^(?:[\p{Extended_Pictographic}\p{P}\p{S}\p{M}\p{Cf}\s]*|duration\s*[:\-]?\s*)\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:min|mins|sec|hrs?))?$/iu;
const HASHTAGS_ONLY_REGEX = /^(?:#[\p{L}\p{N}_]+[\s,]*)+$/u;

function stripLeadingDecorators(line: string): string {
  return line
    .replace(URL_REGEX, '')
    .replace(/^[\p{Extended_Pictographic}\p{P}\p{S}\p{M}\p{Cf}\s]+/gu, '')
    .replace(/^(?:title|name|video)\s*[:\-–—]\s*/i, '')
    .replace(/^[\p{Extended_Pictographic}\p{P}\p{S}\p{M}\p{Cf}\s]+/gu, '')
    .trim();
}

function isLikelyChannelBanner(cleanedLine: string): boolean {
  if (!cleanedLine) return true;
  // Matches ALL-CAPS brand/channel headers such as "DEVX · FILENEXT VIDEO"
  const letters = cleanedLine.replace(/[^a-zA-Z]/g, '');
  const isAllCaps = letters.length >= 4 && letters === letters.toUpperCase();
  if (isAllCaps && /[·•|/]/.test(cleanedLine)) {
    return true;
  }
  return false;
}

export function extractCleanTitle(rawText: string, fallbackId: number): string {
  const rawLines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  // 1. Prefer lines explicitly marked with a clapper/video emoji or "Title:"
  for (const line of rawLines) {
    if (TITLE_MARKER_REGEX.test(line)) {
      const cleaned = stripLeadingDecorators(line);
      if (cleaned.length >= 2 && !DURATION_ONLY_REGEX.test(cleaned) && !HASHTAGS_ONLY_REGEX.test(cleaned)) {
        return cleaned.slice(0, 220);
      }
    }
  }

  // 2. Collect all meaningful content lines (skip URLs, durations, hashtags)
  const candidates: string[] = [];
  for (const line of rawLines) {
    const withoutUrls = line.replace(URL_REGEX, '').trim();
    if (!withoutUrls) continue;
    if (HASHTAGS_ONLY_REGEX.test(withoutUrls)) continue;
    if (DURATION_ONLY_REGEX.test(withoutUrls)) continue;

    const cleaned = stripLeadingDecorators(withoutUrls);
    if (cleaned.length >= 2 && !HASHTAGS_ONLY_REGEX.test(cleaned) && !DURATION_ONLY_REGEX.test(cleaned)) {
      candidates.push(cleaned);
    }
  }

  // 3. Prefer the first candidate that isn't a channel header banner
  const nonBanner = candidates.find((c) => !isLikelyChannelBanner(c));
  if (nonBanner) {
    return nonBanner.slice(0, 220);
  }

  if (candidates.length > 0) {
    return candidates[0].slice(0, 220);
  }

  return `Post #${fallbackId}`;
}

export function isIndexableChannelPost(msg: TelegramMessage): boolean {
  const hasText = Boolean((msg.caption || msg.text || '').trim());
  const hasMedia = Boolean(
    msg.photo?.length || msg.video || msg.document || msg.animation,
  );
  return hasText || hasMedia;
}

export function parseTelegramChannelPost(
  msg: TelegramMessage,
  fallbackMessageId: number,
): ParsedChannelPost {
  const rawText = (msg.caption || msg.text || '').trim();
  const entities = msg.caption ? msg.caption_entities : msg.entities;

  const entityUrls = extractUrlsFromEntities(rawText, entities);
  const keyboardUrls = extractUrlsFromKeyboard(msg);
  const regexUrls = (rawText.match(URL_REGEX) || [])
    .map((u) => sanitizeHttpUrl(u))
    .filter(Boolean) as string[];

  const allUrls = [...entityUrls, ...keyboardUrls, ...regexUrls];
  const videoLink = allUrls[0] || null;
  const thumbnailFileId = extractThumbnailFileId(msg);
  const title = extractCleanTitle(rawText, fallbackMessageId);

  return {
    title,
    caption: rawText,
    thumbnailFileId,
    videoLink,
  };
}
