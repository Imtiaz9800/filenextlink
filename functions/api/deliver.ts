import type { DeliverResponse } from '../../src/shared/types';
import {
  type CfPagesContext,
  deliverPostsToUserCf,
  ensureBotUsername,
  getBotToken,
  getPostsByIdsCf,
  getSql,
  isUserBannedCf,
  jsonResponse,
  upsertBotUserCf,
  verifyTelegramInitData,
} from '../_lib/cf';

export async function onRequestPost(context: CfPagesContext): Promise<Response> {
  const sql = getSql(context.env);
  if (!sql) {
    return jsonResponse({ error: 'DATABASE_URL is not configured.' }, 503);
  }

  try {
    const body = (await context.request.json().catch(() => ({}))) as {
      postId?: unknown;
      initData?: unknown;
    };
    const postId = Number(body?.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      return jsonResponse({ error: 'Invalid postId' }, 400);
    }

    const posts = await getPostsByIdsCf(sql, [postId]);
    const post = posts[0];
    if (!post) {
      return jsonResponse({ error: 'Post not found' }, 404);
    }

    const initDataRaw =
      (context.request.headers.get('x-telegram-init-data') || '').trim() ||
      (typeof body?.initData === 'string' ? body.initData.trim() : '');

    const botToken = getBotToken(context.env);
    const verified = await verifyTelegramInitData(initDataRaw, botToken);
    const botUsername = await ensureBotUsername(context.env);

    if (verified && botToken) {
      await upsertBotUserCf(sql, verified.user);
      if (await isUserBannedCf(sql, verified.user.id)) {
        return jsonResponse({ error: 'Your account is restricted.' }, 403);
      }

      const result = await deliverPostsToUserCf(botToken, sql, verified.user.id, [post]);
      if (result.delivered > 0) {
        const payload: DeliverResponse = {
          ok: true,
          deliveredCount: result.delivered,
          failedCount: result.failed,
          mode: 'telegram',
          message: 'Sent to your Telegram chat',
        };
        return jsonResponse(payload);
      }

      if (botUsername) {
        const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=post_${post.id}`;
        const payload: DeliverResponse = {
          ok: true,
          deliveredCount: 1,
          deepLink,
          mode: 'deeplink',
          message: 'Tap Open in Telegram to start the bot and receive this post',
        };
        return jsonResponse(payload);
      }

      const failPayload: DeliverResponse = {
        ok: false,
        deliveredCount: 0,
        failedCount: 1,
        mode: 'telegram',
        message: 'Open the bot and press Start first, then try again.',
      };
      return jsonResponse(failPayload, 422);
    }

    if (botUsername) {
      const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=post_${post.id}`;
      const payload: DeliverResponse = {
        ok: true,
        deliveredCount: 1,
        deepLink,
        mode: 'deeplink',
        message: 'Open in Telegram to receive this post',
      };
      return jsonResponse(payload);
    }

    return jsonResponse(
      { error: 'BOT_TOKEN or BOT_USERNAME is not configured on Cloudflare Pages.' },
      503,
    );
  } catch (error) {
    console.error('CF POST /api/deliver error:', error);
    return jsonResponse({ error: 'Delivery failed. Please try again.' }, 500);
  }
}
