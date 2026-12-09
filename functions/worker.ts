import type { CfEnv, CfPagesContext } from './_lib/cf';
import { onRequestPost as handleDeliver } from './api/deliver';
import { onRequestPost as handleDeliverBulk } from './api/deliver/bulk';
import { onRequestGet as handlePosts } from './api/posts';
import { onRequestGet as handleThumb } from './api/thumb/[fileId]';

interface WorkerEnv extends CfEnv {
  ASSETS?: {
    fetch: (request: Request) => Promise<Response>;
  };
}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: WorkerExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204 });
      }

      const makeContext = (params: Record<string, string> = {}): CfPagesContext => ({
        request,
        env,
        params,
        waitUntil: ctx ? (p) => ctx.waitUntil(p) : undefined,
      });

      if (pathname === '/api/posts' && request.method === 'GET') {
        return handlePosts(makeContext());
      }

      if (pathname === '/api/deliver' && request.method === 'POST') {
        return handleDeliver(makeContext());
      }

      if (pathname === '/api/deliver/bulk' && request.method === 'POST') {
        return handleDeliverBulk(makeContext());
      }

      if (
        pathname.startsWith('/api/thumb/') &&
        (request.method === 'GET' || request.method === 'HEAD')
      ) {
        const rawFileId = pathname.slice('/api/thumb/'.length);
        let decodedFileId = rawFileId;
        try {
          decodedFileId = decodeURIComponent(rawFileId);
        } catch {
          return new Response('Invalid file id', { status: 400 });
        }
        return handleThumb(makeContext({ fileId: decodedFileId }));
      }

      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not found', { status: 404 });
  },
};
