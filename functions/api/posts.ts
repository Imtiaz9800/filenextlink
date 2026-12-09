import type { DbPostRecord, PaginatedPostsResponse } from '../../src/shared/types';
import {
  type CfPagesContext,
  ensureBotUsername,
  getSql,
  jsonResponse,
  toCatalogPost,
} from '../_lib/cf';

export async function onRequestGet(context: CfPagesContext): Promise<Response> {
  const sql = getSql(context.env);
  if (!sql) {
    return jsonResponse(
      { error: 'DATABASE_URL is not configured in Cloudflare Pages environment variables.' },
      503,
    );
  }

  try {
    const url = new URL(context.request.url);
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
    const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(url.searchParams.get('limit') || '24', 10) || 24),
    );
    const offset = (page - 1) * limit;

    let items: DbPostRecord[];
    let total = 0;

    if (q) {
      const pattern = `%${q}%`;
      const [countRows, rows] = await Promise.all([
        sql`
          SELECT COUNT(*)::int AS total
          FROM posts
          WHERE title ILIKE ${pattern} OR caption ILIKE ${pattern}
        `,
        sql`
          SELECT * FROM posts
          WHERE title ILIKE ${pattern} OR caption ILIKE ${pattern}
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit} OFFSET ${offset}
        `,
      ]);
      total = Number((countRows[0] as { total?: number } | undefined)?.total || 0);
      items = rows as DbPostRecord[];
    } else {
      const [countRows, rows] = await Promise.all([
        sql`SELECT COUNT(*)::int AS total FROM posts`,
        sql`
          SELECT * FROM posts
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit} OFFSET ${offset}
        `,
      ]);
      total = Number((countRows[0] as { total?: number } | undefined)?.total || 0);
      items = rows as DbPostRecord[];
    }

    const botUsername = await ensureBotUsername(context.env);
    const payload: PaginatedPostsResponse = {
      items: items.map(toCatalogPost),
      page,
      limit,
      total,
      hasMore: page * limit < total,
      botUsername,
    };

    return jsonResponse(payload);
  } catch (error) {
    console.error('CF GET /api/posts error:', error);
    return jsonResponse({ error: 'Unable to load catalog.' }, 500);
  }
}
