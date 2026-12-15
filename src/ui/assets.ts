import { readFileSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';
import type { FastifyInstance } from 'fastify';

const types: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
export function assets(app: FastifyInstance) {
  const dir = new URL('./assets/', import.meta.url);
  for (const name of readdirSync(dir)) {
    const type = types[extname(name)];
    if (!type) continue;
    const file = readFileSync(new URL(name, dir));
    app.get('/assets/' + name, (_r, res) =>
      res.header('Cache-Control', 'public, max-age=3600').type(type).send(file),
    );
  }
}
