import { createReadStream, existsSync, statSync } from 'fs';
import readline from 'readline';
import { markSuccessByPath } from './db.js';

function parseLine(line: string) {
  // Format: Timestamp,Status,"/path/to/file",Duration
  // We only need Status and File
  const m = line.match(/^([^,]*),([^,]*),"([^"]+)"(?:,.*)?$/);
  if (!m) return null;
  const status = m[2]?.trim();
  const file = m[3]?.trim();
  return { status, file } as { status: string; file: string } | null;
}

export async function importCsvIfConfigured() {
  const enabled = (process.env.IMPORT_CSV_ON_BOOT || 'false').toLowerCase() === 'true';
  const path = process.env.IMPORT_CSV_PATH || '/app/logs/encode_log.csv';
  if (!enabled) return;
  if (!existsSync(path)) {
    console.log(`[import-csv] Skipped: file not found at ${path}`);
    return;
  }

  console.log(`[import-csv] Starting import from ${path} ...`);
  const rl = readline.createInterface({ input: createReadStream(path), crlfDelay: Infinity });

  const latest = new Map<string, string>(); // file -> status
  let lineNo = 0;
  for await (const line of rl) {
    lineNo++;
    if (lineNo === 1 && line.startsWith('Timestamp,Status,File')) continue; // header
    const rec = parseLine(line);
    if (!rec) continue;
    latest.set(rec.file, rec.status);
  }

  let imported = 0, skipped = 0;
  for (const [file, status] of latest) {
    if (status !== 'SUCCESS') { skipped++; continue; }
    let size: number | null = null, mtime: number | null = null;
    try { const st = statSync(file); size = st.size; mtime = st.mtimeMs / 1000; } catch {}
    await markSuccessByPath(file, size, mtime);
    imported++;
  }

  console.log(`[import-csv] Done. imported=${imported}, skipped_non_success=${skipped}`);
}
