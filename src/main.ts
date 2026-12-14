import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { buildApp } from './app.js';
const config = loadConfig();
mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
mkdirSync(config.snapshotDirectory, { recursive: true, mode: 0o700 });
const db = openDatabase(config.databasePath);
const app = buildApp();
app.addHook('onClose', async () => { db.close(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
try { await app.listen({ host: '0.0.0.0', port: 80 }); }
catch (error) { await app.close(); throw error; }
