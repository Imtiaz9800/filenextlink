import type { DeliverResponse } from '../../src/shared/types';
import {
  type CfPagesContext,
  deliverPostsToUserCf,
  ensureBotUsername,
  getBotToken,
  getMissingForceSubChannelsCf,
  getPostsByIdsCf,
  getSql,
  isUserBannedCf,
  jsonResponse,
  sendFileDeliveryLogCf,
  sendForceSubPromptCf,
  sendNewUserLogCf,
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
      const runBg = (promise: Promise<unknown>) => {
        if (context.waitUntil) {
          context.waitUntil(promise);
        } else {
          void promise;
        }
      };

      const { isNew } = await upsertBotUserCf(sql, verified.user);
      if (isNew) {
        runBg(sendNewUserLogCf(botToken, sql, context.env, verified.user, 'Mini App'));
      }
      if (await isUserBannedCf(sql, verified.user.id)) {
        return jsonResponse({ error: 'Your account is restricted.' }, 403);
      }

      const missingFsub = await getMissingForceSubChannelsCf(
        botToken,
        sql,
        context.env,
        verified.user.id,
      );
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
          return jsonResponse(payload);
        }
        await sendForceSubPromptCf(
          botToken,
          verified.user.id,
          missingFsub,
          `post:${post.id}`,
        ).catch(() => {});
        return jsonResponse(
          { error: 'Please join the required channel(s) in Telegram first.' },
          403,
        );
      }

      const result = await deliverPostsToUserCf(botToken, sql, verified.user.id, [post]);
      if (result.delivered > 0) {
        runBg(
          sendFileDeliveryLogCf(botToken, sql, context.env, {
            user: verified.user,
            posts: result.deliveredPosts,
            via: 'miniapp',
          }),
        );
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
