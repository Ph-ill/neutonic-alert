import type { FastifyInstance } from 'fastify';
import type { CoreDependencies } from './core/contracts.js';
/** Run B wires typed modules, auth/rate limits, raw bot bodies and streaming HTML here.
 * Fail closed until implemented; do not buffer snapshot uploads in Fastify's JSON parser.
 */
export function registerCoreRoutes(_app: FastifyInstance, _deps: CoreDependencies): void {
  throw new Error("TODO core");
}
export const coreRoutes = [
  ['POST', '/api/signup'], ['GET', '/c/:token'], ['POST', '/c/:token'], ['POST', '/api/confirm-code'],
  ['GET', '/u/:token'], ['POST', '/u/:token'], ['GET', '/f/:token/:findingId'], ['POST', '/f/:token/:findingId'],
  ['POST', '/sms/webhook'], ['GET', '/api/bot/status'], ['POST', '/api/bot/report'], ['POST', '/api/bot/snapshot'],
  ['GET', '/admin'], ['GET', '/admin/snapshots/:findingId'], ['POST', '/admin/actions']
] as const;
