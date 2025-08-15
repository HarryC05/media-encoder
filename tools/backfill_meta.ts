import pg from 'pg';
import { statSync } from 'fs';
import { markSuccessByPath } from '../src/db.js';

(async () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const { rows } = await pool.query(
    `SELECT path FROM jobs WHERE status='success'`
  );
  let ok = 0, miss = 0;
  for (const { path } of rows as { path: string }[]) {
    try {
      const st = statSync(path);
      await markSuccessByPath(path, st.size, st.mtimeMs / 1000);
      ok++;
    } catch { miss++; }
  }
  console.log(`backfill: updated=${ok}, missing_on_disk=${miss}`);
  await pool.end();
})();
