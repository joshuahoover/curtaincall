import { RssSourceAdapter } from './adapters/rss';
import { TmdbAdapter } from './adapters/tmdb';
import { createApp } from './api/routes';
import { Repository } from './db/repository';
import { Env } from './worker-env';
import { runScheduledRefresh } from './jobs/refresh';

const app = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health' || url.pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('CurtainCall API is running. Build UI assets to serve frontend.', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const repo = new Repository(env.DB);
    const rss = new RssSourceAdapter();
    const tmdb = new TmdbAdapter(env.TMDB_READ_TOKEN);
    ctx.waitUntil(runScheduledRefresh(repo, rss, tmdb));
  },
} satisfies ExportedHandler<Env>;
