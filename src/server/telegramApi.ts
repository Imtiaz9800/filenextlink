import crypto from 'node:crypto';

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
}

export interface TelegramMessageEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TelegramInlineKeyboardButton {
  text: string;
  url?: string;
  callback_data?: string;
  web_app?: { url: string };
}

export interface TelegramForwardOrigin {
  type: 'channel' | 'user' | 'hidden_user' | 'chat';
  date: number;
  chat?: TelegramChat;
  message_id?: number;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  entities?: TelegramMessageEntity[];
  caption_entities?: TelegramMessageEntity[];
  photo?: TelegramPhotoSize[];
  video?: { file_id: string; thumbnail?: TelegramPhotoSize; thumb?: TelegramPhotoSize };
  document?: { file_id: string; thumbnail?: TelegramPhotoSize; thumb?: TelegramPhotoSize };
  animation?: { file_id: string; thumbnail?: TelegramPhotoSize; thumb?: TelegramPhotoSize };
  reply_markup?: { inline_keyboard?: TelegramInlineKeyboardButton[][] };
  reply_to_message?: TelegramMessage;
  forward_origin?: TelegramForwardOrigin;
  forward_from_chat?: TelegramChat;
  forward_from_message_id?: number;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramInlineQuery {
  id: string;
  from: TelegramUser;
  query: string;
  offset: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  channel_post?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  inline_query?: TelegramInlineQuery;
}

export class TelegramApiError extends Error {
  errorCode: number;
  retryAfter?: number;

  constructor(message: string, errorCode: number, retryAfter?: number) {
    super(message);
    this.name = 'TelegramApiError';
    this.errorCode = errorCode;
    this.retryAfter = retryAfter;
  }
}

export function getBotToken(): string | null {
  const token = process.env.BOT_TOKEN?.trim();
  return token ? token : null;
}

export function getWebhookSecret(): string {
  const explicit = (process.env.TELEGRAM_WEBHOOK_SECRET || 'auto').trim();
  if (explicit && explicit.toLowerCase() !== 'auto' && explicit.toLowerCase() !== 'none') {
    return explicit;
  }
  const token = getBotToken();
  if (token) {
    return crypto.createHash('sha256').update(`webhook:${token}`).digest('hex').slice(0, 48);
  }
  return crypto.randomBytes(24).toString('hex');
}

export async function tgCall<T>(
  method: string,
  payload?: Record<string, unknown>,
  options?: { retryOnFlood?: boolean },
): Promise<T> {
  const token = getBotToken();
  if (!token) {
    throw new TelegramApiError('BOT_TOKEN is not configured on the server.', 503);
  }

  const maxAttempts = options?.retryOnFlood === false ? 1 : 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    });

    const data = (await response.json()) as {
      ok: boolean;
      result?: T;
      description?: string;
      error_code?: number;
      parameters?: { retry_after?: number };
    };

    if (data.ok) {
      return data.result as T;
    }

    const code = data.error_code || response.status;
    const retryAfter = data.parameters?.retry_after;

    if (code === 429 && retryAfter && attempt < maxAttempts) {
      const waitMs = Math.min(60_000, (retryAfter + 1) * 1000);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }

    throw new TelegramApiError(
      data.description || `Telegram API ${method} failed`,
      code,
      retryAfter,
    );
  }

  throw new TelegramApiError(`Telegram API ${method} exceeded retries`, 429);
}

export async function sendMessage(
  chatId: number | string,
  text: string,
  extra?: Record<string, unknown>,
): Promise<TelegramMessage> {
  return tgCall<TelegramMessage>('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...extra,
  });
}

export async function sendPhoto(
  chatId: number | string,
  photo: string,
  caption?: string,
  extra?: Record<string, unknown>,
): Promise<TelegramMessage> {
  return tgCall<TelegramMessage>('sendPhoto', {
    chat_id: chatId,
    photo,
    ...(caption ? { caption: caption.slice(0, 1024), parse_mode: 'HTML' } : {}),
    ...extra,
  });
}

export async function editMessageText(
  chatId: number | string,
  messageId: number,
  text: string,
  extra?: Record<string, unknown>,
): Promise<TelegramMessage | boolean> {
  return tgCall<TelegramMessage | boolean>('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...extra,
  });
}

export async function answerCallbackQuery(
  callbackQueryId: string,
  text?: string,
  showAlert = false,
): Promise<boolean> {
  return tgCall<boolean>('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text,
    show_alert: showAlert,
  });
}

export async function forwardMessage(
  targetChatId: number | string,
  fromChatId: number | string,
  messageId: number,
): Promise<TelegramMessage> {
  return tgCall<TelegramMessage>('forwardMessage', {
    chat_id: targetChatId,
    from_chat_id: fromChatId,
    message_id: messageId,
    disable_notification: true,
  });
}

export async function copyMessage(
  targetChatId: number | string,
  fromChatId: number | string,
  messageId: number,
  extra?: Record<string, unknown>,
): Promise<{ message_id: number }> {
  return tgCall<{ message_id: number }>('copyMessage', {
    chat_id: targetChatId,
    from_chat_id: fromChatId,
    message_id: messageId,
    ...extra,
  });
}

export async function deleteMessage(
  chatId: number | string,
  messageId: number,
): Promise<boolean> {
  return tgCall<boolean>('deleteMessage', {
    chat_id: chatId,
    message_id: messageId,
  });
}

export async function deleteMessages(
  chatId: number | string,
  messageIds: number[],
): Promise<boolean> {
  const uniqueIds = Array.from(
    new Set(messageIds.filter((id) => Number.isInteger(id) && id > 0)),
  );
  if (uniqueIds.length === 0) return true;

  for (let i = 0; i < uniqueIds.length; i += 100) {
    const chunk = uniqueIds.slice(i, i + 100);
    try {
      await tgCall<boolean>('deleteMessages', {
        chat_id: chatId,
        message_ids: chunk,
      });
    } catch {
      for (const msgId of chunk) {
        await deleteMessage(chatId, msgId).catch(() => {});
      }
    }
  }
  return true;
}

export async function getFilePath(fileId: string): Promise<string | null> {
  const res = await tgCall<{ file_id: string; file_path?: string }>('getFile', {
    file_id: fileId,
  });
  return res.file_path || null;
}

export async function getMe(): Promise<TelegramUser> {
  return tgCall<TelegramUser>('getMe');
}

export interface TelegramChatInfo extends TelegramChat {
  invite_link?: string;
}

export interface TelegramChatMember {
  status: 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked';
  is_member?: boolean;
  can_post_messages?: boolean;
  user?: TelegramUser;
}

export async function getChat(chatId: number | string): Promise<TelegramChatInfo> {
  return tgCall<TelegramChatInfo>('getChat', { chat_id: chatId });
}

export async function getChatMember(
  chatId: number | string,
  userId: number,
): Promise<TelegramChatMember> {
  return tgCall<TelegramChatMember>(
    'getChatMember',
    { chat_id: chatId, user_id: userId },
    { retryOnFlood: false },
  );
}

export async function createChatInviteLink(
  chatId: number | string,
  name?: string,
): Promise<{ invite_link: string }> {
  return tgCall<{ invite_link: string }>('createChatInviteLink', {
    chat_id: chatId,
    ...(name ? { name: name.slice(0, 32) } : {}),
  });
}

export async function exportChatInviteLink(chatId: number | string): Promise<string> {
  return tgCall<string>('exportChatInviteLink', { chat_id: chatId });
}

export async function setWebhook(url: string, secretToken: string): Promise<boolean> {
  return tgCall<boolean>('setWebhook', {
    url,
    secret_token: secretToken,
    allowed_updates: ['message', 'channel_post', 'callback_query', 'inline_query'],
    drop_pending_updates: false,
  });
}

export async function deleteWebhook(): Promise<boolean> {
  return tgCall<boolean>('deleteWebhook', { drop_pending_updates: false });
}

export async function getUpdates(
  offset: number,
  timeout = 25,
): Promise<TelegramUpdate[]> {
  return tgCall<TelegramUpdate[]>(
    'getUpdates',
    {
      offset,
      timeout,
      allowed_updates: ['message', 'channel_post', 'callback_query', 'inline_query'],
    },
    { retryOnFlood: false },
  );
}

export async function setMyCommands(
  commands: Array<{ command: string; description: string }>,
): Promise<boolean> {
  return tgCall<boolean>('setMyCommands', { commands });
}

export async function setChatMenuButton(webAppUrl: string): Promise<boolean> {
  return tgCall<boolean>('setChatMenuButton', {
    menu_button: {
      type: 'web_app',
      text: 'Catalog',
      web_app: { url: webAppUrl },
    },
  });
}

export interface VerifiedInitData {
  user: TelegramUser;
  authDate: number;
}

/**
 * Verifies Telegram Mini App window.Telegram.WebApp.initData using HMAC-SHA256
 * as specified at https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function verifyTelegramInitData(initData: string): VerifiedInitData | null {
  const token = getBotToken();
  if (!token || !initData || initData.length > 8192) {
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

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(token)
      .digest();
    const computedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const a = Buffer.from(computedHash, 'hex');
    const b = Buffer.from(hash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const authDate = Number.parseInt(params.get('auth_date') || '0', 10);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!authDate || nowSec - authDate > 86400) {
      return null;
    }

    const userRaw = params.get('user');
    if (!userRaw) return null;
    const user = JSON.parse(userRaw) as TelegramUser;
    if (!user || typeof user.id !== 'number') return null;

    return { user, authDate };
  } catch {
    return null;
  }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
