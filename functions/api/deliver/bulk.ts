import type { DeliverResponse } from '../../../src/shared/types';
import {
  type CfConvertedPostPayload,
  type CfPagesContext,
  MAX_BULK_SELECTION,
  createBulkBatchCf,
  deliverPostsToUserCf,
  ensureBotUsername,
  getBotToken,
  getConfiguredDeveloperApiKeyCf,
  getMissingForceSubChannelsCf,
  getPostsByIdsCf,
  getSql,
  getUserFilenextConfigCf,
  isUserBannedCf,
  jsonResponse,
  resolveCachedConvertedLinksCf,
  sendFileDeliveryLogCf,
  sendForceSubPromptCf,
  sendNewUserLogCf,
  upsertBotUserCf,
  verifyTelegramInitData,
} from '../../_lib/cf';

export async function onRequestPost(context: CfPagesContext): Promise<Response> {
  const sql = getSql(context.env);
  if (!sql) {
    return jsonResponse({ error: 'DATABASE_URL is not configured.' }, 503);
  }

  try {
    const body = (await context.request.json().catch(() => ({}))) as {
      postIds?: unknown;
      initData?: unknown;
    };
    const rawIds = body?.postIds;

    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return jsonResponse({ error: 'Select at least 1 post.' }, 400);
    }
    if (rawIds.length > MAX_BULK_SELECTION) {
      return jsonResponse(
        { error: `Maximum ${MAX_BULK_SELECTION} posts allowed per batch.` },
        400,
      );
    }

    const postIds = Array.from(
      new Set(
        rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0),
      ),
    ).slice(0, MAX_BULK_SELECTION);

    if (postIds.length === 0) {
      return jsonResponse({ error: 'No valid post IDs provided.' }, 400);
    }

    const posts = await getPostsByIdsCf(sql, postIds);
    if (posts.length === 0) {
      return jsonResponse({ error: 'Selected posts were not found.' }, 404);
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
        const batchToken = await createBulkBatchCf(
          sql,
          posts.map((p) => Number(p.id)),
        );
        if (botUsername) {
          const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=batch_${batchToken}`;
          const payload: DeliverResponse = {
            ok: true,
            deliveredCount: posts.length,
            deepLink,
            mode: 'deeplink',
            message: 'Join the required channel(s) in Telegram first to unlock these files',
          };
          return jsonResponse(payload);
        }
        await sendForceSubPromptCf(
          botToken,
          verified.user.id,
          missingFsub,
          `batch:${batchToken}`,
        ).catch(() => {});
        return jsonResponse(
          { error: 'Please join the required channel(s) in Telegram first.' },
          403,
        );
      }

      let convertedByPostId: Map<number, CfConvertedPostPayload> | undefined;
      const [userFilenextConfig, developerKey] = await Promise.all([
        getUserFilenextConfigCf(sql, verified.user.id),
        getConfiguredDeveloperApiKeyCf(sql, context.env),
      ]);

      if (userFilenextConfig?.apiKey && userFilenextConfig.convertEnabled && developerKey) {
        const resolved = await resolveCachedConvertedLinksCf(
          sql,
          verified.user.id,
          userFilenextConfig.apiKey,
          posts,
        );
        if (!resolved.allCached && botUsername) {
          const batchToken = await createBulkBatchCf(
            sql,
            posts.map((p) => Number(p.id)),
          );
          const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=batch_${batchToken}`;
          const payload: DeliverResponse = {
            ok: true,
            deliveredCount: posts.length,
            deepLink,
            mode: 'deeplink',
            message: `Open in Telegram bot to convert ${posts.length} post${posts.length === 1 ? '' : 's'} to your FileNext account`,
          };
          return jsonResponse(payload);
        }
        if (resolved.allCached && resolved.convertedByPostId.size > 0) {
          convertedByPostId = resolved.convertedByPostId;
        }
      }

      const result = await deliverPostsToUserCf(
        botToken,
        sql,
        verified.user.id,
        posts,
        convertedByPostId,
      );
      if (result.delivered > 0) {
        runBg(
          sendFileDeliveryLogCf(botToken, sql, context.env, {
            user: verified.user,
            posts: result.deliveredPosts,
            via: 'miniapp',
            convertedCount: result.converted,
          }),
        );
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
        return jsonResponse(payload);
      }

      if (botUsername) {
        const batchToken = await createBulkBatchCf(
          sql,
          posts.map((p) => Number(p.id)),
        );
        const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=batch_${batchToken}`;
        const payload: DeliverResponse = {
          ok: true,
          deliveredCount: posts.length,
          deepLink,
          mode: 'deeplink',
          message: `Tap Open in Telegram to receive ${posts.length} post${posts.length === 1 ? '' : 's'}`,
        };
        return jsonResponse(payload);
      }

      const failPayload: DeliverResponse = {
        ok: false,
        deliveredCount: 0,
        failedCount: posts.length,
        mode: 'telegram',
        message: 'Open the bot and press Start first, then try again.',
      };
      return jsonResponse(failPayload, 422);
    }

    if (botUsername) {
      const batchToken = await createBulkBatchCf(
        sql,
        posts.map((p) => Number(p.id)),
      );
      const deepLink = `https://t.me/${encodeURIComponent(botUsername)}?start=batch_${batchToken}`;
      const payload: DeliverResponse = {
        ok: true,
        deliveredCount: posts.length,
        deepLink,
        mode: 'deeplink',
        message: `Open in Telegram to receive ${posts.length} post${posts.length === 1 ? '' : 's'}`,
      };
      return jsonResponse(payload);
    }

    return jsonResponse(
      { error: 'BOT_TOKEN or BOT_USERNAME is not configured on Cloudflare Pages.' },
      503,
    );
  } catch (error) {
    console.error('CF POST /api/deliver/bulk error:', error);
    return jsonResponse({ error: 'Bulk delivery failed. Please try again.' }, 500);
  }
}
