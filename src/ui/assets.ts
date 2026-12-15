import { readFileSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';
import type { FastifyInstance } from 'fastify';

const types: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
export function assets(app: FastifyInstance) {
  const dir = new URL('./assets/', import.meta.url);
  for (const name of readdirSync(dir)) {
    const type = types[extname(name)];
    if (!type) continue;
    const file = readFileSync(new URL(name, dir));
    const paths = ['/assets/' + name];
    if (name === 'favicon.ico') paths.push('/favicon.ico');
    for (const path of paths) {
      app.get(path, (_r, res) =>
        res.header('Cache-Control', 'public, max-age=3600').type(type).send(file),
      );
    }
  }
}
