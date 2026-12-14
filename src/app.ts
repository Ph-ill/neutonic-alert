import Fastify from 'fastify';
export function buildApp() {
  // Request URL logging stays disabled: personal tokens occur in paths, bot query strings contain keys.
  const app = Fastify({ logger: false });
  app.get('/healthz', async () => ({ ok: true }));
  // Core routes/scheduler intentionally unwired until run B. All other URLs are 404.
  return app;
}
