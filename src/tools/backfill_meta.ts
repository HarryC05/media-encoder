// src/tools/backfill_meta.ts
import { statSync } from 'fs';
import pg from 'pg';
import { Config } from '../config.js';
import { initDb, markSuccessByPath } from '../db.js';

// Updates size_bytes + mtime for all SUCCESS rows to match what's on disk.
// This prevents rescans from re-queuing due to stale metadata.
(async () => {
  await initDb();

  const pool = new pg.Pool({ connectionString: Config.DATABASE_URL });
  const { rows } = await pool.query(
    `SELECT path FROM jobs WHERE status='success'`
  );

  let updated = 0, missing = 0, errors = 0;
  for (const { path } of rows as { path: string }[]) {
    try {
      const st = statSync(path);
      await markSuccessByPath(path, st.size, st.mtimeMs / 1000);
      updated++;
    } catch (e: any) {
      if (e?.code === 'ENOENT') missing++; else errors++;
    }
  }

  console.log(`backfill: updated=${updated}, missing=${missing}, errors=${errors}`);
  await pool.end();
})();