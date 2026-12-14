import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
it('req 23 exposes healthz and leaves core routes unavailable in run A', async () => {
  const app = buildApp();
  try {
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200); expect(response.json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'POST', url: '/api/signup' })).statusCode).toBe(404);
  } finally { await app.close(); }
});

it('req 29 missing app secrets exit startup before binding', () => {
  const child = spawnSync(process.execPath, ['--import=tsx', 'src/main.ts'], { env: {}, encoding: 'utf8', timeout: 10_000 });
  expect(child.status).toBe(1); expect(child.stderr).toContain('Missing or malformed TELEGRAM_BOT_TOKEN');
});
