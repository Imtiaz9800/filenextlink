import {
  hasSourceMessage,
  setSetting,
  upsertPost,
} from './db.ts';
import {
  isIndexableChannelPost,
  parseTelegramChannelPost,
} from './postParser.ts';
import {
  TelegramApiError,
  editMessageText,
  escapeHtml,
  forwardMessage,
  sendMessage,
} from './telegramApi.ts';

export interface IndexJobState {
  sourceChatId: string;
  sourceTitle: string;
  dbChannelId: string;
  categoryId: number | null;
  categoryName: string | null;
  adminChatId: number;
  statusMessageId: number;
  startId: number;
  endId: number;
  currentId: number;
  indexed: number;
  skipped: number;
  duplicates: number;
  errors: number;
  cancelled: boolean;
  running: boolean;
  startedAt: number;
}

let activeJob: IndexJobState | null = null;

export function getActiveIndexJob(): IndexJobState | null {
  return activeJob;
}

export function cancelActiveIndexJob(): boolean {
  if (!activeJob || !activeJob.running) return false;
  activeJob.cancelled = true;
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatProgress(job: IndexJobState, heading: string): string {
  const total = Math.max(1, job.endId - job.startId + 1);
  const processed = Math.min(total, Math.max(0, job.currentId - job.startId + 1));
  const pct = Math.round((processed / total) * 100);
  const elapsedSec = Math.max(1, Math.round((Date.now() - job.startedAt) / 1000));

  return [
    `<b>${escapeHtml(heading)}</b>`,
    job.categoryName ? `Category: <b>${escapeHtml(job.categoryName)}</b>` : '',
    `Source: <code>${escapeHtml(job.sourceTitle)}</code>`,
    `Range: <code>${job.startId}</code> → <code>${job.endId}</code> (${pct}%)`,
    '',
    `Indexed: <b>${job.indexed}</b>`,
    `Already saved: <b>${job.duplicates}</b>`,
    `Skipped empty/deleted: <b>${job.skipped}</b>`,
    `Errors: <b>${job.errors}</b>`,
    `Elapsed: <code>${elapsedSec}s</code>`,
  ]
    .filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''))
    .join('\n');
}

export async function startSessionlessIndexJob(params: {
  sourceChatId: string;
  sourceTitle: string;
  dbChannelId: string;
  adminChatId: number;
  startId: number;
  endId: number;
  categoryId?: number | null;
  categoryName?: string | null;
}): Promise<{ ok: boolean; message: string }> {
  if (activeJob?.running) {
    return {
      ok: false,
      message: 'An indexing job is already running. Use /stopindex first.',
    };
  }

  const startId = Math.max(1, Math.floor(params.startId));
  const endId = Math.max(startId, Math.floor(params.endId));

  // Save the source channel ID for future auto-indexing
  await setSetting('source_channel_id', params.sourceChatId);

  const initialMsg = await sendMessage(
    params.adminChatId,
    `<b>Starting sessionless index...</b>${
      params.categoryName ? `\nCategory: <b>${escapeHtml(params.categoryName)}</b>` : ''
    }\nRange: <code>${startId}</code> → <code>${endId}</code>`,
    {
      reply_markup: {
        inline_keyboard: [[{ text: 'Stop Indexing', callback_data: 'admin:stopindex' }]],
      },
    },
  );

  const job: IndexJobState = {
    sourceChatId: params.sourceChatId,
    sourceTitle: params.sourceTitle,
    dbChannelId: params.dbChannelId,
    categoryId: params.categoryId ?? null,
    categoryName: params.categoryName ?? null,
    adminChatId: params.adminChatId,
    statusMessageId: initialMsg.message_id,
    startId,
    endId,
    currentId: startId - 1,
    indexed: 0,
    skipped: 0,
    duplicates: 0,
    errors: 0,
    cancelled: false,
    running: true,
    startedAt: Date.now(),
  };

  activeJob = job;

  // Run asynchronously so the Telegram webhook responds immediately
  void runIndexLoop(job);

  return { ok: true, message: 'Indexing started.' };
}

async function runIndexLoop(job: IndexJobState): Promise<void> {
  let lastProgressUpdate = Date.now();
  let consecutiveFatalErrors = 0;

  try {
    for (let msgId = job.startId; msgId <= job.endId; msgId++) {
      if (job.cancelled) {
        break;
      }

      job.currentId = msgId;

      try {
        const alreadyIndexed = await hasSourceMessage(job.sourceChatId, msgId);
        if (alreadyIndexed) {
          job.duplicates += 1;
        } else {
          // Forward into the DB channel; Telegram returns the full Message object
          // with photo file_id, caption, entities, and inline links (no user session needed).
          const forwarded = await forwardMessage(
            job.dbChannelId,
            job.sourceChatId,
            msgId,
          );

          consecutiveFatalErrors = 0;

          if (!isIndexableChannelPost(forwarded)) {
            job.skipped += 1;
          } else {
            const parsed = parseTelegramChannelPost(forwarded, msgId);
            const result = await upsertPost({
              title: parsed.title,
              caption: parsed.caption,
              thumbnailFileId: parsed.thumbnailFileId,
              videoLink: parsed.videoLink,
              sourceChatId: job.sourceChatId,
              sourceMessageId: msgId,
              dbChatId: job.dbChannelId,
              dbMessageId: forwarded.message_id,
              categoryId: job.categoryId,
            });
            if (result.inserted) {
              job.indexed += 1;
            } else {
              job.duplicates += 1;
            }
          }

          // Pace channel posts gently to stay well clear of Telegram flood limits
          await sleep(1100);
        }
      } catch (err) {
        if (err instanceof TelegramApiError) {
          const desc = err.message.toLowerCase();
          // Normal for deleted messages, service messages, or non-forwardable system notices
          if (
            err.errorCode === 400 &&
            (desc.includes('message to forward not found') ||
              desc.includes('message_id_invalid') ||
              desc.includes("can't be forwarded") ||
              desc.includes('message is not found'))
          ) {
            job.skipped += 1;
            consecutiveFatalErrors = 0;
            await sleep(180);
          } else if (err.errorCode === 403 || desc.includes('chat not found')) {
            job.errors += 1;
            consecutiveFatalErrors += 1;
            if (consecutiveFatalErrors >= 3) {
              job.cancelled = true;
              await editMessageText(
                job.adminChatId,
                job.statusMessageId,
                `<b>Indexing stopped:</b> Bot lacks permission in Source or DB channel.\n<code>${escapeHtml(err.message)}</code>\n\nMake sure the bot is an Admin in both channels.`,
              ).catch(() => {});
              return;
            }
          } else {
            job.errors += 1;
            await sleep(1500);
          }
        } else {
          job.errors += 1;
          await sleep(1000);
        }
      }

      const now = Date.now();
      if (now - lastProgressUpdate >= 4500) {
        lastProgressUpdate = now;
        await editMessageText(
          job.adminChatId,
          job.statusMessageId,
          formatProgress(job, 'Indexing Channel Posts...'),
          {
            reply_markup: {
              inline_keyboard: [[{ text: 'Stop Indexing', callback_data: 'admin:stopindex' }]],
            },
          },
        ).catch(() => {});
      }
    }

    const finalTitle = job.cancelled ? 'Indexing Stopped' : 'Indexing Complete';
    await editMessageText(
      job.adminChatId,
      job.statusMessageId,
      formatProgress(job, finalTitle),
    ).catch(() => {});
  } finally {
    job.running = false;
  }
}
