import chokidar from 'chokidar';
import { Config } from './config.js';
import { statSync } from 'fs';
import { shouldEnqueue, upsertJob } from './db.js';
import { asIndexPath } from './paths.js';

function isExcluded(path: string) {
  return Config.EXCLUDE_GLOB.some(g => path.endsWith(g.replace('*', '')));
}

async function stable(path: string, seconds: number): Promise<boolean> {
  try { statSync(path); } catch { return false; }
  let last = statSync(path).size;
  let start = Date.now();
  while ((Date.now() - start) / 1000 < seconds) {
    await new Promise(r => setTimeout(r, 1000));
    let s; try { s = statSync(path); } catch { return false; }
    if (s.size !== last) {
      last = s.size;
      // reset timer
      start = Date.now();
    }
  }
  return true;
}

export function startWatcher() {
  const dirs = Config.WATCH_DIRS;
  const watcher = chokidar.watch(dirs, { ignoreInitial: true, awaitWriteFinish: false, depth: 99 });

  const onCandidate = async (path: string) => {
    if (isExcluded(path)) return;
    const lower = path.toLowerCase();
    if (!lower.endsWith('.mkv') && !lower.endsWith('.mp4') && !lower.endsWith('.mov')) return;
    if (await stable(path, Config.STABILISE_SEC)) {
      const st = statSync(path);
      const key = asIndexPath(path);
      const decision = await shouldEnqueue(key, st.size, st.mtimeMs / 1000);
      if (decision === 'enqueue') {
        await upsertJob(key, st.size, st.mtimeMs / 1000);
      }
    }
  };

  watcher.on('add', onCandidate);
  watcher.on('change', () => {}); // noop
  return watcher;
}

export async function bulkScan() {
  const { readdirSync, statSync } = await import('fs');
  const { join } = await import('path');
  const visit = async (p: string) => {
    for (const name of readdirSync(p)) {
      const full = join(p, name);
      const s = statSync(full);
      if (s.isDirectory()) {
        visit(full);
      } else {
        const lower = full.toLowerCase();
        if ((lower.endsWith('.mkv') || lower.endsWith('.mp4') || lower.endsWith('.mov')) && !isExcluded(full)) {
          const key = asIndexPath(full);
          const decision = await shouldEnqueue(key, s.size, s.mtimeMs / 1000);
          if (decision === 'enqueue') {
            await upsertJob(key, s.size, s.mtimeMs / 1000);
          }
        }
      }
    }
  };
  for (const d of Config.WATCH_DIRS) visit(d);
}
