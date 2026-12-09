import {
  clearAllPosts,
  deletePostById,
  findPostByChannelMessage,
  getAllActiveUserIds,
  getAutoDeleteMinutes,
  getBulkBatch,
  getConfiguredDbChannelId,
  getConfiguredSourceChannelId,
  getHighestSourceMessageId,
  getPostById,
  getPostsByIds,
  getStats,
  isAutoIndexEnabled,
  isUserBanned,
  listPosts,
  logDeliveries,
  popDueScheduledDeletes,
  reparseAllPostTitles,
  scheduleMessagesForDeletion,
  setSetting,
  setUserBanned,
  updatePostTitle,
  upsertBotUser,
  upsertPost,
} from './db.ts';
import {
  cancelActiveIndexJob,
  getActiveIndexJob,
  startSessionlessIndexJob,
} from './indexer.ts';
import {
  extractCleanTitle,
  isIndexableChannelPost,
  parseTelegramChannelPost,
} from './postParser.ts';
import {
  TelegramApiError,
  type TelegramCallbackQuery,
  type TelegramInlineKeyboardButton,
  type TelegramInlineQuery,
  type TelegramMessage,
  type TelegramUpdate,
  answerCallbackQuery,
  copyMessage,
  deleteMessage,
  deleteMessages,
  editMessageText,
  escapeHtml,
  forwardMessage,
  getBotToken,
  sendMessage,
  tgCall,
} from './telegramApi.ts';
import { type DbPostRecord, MAX_BULK_SELECTION } from '../shared/types.ts';

interface PendingForwardTarget {
  sourceChatId: string;
  sourceTitle: string;
  lastMessageId: number;
  createdAt: number;
}

type PendingAdminAction =
  | { type: 'setdb' }
  | { type: 'setsource' }
  | { type: 'index_range' }
  | { type: 'autodelete_custom' }
  | { type: 'edit_post_id' }
  | { type: 'edit_post_title'; postId: number }
  | { type: 'delete_post_id' }
  | { type: 'delete_by_id' }
  | { type: 'ban_user_id' }
  | { type: 'unban_user_id' }
  | { type: 'broadcast' };

function parsePostIdInput(raw: string): number | null {
  const cleaned = raw.trim();
  const match = cleaned.match(/^(?:#\s*|post_)?(\d+)$/i);
  if (!match) return null;
  const id = Number.parseInt(match[1], 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const pendingForwardByAdmin = new Map<number, PendingForwardTarget>();
const pendingAdminAction = new Map<number, PendingAdminAction>();
const searchCache = new Map<string, string>();
let searchCacheSeq = 0;

function storeSearchQuery(query: string): string {
  searchCacheSeq = (searchCacheSeq + 1) % 10000;
  const key = String(searchCacheSeq);
  searchCache.set(key, query);
  if (searchCache.size > 400) {
    const firstKey = searchCache.keys().next().value;
    if (firstKey) searchCache.delete(firstKey);
  }
  return key;
}

export function getAdminIds(): Set<number> {
  const raw = process.env.ADMIN_IDS || '';
  const ids = raw
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((id) => Number.isFinite(id) && id > 0);
  return new Set(ids);
}

export function isAdmin(userId?: number): boolean {
  if (!userId) return false;
  return getAdminIds().has(userId);
}

let runtimeBotUsername: string | null = null;

export function setBotRuntimeUsername(username: string): void {
  const clean = username.trim().replace(/^@/, '');
  if (clean && clean.toLowerCase() !== 'auto' && clean.toLowerCase() !== 'none') {
    runtimeBotUsername = clean;
  }
}

function getEffectiveBotUsername(): string | null {
  if (runtimeBotUsername) return runtimeBotUsername;
  const raw = (process.env.BOT_USERNAME || 'auto').trim().replace(/^@/, '');
  if (!raw || raw.toLowerCase() === 'auto' || raw.toLowerCase() === 'none') {
    return null;
  }
  return raw;
}

function getWebAppUrl(): string | null {
  const url = (process.env.APP_URL || 'none').trim();
  if (!url || url.toLowerCase() === 'none') return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') {
      return parsed.toString().replace(/\/$/, '');
    }
    return null;
  } catch {
    return null;
  }
}

export async function deliverPostsToTelegramUser(
  telegramUserId: number,
  postIds: number[],
  via: 'miniapp' | 'bot' | 'deeplink',
): Promise<{ delivered: number; failed: number }> {
  const limitedIds = postIds.slice(0, MAX_BULK_SELECTION);
  const posts = await getPostsByIds(limitedIds);
  if (posts.length === 0) {
    return { delivered: 0, failed: limitedIds.length };
  }

  let delivered = 0;
  let failed = 0;
  const deliveredIds: number[] = [];
  const sentMessageIds: number[] = [];

  for (let i = 0; i < posts.length; i++) {
    const post = posts[i];
    try {
      const copied = await copyMessage(telegramUserId, post.db_chat_id, post.db_message_id);
      if (copied?.message_id) {
        sentMessageIds.push(copied.message_id);
      }
      delivered += 1;
      deliveredIds.push(post.id);
    } catch (err) {
      // Fallback if copyMessage fails (e.g. post missing in DB channel): send title + link
      if (post.video_link) {
        try {
          const sent = await sendMessage(
            telegramUserId,
            `<b>${escapeHtml(post.title)}</b>\n${escapeHtml(post.video_link)}`,
          );
          if (sent?.message_id) {
            sentMessageIds.push(sent.message_id);
          }
          delivered += 1;
          deliveredIds.push(post.id);
        } catch (fallbackErr) {
          console.error(`Fallback delivery failed for post #${post.id}:`, fallbackErr);
          failed += 1;
        }
      } else {
        console.error(`Failed to deliver post #${post.id}:`, err);
        failed += 1;
      }
    }

    if (posts.length > 1 && i < posts.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 140));
    }
  }

  if (deliveredIds.length > 0) {
    await logDeliveries(telegramUserId, deliveredIds, via);
  }

  if (sentMessageIds.length > 0) {
    const autoDeleteMinutes = await getAutoDeleteMinutes();
    if (autoDeleteMinutes > 0) {
      try {
        const notice = await sendMessage(
          telegramUserId,
          `<i>${
            sentMessageIds.length === 1 ? 'This post' : `These ${sentMessageIds.length} posts`
          } will auto-delete in ${autoDeleteMinutes} ${
            autoDeleteMinutes === 1 ? 'minute' : 'minutes'
          }.</i>`,
        );
        if (notice?.message_id) {
          sentMessageIds.push(notice.message_id);
        }
      } catch {
        // Still schedule deletion of the delivered posts even if notice fails
      }
      await scheduleMessagesForDeletion(telegramUserId, sentMessageIds, autoDeleteMinutes);
    }
  }

  return { delivered, failed };
}

export function startAutoDeleteSweeper(): () => void {
  let sweeping = false;

  const runSweep = async () => {
    if (sweeping || !getBotToken()) return;
    sweeping = true;
    try {
      const due = await popDueScheduledDeletes(100);
      if (due.length === 0) return;

      const byChat = new Map<string, number[]>();
      for (const item of due) {
        const list = byChat.get(item.chatId) || [];
        list.push(item.messageId);
        byChat.set(item.chatId, list);
      }

      for (const [chatId, messageIds] of byChat.entries()) {
        await deleteMessages(chatId, messageIds).catch(() => {});
      }
    } catch (err) {
      console.error('Auto-delete sweeper error:', err);
    } finally {
      sweeping = false;
    }
  };

  const interval = setInterval(() => {
    void runSweep();
  }, 15_000);

  // Run an initial sweep shortly after startup to clear any messages that became due during restarts
  const startupTimer = setTimeout(() => {
    void runSweep();
  }, 4_000);

  return () => {
    clearInterval(interval);
    clearTimeout(startupTimer);
  };
}

function buildMiniAppMarkup(): { inline_keyboard: TelegramInlineKeyboardButton[][] } | undefined {
  const webAppUrl = getWebAppUrl();
  if (!webAppUrl) return undefined;
  return {
    inline_keyboard: [
      [{ text: 'Open Catalog Mini App', web_app: { url: webAppUrl } }],
    ],
  };
}

async function sendSearchPage(
  chatId: number,
  query: string,
  page: number,
  editMessageId?: number,
): Promise<void> {
  const limit = 8;
  const result = await listPosts({ query, page, limit });

  if (result.items.length === 0) {
    const emptyText = query
      ? `No posts found for <b>${escapeHtml(query)}</b>.`
      : 'No indexed posts yet.';
    if (editMessageId) {
      await editMessageText(chatId, editMessageId, emptyText).catch(() => {});
    } else {
      await sendMessage(chatId, emptyText);
    }
    return;
  }

  const totalPages = Math.max(1, Math.ceil(result.total / limit));
  const queryKey = storeSearchQuery(query);
  const rows: TelegramInlineKeyboardButton[][] = result.items.map((post) => [
    {
      text: `${post.title.slice(0, 56)}${post.title.length > 56 ? '...' : ''}`,
      callback_data: `get:${post.id}`,
    },
  ]);

  const navRow: TelegramInlineKeyboardButton[] = [];
  if (page > 1) {
    navRow.push({ text: 'Prev', callback_data: `srch:${page - 1}:${queryKey}` });
  }
  if (page < totalPages) {
    navRow.push({ text: 'Next', callback_data: `srch:${page + 1}:${queryKey}` });
  }
  if (navRow.length > 0) {
    rows.push(navRow);
  }

  const webAppUrl = getWebAppUrl();
  if (webAppUrl) {
    rows.push([{ text: 'Browse Full Catalog', web_app: { url: webAppUrl } }]);
  }

  const header = query
    ? `<b>Results for "${escapeHtml(query)}"</b> (${result.total} found · Page ${page}/${totalPages})`
    : `<b>Recent Posts</b> (${result.total} total · Page ${page}/${totalPages})`;

  if (editMessageId) {
    await editMessageText(chatId, editMessageId, header, {
      reply_markup: { inline_keyboard: rows },
    }).catch(() => {});
  } else {
    await sendMessage(chatId, header, {
      reply_markup: { inline_keyboard: rows },
    });
  }
}

const BACK_TO_ADMIN_ROW: TelegramInlineKeyboardButton[] = [
  { text: '← Back to Admin', callback_data: 'admin:panel' },
];

const CANCEL_ACTION_ROW: TelegramInlineKeyboardButton[] = [
  { text: '✖ Cancel', callback_data: 'admin:cancel' },
];

async function sendAdminPanel(chatId: number, editMessageId?: number): Promise<void> {
  const [stats, autoDeleteMinutes] = await Promise.all([
    getStats(),
    getAutoDeleteMinutes(),
  ]);
  const job = getActiveIndexJob();

  const lines = [
    '<b>Admin Control Panel</b>',
    '',
    `Posts: <b>${stats.totalPosts}</b> · Users: <b>${stats.totalUsers}</b> · Banned: <b>${stats.bannedUsers}</b>`,
    `Deliveries: <b>${stats.totalDeliveries}</b> (24h: <b>${stats.deliveriesToday}</b>)`,
    `DB Channel: <code>${escapeHtml(stats.dbChannelId || 'Not set')}</code>`,
    `Source Channel: <code>${escapeHtml(stats.sourceChannelId || 'Not set')}</code>`,
    `Auto-Index: <b>${stats.autoIndex ? 'ON' : 'OFF'}</b> · Auto-Delete: <b>${autoDeleteMinutes > 0 ? `${autoDeleteMinutes}m` : 'OFF'}</b>`,
    job?.running
      ? `Indexer: <b>Running (${job.currentId}/${job.endId})</b>`
      : 'Indexer: Idle',
  ];

  const buttons: TelegramInlineKeyboardButton[][] = [
    [
      { text: '📊 Stats', callback_data: 'admin:stats' },
      { text: '📥 Index Posts', callback_data: 'admin:index' },
    ],
    [
      { text: '📢 Broadcast', callback_data: 'admin:broadcast' },
      { text: '🔄 Re-parse Titles', callback_data: 'admin:reparse' },
    ],
    [
      { text: '🗂 Set DB Channel', callback_data: 'admin:setdb' },
      { text: '📡 Set Source', callback_data: 'admin:setsource' },
    ],
    [
      {
        text: stats.autoIndex ? '⚡ Auto-Index: ON' : '⚡ Auto-Index: OFF',
        callback_data: 'admin:toggle_auto',
      },
      {
        text: `⏱ Auto-Delete: ${autoDeleteMinutes > 0 ? `${autoDeleteMinutes}m` : 'OFF'}`,
        callback_data: 'admin:autodelete',
      },
    ],
    [
      { text: '🗑 Delete Post', callback_data: 'admin:delete' },
      { text: '🔢 Delete by ID', callback_data: 'admin:delete_by_id' },
    ],
    [
      { text: '✏️ Edit Post', callback_data: 'admin:edit' },
      { text: '🧹 Clear Index', callback_data: 'admin:clear' },
    ],
    [
      { text: '🚫 Ban User', callback_data: 'admin:ban' },
      { text: '✅ Unban User', callback_data: 'admin:unban' },
    ],
    [{ text: '↻ Refresh', callback_data: 'admin:panel' }],
  ];

  if (job?.running) {
    buttons.unshift([{ text: '🛑 Stop Active Indexing', callback_data: 'admin:stopindex' }]);
  }

  if (editMessageId) {
    await editMessageText(chatId, editMessageId, lines.join('\n'), {
      reply_markup: { inline_keyboard: buttons },
    }).catch(() => {});
  } else {
    await sendMessage(chatId, lines.join('\n'), {
      reply_markup: { inline_keyboard: buttons },
    });
  }
}

async function sendAdminStatsView(chatId: number, editMessageId?: number): Promise<void> {
  const stats = await getStats();
  const topLines = stats.topPosts.length
    ? stats.topPosts
        .map(
          (p, idx) =>
            `${idx + 1}. <b>${escapeHtml(p.title.slice(0, 44))}</b> (${p.deliverCount})`,
        )
        .join('\n')
    : 'No deliveries yet.';

  const text = [
    '<b>📊 Bot Statistics</b>',
    '',
    `Indexed Posts: <b>${stats.totalPosts}</b>`,
    `Total Users: <b>${stats.totalUsers}</b>`,
    `Banned Users: <b>${stats.bannedUsers}</b>`,
    `Total Deliveries: <b>${stats.totalDeliveries}</b>`,
    `Deliveries (24h): <b>${stats.deliveriesToday}</b>`,
    '',
    '<b>Top Requested Posts:</b>',
    topLines,
  ].join('\n');

  const keyboard: TelegramInlineKeyboardButton[][] = [
    [
      { text: '↻ Refresh', callback_data: 'admin:stats' },
      { text: '← Back to Admin', callback_data: 'admin:panel' },
    ],
  ];

  if (editMessageId) {
    await editMessageText(chatId, editMessageId, text, {
      reply_markup: { inline_keyboard: keyboard },
    }).catch(() => {});
  } else {
    await sendMessage(chatId, text, {
      reply_markup: { inline_keyboard: keyboard },
    });
  }
}

async function sendAutoDeleteMenu(chatId: number, editMessageId?: number): Promise<void> {
  const current = await getAutoDeleteMinutes();
  const mark = (mins: number, label: string) =>
    current === mins ? `✓ ${label}` : label;

  const text = [
    '<b>⏱ Auto-Delete Timer</b>',
    '',
    `Current setting: <b>${current > 0 ? `${current} ${current === 1 ? 'minute' : 'minutes'}` : 'OFF'}</b>`,
    'Choose when delivered bot posts should automatically delete:',
  ].join('\n');

  const keyboard: TelegramInlineKeyboardButton[][] = [
    [
      { text: mark(0, 'OFF'), callback_data: 'admin:set_autodel:0' },
      { text: mark(5, '5 min'), callback_data: 'admin:set_autodel:5' },
      { text: mark(10, '10 min'), callback_data: 'admin:set_autodel:10' },
    ],
    [
      { text: mark(15, '15 min'), callback_data: 'admin:set_autodel:15' },
      { text: mark(30, '30 min'), callback_data: 'admin:set_autodel:30' },
      { text: mark(60, '60 min'), callback_data: 'admin:set_autodel:60' },
    ],
    [
      { text: 'Custom Minutes', callback_data: 'admin:autodel_custom' },
      { text: '← Back to Admin', callback_data: 'admin:panel' },
    ],
  ];

  if (editMessageId) {
    await editMessageText(chatId, editMessageId, text, {
      reply_markup: { inline_keyboard: keyboard },
    }).catch(() => {});
  } else {
    await sendMessage(chatId, text, {
      reply_markup: { inline_keyboard: keyboard },
    });
  }
}

async function sendAdminDeleteBrowser(
  chatId: number,
  query: string,
  page: number,
  editMessageId?: number,
): Promise<void> {
  const limit = 8;
  const result = await listPosts({ query, page, limit });
  const totalPages = Math.max(1, Math.ceil(result.total / limit));
  const queryKey = storeSearchQuery(query);

  const rows: TelegramInlineKeyboardButton[][] = result.items.map((post) => [
    {
      text: `🗑 #${post.id} · ${post.title.slice(0, 44)}${post.title.length > 44 ? '...' : ''}`,
      callback_data: `admin:delpick:${post.id}`,
    },
  ]);

  const navRow: TelegramInlineKeyboardButton[] = [];
  if (page > 1) {
    navRow.push({
      text: '← Prev',
      callback_data: `admin:delbrowse:${page - 1}:${queryKey}`,
    });
  }
  if (page < totalPages) {
    navRow.push({
      text: 'Next →',
      callback_data: `admin:delbrowse:${page + 1}:${queryKey}`,
    });
  }
  if (navRow.length > 0) {
    rows.push(navRow);
  }

  if (query) {
    rows.push([{ text: 'Show All Videos', callback_data: 'admin:delete' }]);
  }
  rows.push([
    { text: '🔢 Delete by ID (#209)', callback_data: 'admin:delete_by_id' },
    { text: '← Back to Admin', callback_data: 'admin:panel' },
  ]);

  const header =
    result.items.length === 0
      ? query
        ? `<b>🗑 Delete Video</b>\n\nNo indexed videos matched <b>"${escapeHtml(query)}"</b>.\nSend another keyword, a Post ID like <code>#209</code>, or forward a post.`
        : '<b>🗑 Delete Video</b>\n\nNo indexed videos in the database.'
      : [
          query
            ? `<b>🗑 Delete Video — Search "${escapeHtml(query)}"</b> (${result.total} found · Page ${page}/${totalPages})`
            : `<b>🗑 Delete Indexed Video</b> (${result.total} total · Page ${page}/${totalPages})`,
          '',
          'Tap any video below to delete it, or type a <b>Post ID</b> (e.g. <code>#209</code>), a <b>keyword</b>, or <b>forward the post</b> here.',
        ].join('\n');

  if (editMessageId) {
    await editMessageText(chatId, editMessageId, header, {
      reply_markup: { inline_keyboard: rows },
    }).catch(() => {});
  } else {
    await sendMessage(chatId, header, {
      reply_markup: { inline_keyboard: rows },
    });
  }
}

async function sendDeleteConfirm(
  chatId: number,
  post: DbPostRecord,
  editMessageId?: number,
): Promise<void> {
  const text = [
    '<b>🗑 Confirm Video Deletion</b>',
    '',
    `Post ID: <code>#${post.id}</code>`,
    `Title: <b>${escapeHtml(post.title)}</b>`,
    '',
    'Choose how you want to delete this video:',
  ].join('\n');

  const keyboard: TelegramInlineKeyboardButton[][] = [
    [
      {
        text: '🗑 Delete from Website & Bot Only',
        callback_data: `admin:confirm_delete:${post.id}:db`,
      },
    ],
    [
      {
        text: '🔥 Delete from Website, Bot + DB Channel',
        callback_data: `admin:confirm_delete:${post.id}:both`,
      },
    ],
    [
      { text: '← Back to Videos', callback_data: 'admin:delete' },
      { text: 'Cancel', callback_data: 'admin:panel' },
    ],
  ];

  if (editMessageId) {
    await editMessageText(chatId, editMessageId, text, {
      reply_markup: { inline_keyboard: keyboard },
    }).catch(() => {});
  } else {
    await sendMessage(chatId, text, {
      reply_markup: { inline_keyboard: keyboard },
    });
  }
}

function extractForwardedChannelInfo(
  msg: TelegramMessage,
): { chatId: string; title: string; messageId: number } | null {
  if (
    msg.forward_origin?.type === 'channel' &&
    msg.forward_origin.chat &&
    typeof msg.forward_origin.message_id === 'number'
  ) {
    return {
      chatId: String(msg.forward_origin.chat.id),
      title: msg.forward_origin.chat.title || String(msg.forward_origin.chat.id),
      messageId: msg.forward_origin.message_id,
    };
  }

  if (
    msg.forward_from_chat?.type === 'channel' &&
    typeof msg.forward_from_message_id === 'number'
  ) {
    return {
      chatId: String(msg.forward_from_chat.id),
      title: msg.forward_from_chat.title || String(msg.forward_from_chat.id),
      messageId: msg.forward_from_message_id,
    };
  }

  return null;
}

async function runBroadcastFromMessage(
  adminChatId: number,
  sourceMessageId: number,
  editStatusMessageId?: number,
): Promise<void> {
  const userIds = await getAllActiveUserIds();
  if (userIds.length === 0) {
    const emptyText = 'No active users to broadcast to yet.';
    if (editStatusMessageId) {
      await editMessageText(adminChatId, editStatusMessageId, emptyText, {
        reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] },
      }).catch(() => {});
    } else {
      await sendMessage(adminChatId, emptyText, {
        reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] },
      });
    }
    return;
  }

  let statusMessageId = editStatusMessageId;
  if (statusMessageId) {
    await editMessageText(
      adminChatId,
      statusMessageId,
      `Broadcasting to <b>${userIds.length}</b> users...`,
    ).catch(() => {});
  } else {
    const status = await sendMessage(
      adminChatId,
      `Broadcasting to <b>${userIds.length}</b> users...`,
    );
    statusMessageId = status.message_id;
  }

  const finalStatusId = statusMessageId;
  void (async () => {
    let sent = 0;
    let failed = 0;
    for (let i = 0; i < userIds.length; i++) {
      try {
        await copyMessage(userIds[i], adminChatId, sourceMessageId);
        sent += 1;
      } catch {
        failed += 1;
      }
      if (i % 20 === 19) {
        await editMessageText(
          adminChatId,
          finalStatusId,
          `Broadcasting... Sent: <b>${sent}</b> · Failed: <b>${failed}</b> / ${userIds.length}`,
        ).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 70));
    }

    await editMessageText(
      adminChatId,
      finalStatusId,
      `<b>Broadcast complete</b>\nSent: <b>${sent}</b>\nFailed/Blocked: <b>${failed}</b>`,
      { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
    ).catch(() => {});
  })();
}

async function handleBroadcast(msg: TelegramMessage): Promise<void> {
  const targetMsg = msg.reply_to_message;
  if (!targetMsg) {
    await sendMessage(
      msg.chat.id,
      'Reply to any text, photo, or video message with <code>/broadcast</code>, or use <b>📢 Broadcast</b> inside /admin.',
    );
    return;
  }
  await runBroadcastFromMessage(msg.chat.id, targetMsg.message_id);
}

async function handlePendingAdminInput(
  msg: TelegramMessage,
  adminUserId: number,
  action: PendingAdminAction,
): Promise<boolean> {
  const text = (msg.text || '').trim();
  const forwarded = extractForwardedChannelInfo(msg);

  // Allow any slash command to break out of pending interactive state cleanly
  if (text.startsWith('/')) {
    pendingAdminAction.delete(adminUserId);
    return false;
  }

  if (action.type === 'broadcast') {
    pendingAdminAction.delete(adminUserId);
    const users = await getAllActiveUserIds();
    await sendMessage(
      msg.chat.id,
      `Ready to broadcast this message to <b>${users.length}</b> active ${
        users.length === 1 ? 'user' : 'users'
      }?`,
      {
        reply_to_message_id: msg.message_id,
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: `📢 Send to ${users.length} Users`,
                callback_data: `admin:confirm_broadcast:${msg.message_id}`,
              },
            ],
            CANCEL_ACTION_ROW,
          ],
        },
      },
    );
    return true;
  }

  if (action.type === 'setdb') {
    const channelId = forwarded?.chatId || (/^-?\d+$/.test(text) ? text : null);
    if (!channelId) {
      await sendMessage(
        msg.chat.id,
        'Send a valid Channel ID (e.g. <code>-1001234567890</code>) or forward any post from your DB channel.',
        { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
      );
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    await setSetting('db_channel_id', channelId);
    await sendMessage(
      msg.chat.id,
      `DB Channel updated to <code>${escapeHtml(channelId)}</code>${
        forwarded ? ` (${escapeHtml(forwarded.title)})` : ''
      }.`,
      { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
    );
    return true;
  }

  if (action.type === 'setsource') {
    const channelId = forwarded?.chatId || (/^-?\d+$/.test(text) ? text : null);
    if (!channelId) {
      await sendMessage(
        msg.chat.id,
        'Send a valid Channel ID (e.g. <code>-1001234567890</code>) or forward any post from your source channel.',
        { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
      );
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    await setSetting('source_channel_id', channelId);
    await sendMessage(
      msg.chat.id,
      `Source Channel updated to <code>${escapeHtml(channelId)}</code>${
        forwarded ? ` (${escapeHtml(forwarded.title)})` : ''
      }.`,
      { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
    );
    return true;
  }

  if (action.type === 'index_range') {
    // If they forwarded a channel post while in index_range mode, let the standard forward handler show Index All buttons
    if (forwarded) {
      pendingAdminAction.delete(adminUserId);
      return false;
    }
    const nums = text.split(/[\s,\-–]+/).map((p) => Number.parseInt(p.trim(), 10));
    const startId = nums[0];
    const endId = nums[1];
    if (!Number.isInteger(startId) || !Number.isInteger(endId) || startId <= 0 || endId < startId) {
      await sendMessage(
        msg.chat.id,
        'Forward the <b>last post</b> from your source channel, or type a range like <code>1 250</code>.',
        { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
      );
      return true;
    }
    const dbChannelId = await getConfiguredDbChannelId();
    const sourceChatId =
      pendingForwardByAdmin.get(adminUserId)?.sourceChatId ||
      (await getConfiguredSourceChannelId());
    if (!dbChannelId || !sourceChatId) {
      pendingAdminAction.delete(adminUserId);
      await sendMessage(
        msg.chat.id,
        'Set both DB Channel and Source Channel first (or forward a post from your source channel).',
        { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
      );
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    const res = await startSessionlessIndexJob({
      sourceChatId,
      sourceTitle: pendingForwardByAdmin.get(adminUserId)?.sourceTitle || sourceChatId,
      dbChannelId,
      adminChatId: msg.chat.id,
      startId,
      endId,
    });
    if (!res.ok) {
      await sendMessage(msg.chat.id, escapeHtml(res.message), {
        reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] },
      });
    }
    return true;
  }

  if (action.type === 'autodelete_custom') {
    const minutes = Number.parseInt(text, 10);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
      await sendMessage(
        msg.chat.id,
        'Send a whole number between <code>0</code> (disable) and <code>1440</code> minutes.',
        { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
      );
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    await setSetting('auto_delete_minutes', String(minutes));
    await sendMessage(
      msg.chat.id,
      minutes === 0
        ? 'Auto-delete is now <b>OFF</b>.'
        : `Auto-delete timer set to <b>${minutes} ${minutes === 1 ? 'minute' : 'minutes'}</b>.`,
      { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
    );
    return true;
  }

  if (action.type === 'edit_post_id') {
    const sepIdx = text.indexOf('|');
    if (sepIdx !== -1) {
      const id = parsePostIdInput(text.slice(0, sepIdx));
      const newTitle = text.slice(sepIdx + 1).trim();
      if (!id || !newTitle) {
        await sendMessage(msg.chat.id, 'Send <code>#209 | New Title</code> or just a Post ID like <code>#209</code>.', {
          reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] },
        });
        return true;
      }
      pendingAdminAction.delete(adminUserId);
      const updated = await updatePostTitle(id, newTitle);
      await sendMessage(
        msg.chat.id,
        updated
          ? `Updated post <code>#${id}</code> to <b>${escapeHtml(newTitle)}</b>.`
          : `Post <code>#${id}</code> not found.`,
        { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
      );
      return true;
    }

    const id = parsePostIdInput(text);
    if (!id) {
      await sendMessage(msg.chat.id, 'Send a valid Post ID (e.g. <code>#209</code>) or <code>#209 | New Title</code>.', {
        reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] },
      });
      return true;
    }
    const post = await getPostById(id);
    if (!post) {
      await sendMessage(msg.chat.id, `Post <code>#${id}</code> not found. Try another ID:`, {
        reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] },
      });
      return true;
    }
    pendingAdminAction.set(adminUserId, { type: 'edit_post_title', postId: id });
    await sendMessage(
      msg.chat.id,
      `Editing post <code>#${id}</code>\nCurrent title: <b>${escapeHtml(post.title)}</b>\n\nSend the new title:`,
      { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
    );
    return true;
  }

  if (action.type === 'edit_post_title') {
    if (!text) {
      await sendMessage(msg.chat.id, 'Please send the new title text.', {
        reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] },
      });
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    const updated = await updatePostTitle(action.postId, text);
    await sendMessage(
      msg.chat.id,
      updated
        ? `Updated post <code>#${action.postId}</code> to <b>${escapeHtml(text)}</b>.`
        : `Post <code>#${action.postId}</code> not found.`,
      { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
    );
    return true;
  }

  if (action.type === 'delete_by_id') {
    const id = parsePostIdInput(text);
    if (!id) {
      await sendMessage(
        msg.chat.id,
        'Send a valid Post ID such as <code>#209</code> or <code>209</code>:',
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '📋 Browse Videos', callback_data: 'admin:delete' },
                { text: '✖ Cancel', callback_data: 'admin:cancel' },
              ],
            ],
          },
        },
      );
      return true;
    }
    const post = await getPostById(id);
    if (!post) {
      await sendMessage(
        msg.chat.id,
        `Post <code>#${id}</code> was not found. Send another Post ID (e.g. <code>#209</code>):`,
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '📋 Browse Videos', callback_data: 'admin:delete' },
                { text: '✖ Cancel', callback_data: 'admin:cancel' },
              ],
            ],
          },
        },
      );
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    await sendDeleteConfirm(msg.chat.id, post);
    return true;
  }

  if (action.type === 'delete_post_id') {
    // 1. Forwarded a post from source or DB channel -> find exact post to delete
    if (forwarded) {
      const matched = await findPostByChannelMessage(forwarded.chatId, forwarded.messageId);
      if (!matched) {
        await sendMessage(
          msg.chat.id,
          'That forwarded post is not in the indexed database. Try another post, keyword, or Post ID like <code>#209</code>.',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        );
        return true;
      }
      pendingAdminAction.delete(adminUserId);
      await sendDeleteConfirm(msg.chat.id, matched);
      return true;
    }

    // 2. Post ID (#209 or 209) -> open delete confirmation directly
    const parsedId = parsePostIdInput(text);
    if (parsedId) {
      const post = await getPostById(parsedId);
      if (!post) {
        await sendMessage(
          msg.chat.id,
          `Post <code>#${parsedId}</code> not found. Send another Post ID (e.g. <code>#209</code>), keyword, or forward a post:`,
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        );
        return true;
      }
      pendingAdminAction.delete(adminUserId);
      await sendDeleteConfirm(msg.chat.id, post);
      return true;
    }

    // 3. Keyword search -> show matching indexed videos with one-tap delete buttons
    if (text.length > 0) {
      await sendAdminDeleteBrowser(msg.chat.id, text, 1);
      return true;
    }

    await sendMessage(
      msg.chat.id,
      'Send a <b>Post ID</b> (e.g. <code>#209</code> or <code>209</code>), a <b>search keyword</b>, or <b>forward</b> the post to delete.',
      { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
    );
    return true;
  }

  if (action.type === 'ban_user_id') {
    const targetId = Number.parseInt(text, 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      await sendMessage(msg.chat.id, 'Send a valid numeric Telegram User ID.', {
        reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] },
      });
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    await setUserBanned(targetId, true);
    await sendMessage(msg.chat.id, `User <code>${targetId}</code> has been banned.`, {
      reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] },
    });
    return true;
  }

  if (action.type === 'unban_user_id') {
    const targetId = Number.parseInt(text, 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      await sendMessage(msg.chat.id, 'Send a valid numeric Telegram User ID.', {
        reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] },
      });
      return true;
    }
    pendingAdminAction.delete(adminUserId);
    await setUserBanned(targetId, false);
    await sendMessage(msg.chat.id, `User <code>${targetId}</code> has been unbanned.`, {
      reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] },
    });
    return true;
  }

  return false;
}

async function handlePrivateMessage(msg: TelegramMessage): Promise<void> {
  const from = msg.from;
  if (!from) return;

  await upsertBotUser(from);

  const admin = isAdmin(from.id);
  if (!admin && (await isUserBanned(from.id))) {
    await sendMessage(msg.chat.id, 'Your access to this bot has been restricted.');
    return;
  }

  // If admin is currently answering an interactive /admin button prompt, handle it first
  if (admin) {
    const activeAction = pendingAdminAction.get(from.id);
    if (activeAction) {
      const handled = await handlePendingAdminInput(msg, from.id, activeAction);
      if (handled) return;
    }
  }

  // Admin forwards a channel post -> offer instant sessionless indexing or DB channel setup
  const forwarded = extractForwardedChannelInfo(msg);
  if (forwarded && admin) {
    const dbChannelId = await getConfiguredDbChannelId();
    const highestIndexed = await getHighestSourceMessageId(forwarded.chatId);

    pendingForwardByAdmin.set(from.id, {
      sourceChatId: forwarded.chatId,
      sourceTitle: forwarded.title,
      lastMessageId: forwarded.messageId,
      createdAt: Date.now(),
    });

    const buttons: TelegramInlineKeyboardButton[][] = [];
    if (dbChannelId && dbChannelId !== forwarded.chatId) {
      buttons.push([
        {
          text: `Index All (1 → ${forwarded.messageId})`,
          callback_data: `idx:all:${forwarded.messageId}`,
        },
      ]);
      if (highestIndexed > 0 && highestIndexed < forwarded.messageId) {
        buttons.push([
          {
            text: `Index New Only (${highestIndexed + 1} → ${forwarded.messageId})`,
            callback_data: `idx:new:${highestIndexed + 1}:${forwarded.messageId}`,
          },
        ]);
      }
    }

    buttons.push([
      {
        text: 'Use This Channel as DB Channel',
        callback_data: `idx:setdb:${forwarded.chatId}`,
      },
    ]);
    buttons.push([{ text: 'Cancel', callback_data: 'idx:cancel' }]);

    const note =
      !dbChannelId
        ? '\n\n⚠️ Set your DB Channel first using <code>/setdb &lt;channel_id&gt;</code> or forward a message from your DB Channel and tap <b>Use This Channel as DB Channel</b>.'
        : dbChannelId === forwarded.chatId
          ? '\n\nThis is already your configured DB Channel.'
          : `\n\nDB Channel: <code>${escapeHtml(dbChannelId)}</code>`;

    await sendMessage(
      msg.chat.id,
      `<b>Channel Post Detected</b>\nChannel: <b>${escapeHtml(forwarded.title)}</b>\nChannel ID: <code>${escapeHtml(forwarded.chatId)}</code>\nLast Message ID: <code>${forwarded.messageId}</code>${note}`,
      { reply_markup: { inline_keyboard: buttons } },
    );
    return;
  }

  const text = (msg.text || '').trim();
  if (!text) return;

  // Handle /start and deep links (/start post_12, /start batch_abc123)
  if (text.startsWith('/start')) {
    const payload = text.split(/\s+/)[1]?.trim();

    if (payload?.startsWith('post_')) {
      const postId = Number.parseInt(payload.slice(5), 10);
      if (Number.isInteger(postId) && postId > 0) {
        const res = await deliverPostsToTelegramUser(from.id, [postId], 'deeplink');
        if (res.delivered === 0) {
          await sendMessage(msg.chat.id, 'Post not found or no longer available.');
        }
        return;
      }
    }

    if (payload?.startsWith('batch_')) {
      const token = payload.slice(6);
      const ids = await getBulkBatch(token);
      if (!ids || ids.length === 0) {
        await sendMessage(msg.chat.id, 'This batch link has expired or is invalid.');
        return;
      }
      await sendMessage(msg.chat.id, `Sending <b>${ids.length}</b> selected posts...`);
      const res = await deliverPostsToTelegramUser(from.id, ids, 'deeplink');
      if (res.failed > 0) {
        await sendMessage(
          msg.chat.id,
          `Delivered <b>${res.delivered}</b> posts (${res.failed} unavailable).`,
        );
      }
      return;
    }

    await sendMessage(
      msg.chat.id,
      'Send any keyword to search posts, or open the catalog Mini App below.',
      { reply_markup: buildMiniAppMarkup() },
    );
    return;
  }

  if (text === '/recent') {
    await sendSearchPage(msg.chat.id, '', 1);
    return;
  }

  if (text.startsWith('/search')) {
    const query = text.replace(/^\/search(@\w+)?\s*/i, '').trim();
    if (!query) {
      await sendMessage(msg.chat.id, 'Usage: <code>/search keyword</code> (or just type a keyword directly).');
      return;
    }
    await sendSearchPage(msg.chat.id, query, 1);
    return;
  }

  // Admin commands
  if (text.startsWith('/admin')) {
    if (!admin) {
      await sendMessage(msg.chat.id, 'Admin access required.');
      return;
    }
    await sendAdminPanel(msg.chat.id);
    return;
  }

  if (text.startsWith('/stats')) {
    if (!admin) return;
    const stats = await getStats();
    const topLines = stats.topPosts.length
      ? stats.topPosts
          .map(
            (p, idx) =>
              `${idx + 1}. <b>${escapeHtml(p.title.slice(0, 42))}</b> (${p.deliverCount})`,
          )
          .join('\n')
      : 'No deliveries yet.';
    await sendMessage(
      msg.chat.id,
      [
        '<b>Bot Statistics</b>',
        `Posts: <b>${stats.totalPosts}</b>`,
        `Users: <b>${stats.totalUsers}</b> (Banned: ${stats.bannedUsers})`,
        `Total Deliveries: <b>${stats.totalDeliveries}</b>`,
        `Deliveries (24h): <b>${stats.deliveriesToday}</b>`,
        '',
        '<b>Top Requested:</b>',
        topLines,
      ].join('\n'),
    );
    return;
  }

  if (text.startsWith('/setdb')) {
    if (!admin) return;
    const idArg = text.split(/\s+/)[1]?.trim();
    if (!idArg || !/^-?\d+$/.test(idArg)) {
      await sendMessage(
        msg.chat.id,
        'Usage: <code>/setdb -1001234567890</code>\nOr forward any post from your DB channel directly here.',
      );
      return;
    }
    await setSetting('db_channel_id', idArg);
    await sendMessage(msg.chat.id, `DB Channel updated to <code>${escapeHtml(idArg)}</code>.`);
    return;
  }

  if (text.startsWith('/setsource')) {
    if (!admin) return;
    const idArg = text.split(/\s+/)[1]?.trim();
    if (!idArg || !/^-?\d+$/.test(idArg)) {
      await sendMessage(msg.chat.id, 'Usage: <code>/setsource -1001234567890</code>');
      return;
    }
    await setSetting('source_channel_id', idArg);
    await sendMessage(
      msg.chat.id,
      `Source Channel updated to <code>${escapeHtml(idArg)}</code>.`,
    );
    return;
  }

  if (text.startsWith('/autoindex')) {
    if (!admin) return;
    const arg = text.split(/\s+/)[1]?.toLowerCase();
    if (arg !== 'on' && arg !== 'off') {
      await sendMessage(msg.chat.id, 'Usage: <code>/autoindex on</code> or <code>/autoindex off</code>');
      return;
    }
    await setSetting('auto_index', arg === 'on' ? 'true' : 'false');
    await sendMessage(msg.chat.id, `Auto-index new posts: <b>${arg.toUpperCase()}</b>`);
    return;
  }

  if (text.startsWith('/autodelete')) {
    if (!admin) return;
    const arg = text.split(/\s+/)[1]?.trim();
    const minutes = Number.parseInt(arg || '', 10);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
      await sendMessage(
        msg.chat.id,
        'Usage: <code>/autodelete 10</code> (minutes, 0 to disable, max 1440)',
      );
      return;
    }
    await setSetting('auto_delete_minutes', String(minutes));
    await sendMessage(
      msg.chat.id,
      minutes === 0
        ? 'Auto-delete for delivered posts is now <b>OFF</b>.'
        : `Auto-delete timer set to <b>${minutes} ${minutes === 1 ? 'minute' : 'minutes'}</b>.`,
    );
    return;
  }

  if (text.startsWith('/index')) {
    if (!admin) return;
    const parts = text.split(/\s+/);
    const dbChannelId = await getConfiguredDbChannelId();
    if (!dbChannelId) {
      await sendMessage(
        msg.chat.id,
        'Set your DB channel first with <code>/setdb -100...</code> (or forward a post from your DB channel).',
      );
      return;
    }

    const startArg = Number.parseInt(parts[1] || '', 10);
    const endArg = Number.parseInt(parts[2] || '', 10);

    if (Number.isInteger(startArg) && Number.isInteger(endArg) && endArg >= startArg) {
      const sourceChatId =
        pendingForwardByAdmin.get(from.id)?.sourceChatId ||
        (await getConfiguredSourceChannelId());
      if (!sourceChatId) {
        await sendMessage(
          msg.chat.id,
          'Forward the last message from your source channel first so I know the source channel ID.',
        );
        return;
      }
      const res = await startSessionlessIndexJob({
        sourceChatId,
        sourceTitle: pendingForwardByAdmin.get(from.id)?.sourceTitle || sourceChatId,
        dbChannelId,
        adminChatId: msg.chat.id,
        startId: startArg,
        endId: endArg,
      });
      if (!res.ok) {
        await sendMessage(msg.chat.id, escapeHtml(res.message));
      }
      return;
    }

    await sendMessage(
      msg.chat.id,
      'Forward the <b>last message</b> from your source channel to this chat and tap <b>Index All</b>.\nOr specify a range: <code>/index 1 250</code>',
    );
    return;
  }

  if (text === '/stopindex') {
    if (!admin) return;
    const stopped = cancelActiveIndexJob();
    await sendMessage(
      msg.chat.id,
      stopped ? 'Stopping indexing job...' : 'No active indexing job.',
    );
    return;
  }

  if (text.startsWith('/delete')) {
    if (!admin) return;
    const rawArg = text.replace(/^\/delete(@\w+)?\s*/i, '').trim();
    if (!rawArg) {
      pendingAdminAction.set(from.id, { type: 'delete_by_id' });
      await sendMessage(
        msg.chat.id,
        '<b>🔢 Delete by Post ID</b>\n\nSend the Post ID (e.g. <code>#209</code> or <code>209</code>):',
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '📋 Browse Videos', callback_data: 'admin:delete' },
                { text: '✖ Cancel', callback_data: 'admin:cancel' },
              ],
            ],
          },
        },
      );
      return;
    }
    const id = parsePostIdInput(rawArg);
    if (!id) {
      await sendMessage(msg.chat.id, 'Usage: <code>/delete #209</code> or <code>/delete 209</code>');
      return;
    }
    const post = await getPostById(id);
    if (!post) {
      await sendMessage(msg.chat.id, `Post <code>#${id}</code> not found.`);
      return;
    }
    await sendDeleteConfirm(msg.chat.id, post);
    return;
  }

  if (text.startsWith('/edit')) {
    if (!admin) return;
    const rest = text.replace(/^\/edit(@\w+)?\s*/i, '');
    const sepIndex = rest.indexOf('|');
    if (sepIndex === -1) {
      await sendMessage(msg.chat.id, 'Usage: <code>/edit #209 | New Post Title</code>');
      return;
    }
    const id = parsePostIdInput(rest.slice(0, sepIndex));
    const newTitle = rest.slice(sepIndex + 1).trim();
    if (!id || !newTitle) {
      await sendMessage(msg.chat.id, 'Usage: <code>/edit #209 | New Post Title</code>');
      return;
    }
    const updated = await updatePostTitle(id, newTitle);
    await sendMessage(
      msg.chat.id,
      updated
        ? `Updated post <code>#${id}</code> to <b>${escapeHtml(newTitle)}</b>.`
        : `Post <code>#${id}</code> not found.`,
    );
    return;
  }

  if (text.startsWith('/ban')) {
    if (!admin) return;
    const targetId = Number.parseInt(text.split(/\s+/)[1] || '', 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      await sendMessage(msg.chat.id, 'Usage: <code>/ban &lt;telegram_user_id&gt;</code>');
      return;
    }
    await setUserBanned(targetId, true);
    await sendMessage(msg.chat.id, `User <code>${targetId}</code> has been banned.`);
    return;
  }

  if (text.startsWith('/unban')) {
    if (!admin) return;
    const targetId = Number.parseInt(text.split(/\s+/)[1] || '', 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      await sendMessage(msg.chat.id, 'Usage: <code>/unban &lt;telegram_user_id&gt;</code>');
      return;
    }
    await setUserBanned(targetId, false);
    await sendMessage(msg.chat.id, `User <code>${targetId}</code> has been unbanned.`);
    return;
  }

  if (text.startsWith('/broadcast')) {
    if (!admin) return;
    await handleBroadcast(msg);
    return;
  }

  if (text === '/reparse') {
    if (!admin) return;
    const status = await sendMessage(msg.chat.id, 'Re-parsing post titles from saved captions...');
    const res = await reparseAllPostTitles(extractCleanTitle);
    await editMessageText(
      msg.chat.id,
      status.message_id,
      `<b>Title Re-parse Complete</b>\nUpdated <b>${res.updated}</b> of <b>${res.total}</b> posts.`,
    ).catch(() => {});
    return;
  }

  if (text === '/clearindex') {
    if (!admin) return;
    await sendMessage(
      msg.chat.id,
      'Are you sure you want to delete <b>all indexed posts</b> from the database?',
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Yes, Clear All', callback_data: 'admin:confirm_clear' },
              { text: 'Cancel', callback_data: 'idx:cancel' },
            ],
          ],
        },
      },
    );
    return;
  }

  // Any non-command text triggers instant catalog search!
  if (!text.startsWith('/')) {
    await sendSearchPage(msg.chat.id, text, 1);
  }
}

async function handleChannelPost(post: TelegramMessage): Promise<void> {
  const autoIndex = await isAutoIndexEnabled();
  if (!autoIndex || !isIndexableChannelPost(post)) return;

  const dbChannelId = await getConfiguredDbChannelId();
  const sourceChannelId = await getConfiguredSourceChannelId();
  const chatIdStr = String(post.chat.id);

  // Case 1: New post published directly in the Source Channel -> forward to DB Channel & save
  if (sourceChannelId && chatIdStr === sourceChannelId && dbChannelId && dbChannelId !== sourceChannelId) {
    try {
      const forwarded = await forwardMessage(dbChannelId, sourceChannelId, post.message_id);
      const parsed = parseTelegramChannelPost(forwarded, post.message_id);
      await upsertPost({
        title: parsed.title,
        caption: parsed.caption,
        thumbnailFileId: parsed.thumbnailFileId,
        videoLink: parsed.videoLink,
        sourceChatId: sourceChannelId,
        sourceMessageId: post.message_id,
        dbChatId: dbChannelId,
        dbMessageId: forwarded.message_id,
      });
    } catch (err) {
      console.error('Auto-index from source channel failed:', err);
    }
    return;
  }

  // Case 2: Post added directly to the DB Channel manually -> index it too
  if (dbChannelId && chatIdStr === dbChannelId && !post.forward_origin && !post.forward_from_chat) {
    try {
      const parsed = parseTelegramChannelPost(post, post.message_id);
      await upsertPost({
        title: parsed.title,
        caption: parsed.caption,
        thumbnailFileId: parsed.thumbnailFileId,
        videoLink: parsed.videoLink,
        sourceChatId: null,
        sourceMessageId: null,
        dbChatId: dbChannelId,
        dbMessageId: post.message_id,
      });
    } catch (err) {
      console.error('Auto-index from DB channel failed:', err);
    }
  }
}

async function handleCallbackQuery(query: TelegramCallbackQuery): Promise<void> {
  const data = query.data || '';
  const userId = query.from.id;
  const chatId = query.message?.chat.id || userId;
  const messageId = query.message?.message_id;

  await upsertBotUser(query.from);

  const admin = isAdmin(userId);
  if (!admin && (await isUserBanned(userId))) {
    await answerCallbackQuery(query.id, 'Access restricted.', true).catch(() => {});
    return;
  }

  if (data.startsWith('get:')) {
    const postId = Number.parseInt(data.slice(4), 10);
    const post = await getPostById(postId);
    if (!post) {
      await answerCallbackQuery(query.id, 'Post not found.', true).catch(() => {});
      return;
    }
    await answerCallbackQuery(query.id, 'Sending post...').catch(() => {});
    await deliverPostsToTelegramUser(userId, [post.id], 'bot');
    return;
  }

  if (data.startsWith('srch:')) {
    const [, pageStr, queryKey] = data.split(':');
    const page = Number.parseInt(pageStr || '1', 10);
    const searchText = searchCache.get(queryKey || '') || '';
    await answerCallbackQuery(query.id).catch(() => {});
    await sendSearchPage(chatId, searchText, page, messageId);
    return;
  }

  // Admin callbacks
  if (data.startsWith('admin:') || data.startsWith('idx:')) {
    if (!admin) {
      await answerCallbackQuery(query.id, 'Admin only.', true).catch(() => {});
      return;
    }

    if (data === 'admin:panel') {
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id).catch(() => {});
      await sendAdminPanel(chatId, messageId);
      return;
    }

    if (data === 'admin:cancel') {
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id, 'Cancelled').catch(() => {});
      await sendAdminPanel(chatId, messageId);
      return;
    }

    if (data === 'admin:stats') {
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id).catch(() => {});
      await sendAdminStatsView(chatId, messageId);
      return;
    }

    if (data === 'admin:toggle_auto') {
      const current = await isAutoIndexEnabled();
      await setSetting('auto_index', current ? 'false' : 'true');
      await answerCallbackQuery(
        query.id,
        `Auto-index ${current ? 'OFF' : 'ON'}`,
      ).catch(() => {});
      await sendAdminPanel(chatId, messageId);
      return;
    }

    if (data === 'admin:autodelete') {
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id).catch(() => {});
      await sendAutoDeleteMenu(chatId, messageId);
      return;
    }

    if (data.startsWith('admin:set_autodel:')) {
      const minutes = Number.parseInt(data.slice('admin:set_autodel:'.length), 10);
      if (Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440) {
        await setSetting('auto_delete_minutes', String(minutes));
        await answerCallbackQuery(
          query.id,
          minutes === 0 ? 'Auto-delete OFF' : `Auto-delete set to ${minutes}m`,
        ).catch(() => {});
        await sendAutoDeleteMenu(chatId, messageId);
      }
      return;
    }

    if (data === 'admin:autodel_custom') {
      pendingAdminAction.set(userId, { type: 'autodelete_custom' });
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>⏱ Custom Auto-Delete Timer</b>\n\nSend the number of minutes (<code>0</code> to disable, up to <code>1440</code>):',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:index') {
      const [dbChannelId, sourceChannelId] = await Promise.all([
        getConfiguredDbChannelId(),
        getConfiguredSourceChannelId(),
      ]);
      const highest = sourceChannelId ? await getHighestSourceMessageId(sourceChannelId) : 0;
      const job = getActiveIndexJob();
      pendingAdminAction.set(userId, { type: 'index_range' });
      await answerCallbackQuery(query.id).catch(() => {});

      const kb: TelegramInlineKeyboardButton[][] = [];
      if (job?.running) {
        kb.push([{ text: '🛑 Stop Active Indexing', callback_data: 'admin:stopindex' }]);
      }
      kb.push(CANCEL_ACTION_ROW);

      const promptText = [
        '<b>📥 Index Channel Posts (No Session)</b>',
        '',
        `DB Channel: <code>${escapeHtml(dbChannelId || 'Not set')}</code>`,
        `Source Channel: <code>${escapeHtml(sourceChannelId || 'Not set')}</code>`,
        highest > 0 ? `Highest indexed msg ID: <code>${highest}</code>` : '',
        '',
        'Forward the <b>last post</b> from your source channel here right now, OR type a message range like <code>1 250</code>.',
      ]
        .filter(Boolean)
        .join('\n');

      if (messageId) {
        await editMessageText(chatId, messageId, promptText, {
          reply_markup: { inline_keyboard: kb },
        }).catch(() => {});
      }
      return;
    }

    if (data === 'admin:stopindex') {
      const stopped = cancelActiveIndexJob();
      await answerCallbackQuery(
        query.id,
        stopped ? 'Stopping...' : 'No active job',
      ).catch(() => {});
      await sendAdminPanel(chatId, messageId);
      return;
    }

    if (data === 'admin:setdb') {
      pendingAdminAction.set(userId, { type: 'setdb' });
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>🗂 Set DB Channel</b>\n\nForward any post from your DB channel here, OR send the Channel ID (e.g. <code>-1001234567890</code>):',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:setsource') {
      pendingAdminAction.set(userId, { type: 'setsource' });
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>📡 Set Source Channel</b>\n\nForward any post from your Source channel here, OR send the Channel ID (e.g. <code>-1001234567890</code>):',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:broadcast') {
      pendingAdminAction.set(userId, { type: 'broadcast' });
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>📢 Broadcast to All Users</b>\n\nSend or forward the message (text, photo, video, or caption) you want to broadcast:',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data.startsWith('admin:confirm_broadcast:')) {
      const srcMsgId = Number.parseInt(data.slice('admin:confirm_broadcast:'.length), 10);
      if (!Number.isInteger(srcMsgId) || srcMsgId <= 0) {
        await answerCallbackQuery(query.id, 'Invalid message.', true).catch(() => {});
        return;
      }
      await answerCallbackQuery(query.id, 'Starting broadcast...').catch(() => {});
      await runBroadcastFromMessage(chatId, srcMsgId, messageId);
      return;
    }

    if (data === 'admin:reparse') {
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id, 'Re-parsing titles...').catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          'Re-parsing post titles from saved captions...',
        ).catch(() => {});
      }
      const res = await reparseAllPostTitles(extractCleanTitle);
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          `<b>🔄 Title Re-parse Complete</b>\nUpdated <b>${res.updated}</b> of <b>${res.total}</b> posts.`,
          { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:edit') {
      pendingAdminAction.set(userId, { type: 'edit_post_id' });
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>✏️ Edit Post Title</b>\n\nSend the Post ID (e.g. <code>42</code>) or send <code>42 | New Title</code>:',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:delete') {
      pendingAdminAction.set(userId, { type: 'delete_post_id' });
      await answerCallbackQuery(query.id).catch(() => {});
      await sendAdminDeleteBrowser(chatId, '', 1, messageId);
      return;
    }

    if (data === 'admin:delete_by_id') {
      pendingAdminAction.set(userId, { type: 'delete_by_id' });
      await answerCallbackQuery(query.id).catch(() => {});
      const promptText =
        '<b>🔢 Delete by Post ID</b>\n\nSend the Post ID shown on the website (e.g. <code>#209</code> or <code>209</code>):';
      const promptKeyboard: TelegramInlineKeyboardButton[][] = [
        [
          { text: '📋 Browse Videos', callback_data: 'admin:delete' },
          { text: '✖ Cancel', callback_data: 'admin:cancel' },
        ],
      ];
      if (messageId) {
        await editMessageText(chatId, messageId, promptText, {
          reply_markup: { inline_keyboard: promptKeyboard },
        }).catch(() => {});
      } else {
        await sendMessage(chatId, promptText, {
          reply_markup: { inline_keyboard: promptKeyboard },
        });
      }
      return;
    }

    if (data.startsWith('admin:delbrowse:')) {
      const [, , pageStr, queryKey] = data.split(':');
      const nextPage = Number.parseInt(pageStr || '1', 10) || 1;
      const searchText = searchCache.get(queryKey || '') || '';
      pendingAdminAction.set(userId, { type: 'delete_post_id' });
      await answerCallbackQuery(query.id).catch(() => {});
      await sendAdminDeleteBrowser(chatId, searchText, nextPage, messageId);
      return;
    }

    if (data.startsWith('admin:delpick:')) {
      const postId = Number.parseInt(data.slice('admin:delpick:'.length), 10);
      const post = await getPostById(postId);
      if (!post) {
        await answerCallbackQuery(query.id, 'Post already deleted or not found', true).catch(
          () => {},
        );
        await sendAdminDeleteBrowser(chatId, '', 1, messageId);
        return;
      }
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id).catch(() => {});
      await sendDeleteConfirm(chatId, post, messageId);
      return;
    }

    if (data.startsWith('admin:confirm_delete:')) {
      const rest = data.slice('admin:confirm_delete:'.length);
      const [idStr, scope = 'db'] = rest.split(':');
      const postId = Number.parseInt(idStr || '', 10);
      const existing = await getPostById(postId);
      const deleted = await deletePostById(postId);

      let removedFromChannel = false;
      if (deleted && scope === 'both' && existing) {
        removedFromChannel = await deleteMessage(
          existing.db_chat_id,
          existing.db_message_id,
        )
          .then(() => true)
          .catch(() => false);
      }

      await answerCallbackQuery(
        query.id,
        deleted ? `Deleted #${postId}` : 'Post not found',
      ).catch(() => {});

      if (messageId) {
        const msgText = !deleted
          ? `Post <code>#${postId}</code> was not found.`
          : scope === 'both'
            ? removedFromChannel
              ? `Deleted <code>#${postId}</code> from the website, bot catalog, and DB channel.`
              : `Deleted <code>#${postId}</code> from the website & bot catalog (could not delete message in DB channel — check bot delete permissions).`
            : `Deleted <code>#${postId}</code> from the website & bot catalog.`;

        await editMessageText(chatId, messageId, msgText, {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '🔢 Delete Another by ID', callback_data: 'admin:delete_by_id' },
                { text: '📋 Browse Videos', callback_data: 'admin:delete' },
              ],
              BACK_TO_ADMIN_ROW,
            ],
          },
        }).catch(() => {});
      }
      return;
    }

    if (data === 'admin:ban') {
      pendingAdminAction.set(userId, { type: 'ban_user_id' });
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>🚫 Ban User</b>\n\nSend the numeric Telegram User ID to ban:',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:unban') {
      pendingAdminAction.set(userId, { type: 'unban_user_id' });
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>✅ Unban User</b>\n\nSend the numeric Telegram User ID to unban:',
          { reply_markup: { inline_keyboard: [CANCEL_ACTION_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:clear') {
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          '<b>🧹 Clear Index</b>\n\nAre you sure you want to delete <b>all indexed posts</b> from the Neon database?',
          {
            reply_markup: {
              inline_keyboard: [
                [
                  { text: 'Yes, Clear All Posts', callback_data: 'admin:confirm_clear' },
                  { text: 'Cancel', callback_data: 'admin:panel' },
                ],
              ],
            },
          },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'admin:confirm_clear') {
      const count = await clearAllPosts();
      await answerCallbackQuery(query.id, `Cleared ${count} posts`).catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          `Cleared <b>${count}</b> indexed posts from the database.`,
          { reply_markup: { inline_keyboard: [BACK_TO_ADMIN_ROW] } },
        ).catch(() => {});
      }
      return;
    }

    if (data === 'idx:cancel') {
      pendingForwardByAdmin.delete(userId);
      pendingAdminAction.delete(userId);
      await answerCallbackQuery(query.id, 'Cancelled').catch(() => {});
      if (messageId) {
        await editMessageText(chatId, messageId, 'Cancelled.').catch(() => {});
      }
      return;
    }

    if (data.startsWith('idx:setdb:')) {
      const channelId = data.slice('idx:setdb:'.length);
      await setSetting('db_channel_id', channelId);
      await answerCallbackQuery(query.id, 'DB Channel saved').catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          `DB Channel set to <code>${escapeHtml(channelId)}</code>.\n\nNow forward the <b>last message</b> from your source channel to index all posts.`,
        ).catch(() => {});
      }
      return;
    }

    if (data.startsWith('idx:all:') || data.startsWith('idx:new:')) {
      const target = pendingForwardByAdmin.get(userId);
      const dbChannelId = await getConfiguredDbChannelId();
      if (!target || !dbChannelId) {
        await answerCallbackQuery(
          query.id,
          'Forward expired or DB channel not set. Forward again.',
          true,
        ).catch(() => {});
        return;
      }

      let startId = 1;
      let endId = target.lastMessageId;
      if (data.startsWith('idx:new:')) {
        const parts = data.split(':');
        startId = Number.parseInt(parts[2] || '1', 10);
        endId = Number.parseInt(parts[3] || String(target.lastMessageId), 10);
      }

      await answerCallbackQuery(query.id, 'Starting index...').catch(() => {});
      if (messageId) {
        await editMessageText(
          chatId,
          messageId,
          `Queued indexing for <b>${escapeHtml(target.sourceTitle)}</b> (${startId} → ${endId}).`,
        ).catch(() => {});
      }

      const res = await startSessionlessIndexJob({
        sourceChatId: target.sourceChatId,
        sourceTitle: target.sourceTitle,
        dbChannelId,
        adminChatId: chatId,
        startId,
        endId,
      });

      if (!res.ok) {
        await sendMessage(chatId, escapeHtml(res.message));
      }
      return;
    }
  }
}

async function handleInlineQuery(inlineQuery: TelegramInlineQuery): Promise<void> {
  const q = inlineQuery.query.trim();
  const { items } = await listPosts({ query: q, page: 1, limit: 15 });
  const botUsername = getEffectiveBotUsername();

  const results = items.map((post) => ({
    type: 'article',
    id: `post_${post.id}`,
    title: post.title,
    description: post.video_link ? 'Tap to share or get in bot' : `Post #${post.id}`,
    input_message_content: {
      message_text: `<b>${escapeHtml(post.title)}</b>${
        botUsername
          ? `\n<a href="https://t.me/${encodeURIComponent(botUsername)}?start=post_${post.id}">Get Post in Bot</a>`
          : ''
      }`,
      parse_mode: 'HTML',
    },
  }));

  await tgCall('answerInlineQuery', {
    inline_query_id: inlineQuery.id,
    results,
    cache_time: 15,
  }).catch(() => {});
}

export async function processTelegramUpdate(update: TelegramUpdate): Promise<void> {
  try {
    if (update.channel_post) {
      await handleChannelPost(update.channel_post);
      return;
    }
    if (update.callback_query) {
      await handleCallbackQuery(update.callback_query);
      return;
    }
    if (update.inline_query) {
      await handleInlineQuery(update.inline_query);
      return;
    }
    if (update.message && update.message.chat.type === 'private') {
      await handlePrivateMessage(update.message);
    }
  } catch (err) {
    if (err instanceof TelegramApiError) {
      console.error(`Telegram update error (${err.errorCode}):`, err.message);
    } else {
      console.error('Telegram update processing error:', err);
    }
  }
}
