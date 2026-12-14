import { Telegram } from './adapters/telegram.js';
import { Turnstile } from './adapters/turnstile.js';
import { ResendEmail } from './adapters/resend.js';
import { startScheduler } from './core/scheduler.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { buildApp } from './app.js';
const config = loadConfig();
mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
mkdirSync(config.snapshotDirectory, { recursive: true, mode: 0o700 });
const db = openDatabase(config.databasePath);
const deps = {
  db,
  config,
  now: () => new Date(),
  email: new ResendEmail(config.resendApiKey, config.resendSuppressionReadToken),
  telegram: new Telegram(config.telegramBotToken, config.telegramChatId),
  turnstile: new Turnstile(config.turnstileSecretKey),
};
const app = buildApp(deps);
const scheduler = startScheduler(deps);
app.addHook('onClose', async () => {
  await scheduler.stop();
  db.close();
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void app.close();
  });
try {
  await app.listen({ host: '0.0.0.0', port: 80 });
} catch (error) {
  await app.close();
  throw error;
}
