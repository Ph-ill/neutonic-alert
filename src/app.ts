import { registerCoreRoutes } from './routes.js';
import type { CoreDependencies } from './core/contracts.js';
import Fastify from 'fastify';
export function buildApp(deps?: CoreDependencies) {
  // Request URL logging stays disabled: personal tokens occur in paths, bot query strings contain keys.
  const app = Fastify({ logger: false });
  app.get('/healthz', async () => ({ ok: true }));
  if (deps) registerCoreRoutes(app, deps);
  return app;
}
