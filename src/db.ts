import pg from 'pg';
import { readFileSync } from 'fs';
import { Config } from './config.js';
import { asIndexPath } from './paths.js';

const pool = new pg.Pool({ connectionString: Config.DATABASE_URL });

export async function initDb() {
  const sql = readFileSync('sql/001_init.sql', 'utf8');
  await pool.query(sql);
}

export type JobRow = {
  id: number; path: string; status: string; retries: number; max_retries: number;
};

export type EnqueueDecision = 'enqueue' | 'skip' | 'already-active';

export async function shouldEnqueue(
  path: string,
  size: number,
  mtime: number
): Promise<EnqueueDecision> {
  let query = `SELECT status, size_bytes, mtime FROM jobs WHERE path = $1`;
  
  const params = asIndexPath(path);

  if (params.length > 1) {
    query = `SELECT status, size_bytes, mtime FROM jobs WHERE path = $1 OR path = $2`;
  }

  const { rows } = await pool.query(query, params);
  if (rows.length === 0) return 'enqueue';

  const r = rows[0];
  const sameMeta =
    (r.size_bytes ?? null) === size &&
    Number(r.mtime ?? NaN) === mtime;

  if (r.status === 'queued' || r.status === 'running') return 'already-active';
  if (r.status === 'success' && sameMeta) return 'skip';

  // success but file changed, or failed: re-enqueue
  return 'enqueue';
}


export async function upsertJob(path: string, size: number, mtime: number, priority = 100) {
  const actualPath = asIndexPath(path)[0];
  await pool.query(
    `INSERT INTO jobs(path,status,priority,retries,max_retries,size_bytes,mtime)
     VALUES($1,'queued',$2,0,$3,$4,$5)
     ON CONFLICT(path) DO UPDATE SET
       status = CASE
         WHEN jobs.status = 'failed' THEN 'queued'
         WHEN EXCLUDED.mtime != jobs.mtime OR EXCLUDED.size_bytes != jobs.size_bytes THEN 'queued'
         ELSE jobs.status
       END,
       priority = EXCLUDED.priority,
       size_bytes = EXCLUDED.size_bytes,
       mtime = EXCLUDED.mtime`,
    [actualPath, priority, Config.JOB_MAX_RETRIES, size, mtime]
  );
}

export async function listJobs(status?: string) {
  const res = await pool.query(`SELECT * FROM jobs ${status ? 'WHERE status = $1' : ''} ORDER BY created_at DESC LIMIT 500`, status ? [status] : []);
  return res.rows;
}

export async function claimJobs(limit: number): Promise<JobRow[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query(
      `SELECT id, path, status, retries, max_retries
       FROM jobs
       WHERE status = 'queued'
       ORDER BY priority, created_at
       FOR UPDATE SKIP LOCKED
       LIMIT $1`, [limit]
    );
    const ids = res.rows.map(r => r.id);
    if (ids.length) {
      await client.query(
        `UPDATE jobs SET status = 'running', started_at = now() WHERE id = ANY($1::bigint[])`, [ids]
      );
    }
    await client.query('COMMIT');
    return res.rows as JobRow[];
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function markSuccess(id: number, path: string, size: number | null, mtime: number | null) {
  await pool.query(
    `UPDATE jobs SET
      path = $2,
      status = 'success',
      size_bytes = COALESCE($3, size_bytes),
      mtime = COALESCE($4, mtime),
      finished_at = now(),
      updated_at = now()
     WHERE id = $1`,
    [id, path, size, mtime]
  );
}

export async function markFailed(id: number, error: string, willRetry: boolean, outPath: string) {
  if (willRetry) {
    await pool.query(`UPDATE jobs SET status='queued', retries=retries+1, error=$2 WHERE id=$1`, [id, error.slice(0, 4000)]);
  } else {
    await pool.query(`UPDATE jobs SET status='failed', error=$2, finished_at=now() WHERE id=$1`, [id, error.slice(0, 4000)]);

    // Send telegram notification if configured
    if (Config.TELEGRAM_BOT_TOKEN && Config.TELEGRAM_CHAT_ID) {
      const message = `🚨🚨 *Job #${id} has failed.* 🚨🚨\n*Error:* \`\`\`${error}\`\`\`\n*Output Path:* \`${outPath}\``;
      const url = `https://api.telegram.org/bot${Config.TELEGRAM_BOT_TOKEN}/sendMessage`;
      try {
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: Config.TELEGRAM_CHAT_ID,
            text: message,
            parse_mode: 'markdown',
            disable_web_page_preview: true,
          }),
        });
      } catch (e) {
        console.error('Failed to send Telegram notification:', e);
      }
    }
  }
}

export async function retryFailed() {
  await pool.query(`UPDATE jobs SET status='queued', retries=0 WHERE status='failed'`);
}

export async function markSuccessByPath(path: string, size: number | null, mtime: number | null) {
  await pool.query(
    `INSERT INTO jobs(path,status,retries,max_retries,size_bytes,mtime,created_at,updated_at,finished_at)
     VALUES($1,'success',0,0,$2,$3,now(),now(),now())
     ON CONFLICT(path) DO UPDATE SET
       status='success', size_bytes=COALESCE($2,jobs.size_bytes), mtime=COALESCE($3,jobs.mtime), finished_at=now(), updated_at=now()`,
    [path, size, mtime]
  );
}
