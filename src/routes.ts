import * as ui from './ui/pages.js';
import * as admin from './ui/admin.js';
import { assets } from './ui/assets.js';
import type { Readable } from 'node:stream';
import { isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { CoreDependencies as D, ActionResult } from './core/contracts.js';
import { queueSignup } from './core/signup.js';
import { confirmationPage, confirmCode, confirmEmail } from './core/confirm.js';
import { unsubscribe, unsubscribePage, smsWebhook } from './core/unsubscribe.js';
import {
  adminAction,
  adminDashboard,
  adminSnapshot,
  authenticateAdmin,
  flagFinding,
  flagProduct,
} from './core/admin.js';
import { acceptReport, authenticateBot, botStatus, bounded, maxSnapshot, storeSnapshot } from './core/bot.js';
import { fail, limit, open, result, seal } from './core/shared.js';
const header = (r: FastifyRequest, k: string) => String(r.headers[k] ?? '');
const fields = (obj: unknown) => (obj ?? {}) as Record<string, string>;
const str = (x: unknown) => (typeof x === 'string' ? x : '');
export function registerCoreRoutes(app: FastifyInstance, d: D) {
  const context = (r: FastifyRequest) => {
    const ip = header(r, 'cf-connecting-ip');
    return { ip: r.ip === d.config.cloudflaredIp && isIP(ip) ? ip : r.ip, now: d.now() };
  };
  const actor = (r: FastifyRequest) => authenticateAdmin(d, header(r, 'cf-access-jwt-assertion'));
  const wantsHtml = (r: FastifyRequest) =>
    r.headers.accept
      ?.split(',')
      .some((type) => type.trim().split(';')[0] === 'text/html' && !/;\s*q=0(?:\.0*)?(?:;|$)/.test(type));
  const html = (res: FastifyReply, body: string) => res.type('text/html; charset=utf-8').send(body);
  async function send(reply: FastifyReply, p: Promise<ActionResult>, render: () => string) {
    const result = await p;
    reply.code(result.statusCode);
    return wantsHtml(reply.request) ? html(reply, render()) : result;
  }
  app.setErrorHandler((err: Error & { statusCode?: number }, request, reply) => {
    const code = err.statusCode ?? 500;
    if (code === 401) reply.header('Date', d.now().toUTCString());
    if (wantsHtml(request) && !/^(\/api\/bot\/|\/sms\/|\/admin\/actions)/.test(request.url))
      return html(reply.code(code), ui.problem(code));
    reply.code(code).send({ error: 'Request rejected' });
  });
  app.addHook('onRequest', async (r, reply) => {
    if (r.url !== '/healthz')
      reply.headers({
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "frame-ancestors 'none'",
        'X-Frame-Options': 'DENY',
      });
  });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(String(body)))),
  );
  assets(app);
  // Bind each encrypted cookie to its use. Never put contact details in a redirect URL.
  type SignupState = { contact: string; message?: string; limited?: boolean };
  type SignupCookie = 'signup' | 'sms';
  function setSignupCookie(res: FastifyReply, name: SignupCookie, seconds: number, data?: SignupState) {
    const value = data
      ? seal(d, JSON.stringify({ name, expires: +d.now() + seconds * 1000, ...data })).toString('base64url')
      : '';
    res.header('Set-Cookie', `__Host-${name}=${value}; Max-Age=${seconds}; Path=/; HttpOnly; Secure; SameSite=Lax`);
  }
  function signupCookie(r: FastifyRequest, name: SignupCookie): SignupState | undefined {
    const prefix = '__Host-' + name + '=';
    const cookie = r.headers.cookie?.split(/;\s*/).find((item) => item.startsWith(prefix));
    if (!cookie) return;
    try {
      const data = JSON.parse(open(d, Buffer.from(cookie.slice(prefix.length), 'base64url')));
      if (data.name === name && data.expires > +d.now()) return data;
    } catch {
      // Ignore malformed cookies and cookies from a previous key.
    }
  }
  app.get('/', (r, res) => {
    const flash = signupCookie(r, 'signup');
    if (!flash) return html(res, ui.landing(d.config));
    setSignupCookie(res, 'signup', 0);
    if (flash.limited) res.code(429);
    return html(res, ui.landing(d.config, flash.message, flash.contact));
  });
  app.get('/api/signup', (_r, res) => res.redirect('/', 303));
  app.get('/inbox', (_r, res) => html(res, ui.inbox()));
  app.get('/enter-code', (r, res) => {
    const phone = signupCookie(r, 'sms')?.contact;
    return phone && d.config.smsEnabled ? html(res, ui.inbox(phone)) : res.redirect('/', 303);
  });
  app.get('/privacy', (_r, res) => html(res, ui.privacy()));
  app.get('/terms', (_r, res) => html(res, ui.terms()));
  app.get('/unsubscribe', (_r, res) => html(res, ui.instructions()));

  app.post('/api/signup', async (r, res) => {
    const data = fields(r.body);
    const contact = str(data.contact);
    const outcome = await queueSignup(
      d,
      {
        contact,
        turnstileToken: str(data.turnstileToken),
        smsConsent: data.consent === 'yes',
      },
      context(r),
    ).catch((err) => {
      if (!wantsHtml(r) || err.statusCode !== 429) throw err;
      return result(429, 'Too many tries. Please wait a bit and try again.');
    });
    if (!wantsHtml(r)) return res.code(outcome.statusCode).send(outcome);
    if (outcome.statusCode !== 202) {
      setSignupCookie(res, 'signup', 60, {
        contact: contact.slice(0, 254),
        message: outcome.message,
        limited: outcome.statusCode === 429,
      });
      return res.redirect('/', 303);
    }
    // Only the submitted channel controls the view. No subscription lookup.
    if (contact.includes('@')) return res.redirect('/inbox', 303);
    setSignupCookie(res, 'sms', 900, { contact: contact.replace(/[\s()-]/g, '') });
    return res.redirect('/enter-code', 303);
  });
  app.post('/api/confirm-code', (r, res) =>
    send(res, confirmCode(d, str(fields(r.body).contact), str(fields(r.body).code), context(r)), () =>
      ui.confirmed(true),
    ),
  );
  app.get('/c/:token', (r, res) => send(res, confirmationPage(d, fields(r.params).token!), ui.confirm));
  app.post('/c/:token', (r, res) =>
    send(res, confirmEmail(d, fields(r.params).token!, context(r)), ui.confirmed),
  );
  app.get('/u/:token', (r, res) => {
    if (!limit(d, 'ip', context(r).ip, 'unsubscribe', 30)) fail(429);
    return send(res, unsubscribePage(d, fields(r.params).token!), ui.unsubscribe);
  });
  app.post('/u/:token', (r, res) =>
    send(
      res,
      unsubscribe(d, fields(r.params).token!, fields(r.body)['List-Unsubscribe'] === 'One-Click', context(r)),
      ui.unsubscribed,
    ),
  );
  app.get('/f/:token/:findingId', (r, res) => {
    if (!limit(d, 'ip', context(r).ip, 'flag', 30)) fail(429);
    if (!wantsHtml(r)) return result(200, 'Report wrong alert');
    const { token, findingId } = fields(r.params);
    return html(res, ui.flag(flagProduct(d, token!, findingId!)));
  });
  app.post('/f/:token/:findingId', (r, res) =>
    send(res, flagFinding(d, fields(r.params).token!, fields(r.params).findingId!, context(r)), ui.thanks),
  );
  app.post('/sms/webhook', (r) => smsWebhook(d, header(r, 'x-twilio-signature'), r.body));
  app.get('/admin', async (r, res) => {
    const dashboard = await adminDashboard(d, await actor(r), wantsHtml(r));
    return wantsHtml(r) ? html(res, admin.dashboard(dashboard)) : dashboard;
  });
  app.get('/admin/snapshots/:findingId', async (r, res) => {
    const snapshot = await adminSnapshot(d, await actor(r), fields(r.params).findingId!);
    return wantsHtml(r) ? html(res, admin.snapshot(snapshot, fields(r.params).findingId!)) : snapshot;
  });
  app.post('/admin/actions', async (r) => {
    const user = await actor(r);
    if (header(r, 'content-type').split(';')[0] !== 'application/json') fail(415);
    if (!r.body || typeof r.body !== 'object' || Object.values(r.body).some((v) => typeof v !== 'string'))
      fail(400);
    return adminAction(d, user, r.body as Parameters<typeof adminAction>[2]);
  });
  app.register(async (bot) => {
    bot.removeAllContentTypeParsers();
    bot.addContentTypeParser('*', (_r, stream, done) => done(null, stream));
    async function auth(r: FastifyRequest, rawBody: Buffer) {
      const authorization = header(r, 'authorization');
      await authenticateBot(d, {
        method: r.method,
        path: r.url,
        timestamp: header(r, 'x-timestamp'),
        nonce: header(r, 'x-nonce'),
        signature: header(r, 'x-signature'),
        bearer: authorization.startsWith('Bearer ') ? authorization.slice(7) : '',
        rawBody,
      });
    }
    bot.get('/api/bot/status', async (r) => {
      await auth(r, Buffer.alloc(0));
      return botStatus(d);
    });
    bot.post('/api/bot/report', async (r) => {
      if (!r.body) fail(400);
      const raw = await bounded(r.body as Readable, 65536, 400);
      await auth(r, raw);
      let report;
      try {
        report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        fail(400);
      }
      return acceptReport(d, report);
    });
    bot.post('/api/bot/snapshot', async (r, res) => {
      const length = Number(r.headers['content-length']);
      if (length > maxSnapshot) fail(413);
      if (!r.body) fail(400);
      const raw = await bounded(r.body as Readable, maxSnapshot);
      await auth(r, raw);
      const upload = storeSnapshot(
        d,
        {
          contentLength: length,
          contentType: header(r, 'content-type'),
          runId: str(fields(r.query).run_id),
          key: str(fields(r.query).key),
        },
        raw,
      );
      return res.code(upload.statusCode).send(upload);
    });
  });
}
export const coreRoutes = [
  ['POST', '/api/signup'],
  ['GET', '/c/:token'],
  ['POST', '/c/:token'],
  ['POST', '/api/confirm-code'],
  ['GET', '/u/:token'],
  ['POST', '/u/:token'],
  ['GET', '/f/:token/:findingId'],
  ['POST', '/f/:token/:findingId'],
  ['POST', '/sms/webhook'],
  ['GET', '/api/bot/status'],
  ['POST', '/api/bot/report'],
  ['POST', '/api/bot/snapshot'],
  ['GET', '/admin'],
  ['GET', '/admin/snapshots/:findingId'],
  ['POST', '/admin/actions'],
] as const;
