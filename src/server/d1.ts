export interface D1QueryMeta {
  changes?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
}

export interface D1QueryResult<T = Record<string, unknown>> {
  results: T[];
  meta: D1QueryMeta;
  success: boolean;
}

interface D1ApiEnvelope<T> {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: Array<{
    success?: boolean;
    results?: T[];
    meta?: D1QueryMeta;
  }>;
}

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{16,64}$/i;
const DATABASE_ID_PATTERN = /^[a-f0-9-]{16,64}$/i;

function getD1Config(): {
  accountId: string;
  databaseId: string;
  apiToken: string;
} | null {
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const databaseId = (process.env.CLOUDFLARE_D1_DATABASE_ID || '').trim();
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();

  if (!accountId || !databaseId || !apiToken) {
    return null;
  }
  if (!ACCOUNT_ID_PATTERN.test(accountId) || !DATABASE_ID_PATTERN.test(databaseId)) {
    return null;
  }
  return { accountId, databaseId, apiToken };
}

export function hasD1Database(): boolean {
  return getD1Config() !== null;
}

function normalizeParam(value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function d1Query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
  options?: { retries?: number },
): Promise<D1QueryResult<T>> {
  const cfg = getD1Config();
  if (!cfg) {
    throw new Error(
      'Cloudflare D1 is not configured (set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, and CLOUDFLARE_API_TOKEN).',
    );
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    cfg.accountId,
  )}/d1/database/${encodeURIComponent(cfg.databaseId)}/query`;

  const normalizedParams = params.map(normalizeParam);
  const maxRetries = options?.retries ?? 2;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        normalizedParams.length > 0 ? { sql, params: normalizedParams } : { sql },
      ),
    });

    if ((resp.status === 429 || resp.status >= 500) && attempt < maxRetries) {
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      continue;
    }

    const data = (await resp.json().catch(() => null)) as D1ApiEnvelope<T> | null;
    if (!resp.ok || !data?.success) {
      const errMsg =
        data?.errors?.map((e) => e.message).filter(Boolean).join('; ') ||
        `Cloudflare D1 request failed with HTTP ${resp.status}`;
      const error = new Error(errMsg);
      throw error;
    }

    const first = data.result?.[0];
    return {
      results: Array.isArray(first?.results) ? first.results : [],
      meta: first?.meta || {},
      success: Boolean(first?.success ?? true),
    };
  }

  throw new Error('Cloudflare D1 request failed after retries.');
}

/**
 * Runs one or more schema DDL statements via D1's /query endpoint.
 * Statements are sent sequentially so indexes always follow table creation cleanly.
 */
export async function d1ExecBatch(statements: string[]): Promise<void> {
  for (const rawSql of statements) {
    const stmt = rawSql.trim();
    if (!stmt) continue;
    await d1Query(stmt);
  }
}
