import { buildServer } from './api.js';
import { initDb } from './db.js';
import { Config } from './config.js';
import { importCsvIfConfigured } from './import_csv.js';

async function start() {
  await initDb();
  await importCsvIfConfigured(); // run once before watcher/scan
  const app = await buildServer();
  await app.listen({ host: '0.0.0.0', port: Config.PORT });
}

start().catch((e) => {
  console.error(e);
  process.exit(1);
});
