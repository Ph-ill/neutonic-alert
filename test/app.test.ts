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
