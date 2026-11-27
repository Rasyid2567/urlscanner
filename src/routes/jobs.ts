import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { AppContext } from '../server.js';

export function createJobsRouter(ctx: AppContext): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    return c.json({ jobs: ctx.db.listJobs(25) });
  });

  app.post('/:id/cancel', (c) => {
    const id = c.req.param('id');
    const job = ctx.jobs.cancelJob(id);
    if (!job) {
      return c.json({ error: 'Job tidak ditemukan' }, 404);
    }
    return c.json({ job });
  });

  app.get('/stream', (c) => {
    return streamSSE(c, async (stream) => {
      let alive = true;
      const sendEvent = async (event: string, data: unknown) => {
        if (!alive) return;
        try {
          await stream.writeSSE({
            event,
            data: JSON.stringify(data),
          });
        } catch {
          alive = false;
        }
      };

      // Send initial snapshot
      await sendEvent('snapshot', {
        jobs: ctx.db.listJobs(15),
        counts: ctx.db.getQueueCounts(),
      });

      const unsubscribe = ctx.jobs.subscribe((ev) => {
        void sendEvent(ev.type, ev);
      });

      const heartbeat = setInterval(() => {
        void sendEvent('ping', { ts: Date.now() });
      }, 20000);

      stream.onAbort(() => {
        alive = false;
        clearInterval(heartbeat);
        unsubscribe();
      });

      while (alive) {
        await stream.sleep(1000);
      }
    });
  });

  return app;
}
