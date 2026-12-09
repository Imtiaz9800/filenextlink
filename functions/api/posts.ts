import type {
  CatalogCategory,
  DbPostRecord,
  PaginatedPostsResponse,
} from '../../src/shared/types';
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
      { error: 'DATABASE_URL is not configured in Cloudflare environment variables.' },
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

    // Fetch categories gracefully (if categories table hasn't been migrated yet, fall back to [])
    let categories: CatalogCategory[] = [];
    let hasCategoriesSchema = true;
    try {
      const catRows = await sql`
        SELECT c.id::int AS id,
               c.name,
               COUNT(p.id)::int AS post_count
        FROM categories c
        LEFT JOIN posts p
          ON p.category_id = c.id
          OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND p.source_chat_id = c.source_chat_id)
        GROUP BY c.id
        ORDER BY c.name ASC
      `;
      categories = (catRows as Array<{ id: number; name: string; post_count: number }>).map(
        (c) => ({
          id: Number(c.id),
          name: String(c.name),
          postCount: Number(c.post_count || 0),
        }),
      );
    } catch {
      hasCategoriesSchema = false;
      categories = [];
    }

    let items: DbPostRecord[];
    let total = 0;

    const pattern = q ? `%${q.replace(/[%_\\]/g, '\\$&')}%` : null;

    if (hasCategoriesSchema) {
      if (categoryId && pattern) {
        const [countRows, rows] = await Promise.all([
          sql`
            SELECT COUNT(*)::int AS total
            FROM posts p
            WHERE (
              p.category_id = ${categoryId}
              OR EXISTS (
                SELECT 1 FROM categories fc
                WHERE fc.id = ${categoryId}
                  AND fc.source_chat_id IS NOT NULL
                  AND fc.source_chat_id = p.source_chat_id
              )
            )
            AND (p.title ILIKE ${pattern} ESCAPE '\' OR p.caption ILIKE ${pattern} ESCAPE '\')
          `,
          sql`
            SELECT p.id, p.title, p.caption, p.thumbnail_file_id, p.thumbnail_url, p.video_link,
                   p.source_chat_id::text, p.source_message_id::int, p.db_chat_id::text,
                   p.db_message_id::int,
                   COALESCE(p.category_id, c.id)::int AS category_id,
                   c.name AS category_name,
                   p.deliver_count, p.created_at
            FROM posts p
            LEFT JOIN categories c
              ON c.id = p.category_id
              OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id)
            WHERE (
              p.category_id = ${categoryId}
              OR EXISTS (
                SELECT 1 FROM categories fc
                WHERE fc.id = ${categoryId}
                  AND fc.source_chat_id IS NOT NULL
                  AND fc.source_chat_id = p.source_chat_id
              )
            )
            AND (p.title ILIKE ${pattern} ESCAPE '\' OR p.caption ILIKE ${pattern} ESCAPE '\')
            ORDER BY p.id DESC
            LIMIT ${limit} OFFSET ${offset}
          `,
        ]);
        total = Number((countRows[0] as { total?: number } | undefined)?.total || 0);
        items = rows as DbPostRecord[];
      } else if (categoryId) {
        const [countRows, rows] = await Promise.all([
          sql`
            SELECT COUNT(*)::int AS total
            FROM posts p
            WHERE (
              p.category_id = ${categoryId}
              OR EXISTS (
                SELECT 1 FROM categories fc
                WHERE fc.id = ${categoryId}
                  AND fc.source_chat_id IS NOT NULL
                  AND fc.source_chat_id = p.source_chat_id
              )
            )
          `,
          sql`
            SELECT p.id, p.title, p.caption, p.thumbnail_file_id, p.thumbnail_url, p.video_link,
                   p.source_chat_id::text, p.source_message_id::int, p.db_chat_id::text,
                   p.db_message_id::int,
                   COALESCE(p.category_id, c.id)::int AS category_id,
                   c.name AS category_name,
                   p.deliver_count, p.created_at
            FROM posts p
            LEFT JOIN categories c
              ON c.id = p.category_id
              OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id)
            WHERE (
              p.category_id = ${categoryId}
              OR EXISTS (
                SELECT 1 FROM categories fc
                WHERE fc.id = ${categoryId}
                  AND fc.source_chat_id IS NOT NULL
                  AND fc.source_chat_id = p.source_chat_id
              )
            )
            ORDER BY p.id DESC
            LIMIT ${limit} OFFSET ${offset}
          `,
        ]);
        total = Number((countRows[0] as { total?: number } | undefined)?.total || 0);
        items = rows as DbPostRecord[];
      } else if (pattern) {
        const [countRows, rows] = await Promise.all([
          sql`
            SELECT COUNT(*)::int AS total
            FROM posts p
            WHERE p.title ILIKE ${pattern} ESCAPE '\' OR p.caption ILIKE ${pattern} ESCAPE '\'
          `,
          sql`
            SELECT p.id, p.title, p.caption, p.thumbnail_file_id, p.thumbnail_url, p.video_link,
                   p.source_chat_id::text, p.source_message_id::int, p.db_chat_id::text,
                   p.db_message_id::int,
                   COALESCE(p.category_id, c.id)::int AS category_id,
                   c.name AS category_name,
                   p.deliver_count, p.created_at
            FROM posts p
            LEFT JOIN categories c
              ON c.id = p.category_id
              OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id)
            WHERE p.title ILIKE ${pattern} ESCAPE '\' OR p.caption ILIKE ${pattern} ESCAPE '\'
            ORDER BY p.id DESC
            LIMIT ${limit} OFFSET ${offset}
          `,
        ]);
        total = Number((countRows[0] as { total?: number } | undefined)?.total || 0);
        items = rows as DbPostRecord[];
      } else {
        const [countRows, rows] = await Promise.all([
          sql`SELECT COUNT(*)::int AS total FROM posts`,
          sql`
            SELECT p.id, p.title, p.caption, p.thumbnail_file_id, p.thumbnail_url, p.video_link,
                   p.source_chat_id::text, p.source_message_id::int, p.db_chat_id::text,
                   p.db_message_id::int,
                   COALESCE(p.category_id, c.id)::int AS category_id,
                   c.name AS category_name,
                   p.deliver_count, p.created_at
            FROM posts p
            LEFT JOIN categories c
              ON c.id = p.category_id
              OR (p.category_id IS NULL AND c.source_chat_id IS NOT NULL AND c.source_chat_id = p.source_chat_id)
            ORDER BY p.id DESC
            LIMIT ${limit} OFFSET ${offset}
          `,
        ]);
        total = Number((countRows[0] as { total?: number } | undefined)?.total || 0);
        items = rows as DbPostRecord[];
      }
    } else if (pattern) {
      const [countRows, rows] = await Promise.all([
        sql`
          SELECT COUNT(*)::int AS total
          FROM posts
          WHERE title ILIKE ${pattern} ESCAPE '\' OR caption ILIKE ${pattern} ESCAPE '\'
        `,
        sql`
          SELECT * FROM posts
          WHERE title ILIKE ${pattern} ESCAPE '\' OR caption ILIKE ${pattern} ESCAPE '\'
          ORDER BY id DESC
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
          ORDER BY id DESC
          LIMIT ${limit} OFFSET ${offset}
        `,
      ]);
      total = Number((countRows[0] as { total?: number } | undefined)?.total || 0);
      items = rows as DbPostRecord[];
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
