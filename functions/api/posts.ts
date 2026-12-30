import type {
  CatalogCategory,
  DbPostRecord,
  PaginatedPostsResponse,
} from '../../src/shared/types';
import {
  type CfPagesContext,
  ensureBotUsername,
  getDb,
  jsonResponse,
  normalizePostRowCf,
  toCatalogPost,
} from '../_lib/cf';

export async function onRequestGet(context: CfPagesContext): Promise<Response> {
  const db = getDb(context.env);
  if (!db) {
    return jsonResponse(
      {
        error:
          'Cloudflare D1 binding "DB" is not configured on this Worker. Bind your D1 database as DB in Settings -> Bindings.',
      },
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
    const rawCat = Number.parseInt(url.searchParams.get('category') || '', 10);
    const categoryId = Number.isInteger(rawCat) && rawCat > 0 ? rawCat : null;
    const offset = (page - 1) * limit;

    let categories: CatalogCategory[] = [];
    let hasCategoriesSchema = true;
    try {
      const catRes = await db
        .prepare(
          `SELECT c.id AS id,
                  c.name AS name,
                  COUNT(p.id) AS post_count
           FROM categories c
           LEFT JOIN posts p
             ON p.category_id = c.id
             OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND p.source_chat_id = c.source_chat_id)
           GROUP BY c.id
           ORDER BY c.name ASC`,
        )
        .all<{ id: number; name: string; post_count: number }>();

      categories = (catRes.results || []).map((c) => ({
        id: Number(c.id),
        name: String(c.name),
        postCount: Number(c.post_count || 0),
      }));
    } catch {
      hasCategoriesSchema = false;
      categories = [];
    }

    const pattern = q ? `%${q.toLowerCase().replace(/[%_\\]/g, '\\$&')}%` : null;

    let total = 0;
    let items: DbPostRecord[] = [];

    if (hasCategoriesSchema) {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (categoryId) {
        params.push(categoryId, categoryId);
        conditions.push(
          `(p.category_id = ? OR EXISTS (SELECT 1 FROM categories fc WHERE fc.id = ? AND fc.source_chat_id IS NOT NULL AND fc.source_chat_id = p.source_chat_id))`,
        );
      }

      if (pattern) {
        params.push(pattern, pattern);
        conditions.push(
          `(LOWER(p.title) LIKE ? ESCAPE '\\' OR LOWER(p.caption) LIKE ? ESCAPE '\\')`,
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const [countRow, rowsRes] = await Promise.all([
        db
          .prepare(`SELECT COUNT(*) AS total FROM posts p ${whereClause}`)
          .bind(...params)
          .first<{ total: number }>(),
        db
          .prepare(
            `SELECT p.id, p.title, p.caption, p.thumbnail_file_id, p.thumbnail_url, p.video_link,
                    p.filenext_file_id, p.source_chat_id, p.source_message_id, p.db_chat_id,
                    p.db_message_id,
                    COALESCE(p.category_id, c.id) AS category_id,
                    c.name AS category_name,
                    p.deliver_count, p.created_at
             FROM posts p
             LEFT JOIN categories c
               ON c.id = p.category_id
               OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id)
             ${whereClause}
             ORDER BY p.id DESC
             LIMIT ? OFFSET ?`,
          )
          .bind(...params, limit, offset)
          .all<Record<string, unknown>>(),
      ]);

      total = Number(countRow?.total || 0);
      items = (rowsRes.results || []).map(normalizePostRowCf);
    } else if (pattern) {
      const [countRow, rowsRes] = await Promise.all([
        db
          .prepare(
            `SELECT COUNT(*) AS total
             FROM posts
             WHERE LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(caption) LIKE ? ESCAPE '\\'`,
          )
          .bind(pattern, pattern)
          .first<{ total: number }>(),
        db
          .prepare(
            `SELECT *
             FROM posts
             WHERE LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(caption) LIKE ? ESCAPE '\\'
             ORDER BY id DESC
             LIMIT ? OFFSET ?`,
          )
          .bind(pattern, pattern, limit, offset)
          .all<Record<string, unknown>>(),
      ]);
      total = Number(countRow?.total || 0);
      items = (rowsRes.results || []).map(normalizePostRowCf);
    } else {
      const [countRow, rowsRes] = await Promise.all([
        db.prepare(`SELECT COUNT(*) AS total FROM posts`).first<{ total: number }>(),
        db
          .prepare(`SELECT * FROM posts ORDER BY id DESC LIMIT ? OFFSET ?`)
          .bind(limit, offset)
          .all<Record<string, unknown>>(),
      ]);
      total = Number(countRow?.total || 0);
      items = (rowsRes.results || []).map(normalizePostRowCf);
    }

    const botUsername = await ensureBotUsername(context.env);
    const payload: PaginatedPostsResponse = {
      items: items.map(toCatalogPost),
      categories,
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
