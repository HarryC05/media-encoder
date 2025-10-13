import Fastify from 'fastify';
import { bulkScan, startWatcher } from './watcher.js';
import { listJobs, retryFailed, shouldEnqueue, upsertJob } from './db.js';
import { Config, ensureDirs } from './config.js';
import { Worker } from './worker.js';
import { statSync } from 'fs';

export async function buildServer() {
  ensureDirs();
  const app = Fastify({ logger: true });
  // Clean any stale tmp artifacts older than ~30 minutes
  try {
    const { execSync } = await import('node:child_process');
    execSync(`find /tmp -maxdepth 1 -type f -name '*.tmp-*.mkv' -mmin +30 -delete || true`);
  } catch {}

  const worker = new Worker();
  const watcher = startWatcher();
  worker.start();

  // periodic rescan
  setInterval(() => bulkScan().catch(() => {}), Config.RESCAN_INTERVAL_SEC * 1000);

  app.get('/health', async () => ({ ok: true }));
  app.get('/jobs', async (req) => {
    const status = (req.query as any)?.status as string | undefined;
    return listJobs(status);
  });

  app.post('/scan', async () => { await bulkScan(); return { enqueued: true }; });

  app.post('/enqueue', async (req, reply) => {
    const body = req.body as { path: string };
    try {
      const st = statSync(body.path);
      const decision = await shouldEnqueue(body.path, st.size, st.mtimeMs / 1000);
      if (decision === 'enqueue') {
        await upsertJob(body.path, st.size, st.mtimeMs / 1000);
      }
      return { ok: true, decision };
    } catch {
      reply.code(400); return { ok: false, error: 'file not found' };
    }
  });

  app.post('/retry-failed', async () => { await retryFailed(); return { ok: true }; });

  app.addHook('onClose', async () => { await watcher.close(); worker.stop(); });
  return app;
}
