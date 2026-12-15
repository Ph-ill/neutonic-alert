import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { setup, sample, amazon, key } from './support.js';
import { day, hour, one, run, site } from '../../src/core/shared.js';
import { acceptReport, botStatus, bounded, maxSnapshot, authenticateBot } from '../../src/core/bot.js';
import { queueSignup } from '../../src/core/signup.js';
import { maintainDisk } from '../../src/core/disk.js';
import { state } from '../../src/core/findings.js';
import { validEnv } from '../env.js';
import type { BotAuth } from '../../src/core/contracts.js';
const headers = (a: BotAuth) => ({
  authorization: 'Bearer ' + a.bearer,
  'x-nonce': a.nonce,
  'x-timestamp': a.timestamp,
  'x-signature': a.signature,
});
const broken = () => {
  const s = sample();
  s.html = s.html.replace('corePrice_desktop', 'newSelector');
  return s;
};
it('queues SMS signups only with explicit consent', async () => {
  const { d, app, count } = setup();
  d.config.smsEnabled = true;
  const input = { contact: '+18005550123', turnstileToken: 'test' };
  const post = (consent?: unknown) =>
    app.inject({ method: 'POST', url: '/api/signup', payload: { ...input, consent } });
  expect((await queueSignup(d, input, { ip: '127.0.0.1', now: d.now() })).statusCode).toBe(400);
  expect((await post()).statusCode).toBe(400);
  expect((await post(true)).statusCode).toBe(400);
  expect(count('signup_requests')).toBe(0);
  expect((await post('yes')).statusCode).toBe(202);
  expect(count('signup_requests')).toBe(1);
});
it('req 1, 2, 13 signup to unsubscribe and bounce resignup', async () => {
  const { app, signup, d, flush, count, job, subscribe } = setup();
  await signup();
  expect(count('subscribers')).toBe(0);
  await flush();
  const url = d.email.messages[0]!.text.split('\n')[1]!.replace(site, '');
  expect((await app.inject(url)).json().message).toBe('Confirm my alerts');
  expect(count('subscribers', "status='confirmed'")).toBe(0);
  await app.inject({ method: 'POST', url });
  expect(count('tokens')).toBe(0);
  expect((await botStatus(d)).check_needed).toBe(true);
  const u = d.email.messages[0]!.unsubscribeUrl!.replace(site, '');
  await app.inject(u);
  expect(count('subscribers')).toBe(1);
  await app.inject({
    method: 'POST',
    url: u,
    payload: 'List-Unsubscribe=One-Click',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  expect(count('subscribers')).toBe(0);
  await subscribe();
  d.email.suppressions = [
    { email: 'a@example.test', origin: 'bounce', id: '1', created_at: d.now().toISOString() },
  ];
  await job('suppression_sync');
  await signup();
  await flush();
  expect((await botStatus(d)).check_needed).toBe(false);
  d.email.suppressions = [];
  await job('suppression_sync');
  await signup();
  await flush();
  expect(count('subscribers', "status='pending'")).toBe(1);
});
it('req 2, 14, 30 queued and failed cleanup', async () => {
  for (const status of ['queued', 'failed', 'sent', 'never']) {
    const { signup, d, flush, advance, job, count } = setup();
    await signup();
    await flush();
    if (status !== 'sent')
      run(
        d,
        'UPDATE subscribers SET confirmation_sent_at=NULL,confirmation_failed_at=?',
        status === 'failed' ? +d.now() : null,
      );
    if (status === 'queued') run(d, "UPDATE alert_queue SET status='queued'");
    advance((status === 'sent' ? 2 : 7) * day - 1);
    await job('expiry');
    expect(count('subscribers')).toBe(1);
    advance(1);
    await job('expiry');
    expect(count('subscribers')).toBe(0);
    expect(count('alert_queue')).toBe(0);
  }
});
it('req 4 identical replies and Turnstile failure', async () => {
  const { d, signup, subscribe, flush } = setup();
  await subscribe();
  await signup('b@example.test');
  await flush();
  const replies = await Promise.all(['a', 'b', 'c'].map(async (x) => (await signup(x + '@example.test')).body));
  expect(new Set(replies).size).toBe(1);
  d.turnstile.valid = false;
  expect((await signup('invalid', '127.0.0.2')).json().message).toBe('Verification failed, please try again');
});
it('req 24 rate limit rows', async () => {
  const { signup, d, flush, app, count, sign, advance } = setup();
  for (let i = 0; i < 5; i++) {
    await signup();
    await flush();
  }
  expect((await signup()).statusCode).toBe(429);
  expect(d.email.messages).toHaveLength(3);
  for (let i = 0; i < 79; i++) {
    await signup(i + '@example.test', '10.0.' + Math.floor(i / 20) + '.' + i);
    await flush();
  }
  expect((await signup('net@example.test', '10.0.0.234')).statusCode).toBe(429);
  expect(d.email.messages.filter((x) => x.to !== d.config.adminEmail)).toHaveLength(80);
  expect(count('admin_jobs', "kind='Confirmation limit'")).toBe(1);
  advance(day);
  await flush();
  expect(count('alert_queue', "status='queued'")).toBe(0);
  for (const path of ['/u/a', '/f/a/f', '/c/a', '/api/confirm-code']) {
    const n = path.startsWith('/api') ? 5 : 30;
    for (let i = 0; i <= n; i++)
      expect((await app.inject({ method: 'POST', url: path, payload: { contact: 'x' } })).statusCode).toBe(
        i === n ? 429 : 200,
      );
  }
  for (let i = 0; i < 200; i++) await authenticateBot(d, sign('/x'));
  await expect(authenticateBot(d, sign('/x'))).rejects.toMatchObject({ statusCode: 429 });
});
it('req 7, 27, 31 run and snapshot idempotency', async () => {
  const { app, sign, make, count } = setup(),
    x = make();
  const post = (url: string, body: string, type = 'application/json') =>
    app.inject({
      method: 'POST',
      url,
      headers: { ...headers(sign(url, Buffer.from(body))), 'content-type': type },
      payload: body,
    });
  const report = () => post('/api/bot/report', JSON.stringify(x.report));
  expect((await report()).statusCode).toBe(200);
  expect((await report()).statusCode).toBe(409);
  const path = '/api/bot/snapshot?run_id=' + x.report.run_id + '&key=' + key;
  expect((await post(path, 'x'.repeat(maxSnapshot + 1), 'text/html')).statusCode).toBe(413);
  expect(count('snapshots')).toBe(0);
  await expect(bounded(Readable.from([Buffer.alloc(maxSnapshot), 'x']), maxSnapshot)).rejects.toMatchObject({
    statusCode: 413,
  });
  for (const code of [201, 200, 409])
    expect((await post(path, x.s.html + (code === 409 ? 'x' : ''), 'text/html')).statusCode).toBe(code);
  expect(count('snapshots')).toBe(1);
});
it('req 10 snapshot gate', async () => {
  const { make, d, advance, job, count } = setup(),
    x = make();
  await acceptReport(d, x.report);
  expect(count('findings', "verification='pending'")).toBe(1);
  advance(hour);
  await job('snapshot_timeouts');
  expect(count('findings', "verification='unverified'")).toBe(1);
  expect(state(d, key).inStock).toBe(false);
  await expect(x.upload()).rejects.toMatchObject({ statusCode: 409 });
});
it('req 10 digest expiry layout and recheck', async () => {
  const { d, make, count, job, advance } = setup();
  for (let i = 0; i < 3; i++) await make(broken()).submit();
  expect(count('admin_jobs', "kind='Layout change?'")).toBe(1);
  await job('daily_digest');
  await job('daily_digest');
  expect(count('admin_jobs', "kind='Daily review' AND payload_json LIKE '%price%'")).toBe(1);
  advance(7 * day);
  await job('expiry');
  expect(count('findings', "decision='expired' AND held=1")).toBe(3);
  run(d, "UPDATE findings SET selector_version='prior'");
  run(d, "UPDATE retailer_state SET selector_version='prior'");
  await job('expiry');
  expect(count('findings', 'held=1')).toBe(0);
  expect(count('findings', 'rechecked_at IS NOT NULL')).toBe(3);
  expect(state(d, key).inStock).toBe(false);
});
it('req 35 36h stale alert', async () => {
  const { advance, job, make, count, subscribe } = setup();
  advance(2 * day);
  await job('stale');
  expect(count('admin_jobs')).toBe(0);
  await subscribe();
  advance(36 * hour - 1);
  await job('stale');
  expect(count('admin_jobs')).toBe(0);
  advance(1);
  await job('stale');
  await job('stale');
  expect(count('admin_jobs')).toBe(1);
  await make().submit();
  advance(day);
  await job('stale');
  expect(count('admin_jobs', "kind='No verified report'")).toBe(1);
});
it('req 9 three blocked searches', async () => {
  const { make, count, d } = setup();
  for (let i = 0; i < 3; i++) await make(sample(), 'blocked').submit();
  expect(count('admin_jobs', "kind='Search blocked'")).toBe(1);
  expect(state(d, key).inStock).toBe(false);
  expect(count('snapshots')).toBe(3);
});
it('req 10 new subscriber freshness', async () => {
  for (const age of [2 * day, 2 * day + 1]) {
    const { make, advance, job, subscribe, flush, count } = setup();
    await make().submit();
    advance(age);
    await subscribe();
    await job('new_subscriber_alerts');
    await job('new_subscriber_alerts');
    await flush();
    expect(count('alert_deliveries')).toBe(age === 2 * day ? 1 : 0);
  }
});
it('req 15, 10 admin JWT sandbox and override', async () => {
  const { d, app, make, subscribe, flush, count, job } = setup();
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ keys: [{ kid: 'a', ...publicKey.export({ format: 'jwk' }) }] })),
  );
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  function jwt(overrides: object = {}) {
    const data =
      enc({ alg: 'RS256', kid: 'a' }) +
      '.' +
      enc({
        iss: 'https://' + d.config.accessTeamDomain,
        sub: 'sub',
        email: d.config.adminEmail,
        aud: [d.config.accessAudience],
        exp: +d.now() / 1000 + 100,
        ...overrides,
      });
    return data + '.' + rsaSign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
  }
  for (const token of [
    '',
    jwt({ iss: 'other' }),
    jwt({ email: 'other' }),
    jwt({ aud: 'other' }),
    jwt({ exp: 0 }),
    jwt() + 'a',
  ])
    expect((await app.inject({ url: '/admin', headers: { 'cf-access-jwt-assertion': token } })).statusCode).toBe(
      403,
    );
  await subscribe();
  run(d, 'UPDATE subscribers SET new_subscriber_alerted_at=?', +d.now());
  const id = await make(broken()).submit(),
    auth = { 'cf-access-jwt-assertion': jwt() };
  const act = (action: string, confirmation = 'OVERRIDE') =>
    app.inject({
      method: 'POST',
      url: '/admin/actions',
      headers: auth,
      payload: { action, findingId: id, confirmation },
    });
  expect((await act('override')).statusCode).toBe(403);
  const snap = await app.inject({ url: '/admin/snapshots/' + id, headers: auth });
  expect(snap.json().message).toContain('&lt;html');
  expect(snap.body).not.toContain('<html');
  expect((await act('approve')).statusCode).toBe(409);
  expect((await act('override', 'override')).statusCode).toBe(403);
  expect((await act('override')).statusCode).toBe(200);
  await flush();
  expect(d.email.messages.at(-1)?.text).toContain('manually verified');
  expect(count('overrides', "actor='sub' AND subscribers_reached=1")).toBe(1);
  await subscribe('b@example.test');
  await job('new_subscriber_alerts');
  expect(count('alert_queue', "kind='new_subscriber'")).toBe(0);
});
it('req 32 disk pruning and held overflow', async () => {
  const { make, d, count, advance } = setup();
  await make().submit();
  const n = Buffer.byteLength(sample().html);
  expect(maintainDisk(d, 0, n)).toBe(true);
  maintainDisk(d, 0, n);
  expect(count('admin_jobs', "kind LIKE 'Snapshot storage%'")).toBe(1);
  expect(maintainDisk(d, 1, n)).toBe(false);
  advance(day * 31);
  run(d, "UPDATE findings SET decision='undecided'");
  expect(maintainDisk(d, 1, n)).toBe(false);
  run(d, "UPDATE findings SET decision='approved'");
  expect(maintainDisk(d, 1, n)).toBe(true);
  expect(count('snapshots', 'pruned_at IS NOT NULL')).toBe(1);
  await make().submit();
  run(d, 'UPDATE findings SET held=1');
  maintainDisk(d, 0, n - 1);
  expect(count('admin_jobs', "kind='Held snapshots pruned'")).toBe(1);
});
it('req 29 startup check integration', async () => {
  const child = spawnSync(process.execPath, ['--import=tsx', 'src/main.ts'], {
    env: { ...validEnv(), DATA_KEY: 'malformed-private-value' },
    encoding: 'utf8',
    timeout: 10000,
  });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('DATA_KEY');
  expect(child.stderr).not.toContain('malformed-private-value');
});
it('req 31, 17, 15, 24 retention', async () => {
  const { make, subscribe, app, count, job, advance } = setup(),
    token = await subscribe(),
    id = await make().submit();
  await app.inject({ method: 'POST', url: '/f/' + token + '/' + id });
  advance(2 * day);
  await job('retention');
  expect(count('rate_limit')).toBe(0);
  expect(count('flags')).toBe(1);
  advance(88 * day);
  await job('retention');
  expect(count('snapshots', 'pruned_at IS NOT NULL')).toBe(1);
  advance(275 * day);
  await job('retention');
  expect(count('flags')).toBe(0);
});
it('req 28 no outbound URL fetch', async () => {
  const { make, d, signup } = setup();
  await signup('https://example.test');
  const s = sample();
  s.html += '<img src="https://example.test/image">';
  await make(s).submit();
  s.page.final_url = 'https://example.test/';
  await expect(acceptReport(d, make(s).report)).rejects.toMatchObject({ statusCode: 400 });
  expect(fetch).not.toHaveBeenCalled();
});
it('req 26 token hygiene', async () => {
  const { app } = setup();
  for (const method of ['GET', 'POST'] as const)
    for (const url of ['/u/private', '/f/private/f', '/c/private']) {
      const response = await app.inject({ method, url });
      expect(response.headers).toMatchObject({ 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' });
      expect(response.body).not.toContain('private');
    }
});
it('req 15 flag thresholds', async () => {
  const { subscribe, make, d, app, count } = setup(),
    a = await subscribe(),
    b = await subscribe('b@example.test'),
    id = await make().submit();
  const path = (token: string) => '/f/' + token + '/' + id;
  await app.inject(path(a));
  expect(count('flags')).toBe(0);
  for (const token of ['invalid', a, a]) await app.inject({ method: 'POST', url: path(token) });
  expect(count('flags')).toBe(1);
  expect(state(d, key).suppressed).toBe(false);
  await app.inject({ method: 'POST', url: path(b) });
  expect(state(d, key).suppressed).toBe(true);
  await app.inject({ method: 'POST', url: '/u/' + a });
  expect(count('flags')).toBe(1);
  expect(state(d, key).suppressed).toBe(true);
});
it('req 30 job retries', async () => {
  const { d, subscribe, make, flush, advance, count } = setup();
  await subscribe();
  await make().submit();
  d.email.failure = Error('failed');
  d.telegram.result = { ok: false, reason: 'delivery_failed', attempts: 4 };
  for (const minutes of [1, 5, 30, 60]) {
    await flush();
    expect(one(d, "SELECT due_at FROM alert_queue WHERE kind='alert'")).toEqual({
      due_at: +d.now() + minutes * 60000,
    });
    advance(minutes * 60000);
  }
  expect(count('admin_jobs', "kind='telegram' AND status='failed'")).toBe(1);
  advance(day);
  await flush();
  expect(count('alert_queue')).toBe(0);
  expect(count('expired_alert_products')).toBe(1);
  expect(count('alert_deliveries')).toBe(0);
});
it('req 5 daily JST check', async () => {
  const { app, sign, d, subscribe, job, count } = setup(),
    url = '/api/bot/status';
  const response = await app.inject(url);
  expect(response.statusCode).toBe(401);
  expect(response.headers.date).toBe(d.now().toUTCString());
  await subscribe();
  await job('daily_check');
  expect(count('scheduler_state', "job='check_needed'")).toBe(1);
  expect((await app.inject({ url, headers: headers(sign(url, undefined, 'GET')) })).json()).toEqual({
    check_needed: true,
    known_products: [],
  });
  run(d, "UPDATE subscribers SET status='deactivated'");
  expect((await botStatus(d)).check_needed).toBe(false);
});
it('req 11 email content', async () => {
  const { subscribe, d, make, flush } = setup();
  d.config.postalAddress = 'PO Box 1';
  const token = await subscribe();
  await make().submit();
  await flush();
  const msg = d.email.messages.at(-1)!;
  for (const value of ['amazon.co.jp', 'ピーチ', '5000 JPY', '12 cans', 'PO Box 1', "Replying won't unsubscribe", token])
    expect(msg.text).toContain(value);
  expect(d.telegram.messages[0]).toContain('5000 JPY');
  expect(d.telegram.messages[0]).not.toContain(token);
  expect(d.telegram.messages[0]).not.toContain(msg.to);
  await make(sample(amazon, { can_ml: 330 })).submit();
  expect(state(d, key).flagged).toBe(true);
});
it('req 7, 9 report rejection and missing known product', async () => {
  const { d, make, count, app } = setup();
  for (const bad of [
    { http_status: 0 },
    { outcome: 'bogus' },
    { final_url: 'https://amazon.com/' },
    { captured_at: 'bad' },
  ]) {
    const x = make();
    Object.assign(x.s.page, bad);
    await expect(acceptReport(d, x.report)).rejects.toMatchObject({ statusCode: 400 });
  }
  const x = make();
  x.report.retailers[0]!.pages = Array(51).fill(x.s.page);
  await expect(acceptReport(d, x.report)).rejects.toMatchObject({ statusCode: 400 });
  expect(
    (await app.inject({ method: 'POST', url: '/api/bot/report', payload: 'x'.repeat(65537) })).statusCode,
  ).toBe(400);
  expect(count('runs')).toBe(0);
  await make().submit();
  const y = make();
  y.report.retailers[0]!.pages = [];
  await acceptReport(d, y.report);
  expect(count('findings', "failed_rules_json LIKE '%missing known%'")).toBe(1);
});
it('ignores spoofed forwarding headers from a direct peer', async () => {
  const { d, signup } = setup();
  d.config.cloudflaredIp = '10.0.0.1';
  for (let i = 0; i < 6; i++)
    expect((await signup('a@example.test', '192.0.2.' + i)).statusCode).toBe(i === 5 ? 429 : 202);
});
it('keeps verified stock eligible after an unverified gone report', async () => {
  const { subscribe, make, flush, job, count, d } = setup();
  await subscribe();
  await make().submit();
  const gone = make(sample(amazon, { outcome: 'not_in_stock' }));
  await acceptReport(d, gone.report);
  await flush();
  await job('new_subscriber_alerts');
  await flush();
  expect(count('alert_deliveries')).toBe(1);
});
it('returns 507 when pruning cannot make room and keeps the finding for review', async () => {
  const disk = await import('../../src/core/disk.js');
  const { make, d, count } = setup(),
    x = make();
  await acceptReport(d, x.report);
  vi.spyOn(disk, 'maintainDisk').mockReturnValueOnce(false);
  await expect(x.upload()).rejects.toMatchObject({ statusCode: 507 });
  expect(count('findings', "verification='unverified' AND decision='undecided'")).toBe(1);
  expect(count('snapshots')).toBe(0);
});
it('rechecks the latest expired snapshot once after its retailer selector revision changes', async () => {
  const { make, d, count, job, subscribe, flush } = setup();
  await subscribe();
  const rules = await import('../../src/core/rules.js');
  vi.spyOn(rules, 'verifyContent').mockReturnValueOnce({
    verified: false,
    outcome: 'error',
    parsed: null,
    failedRules: ['old selector'],
  });
  await make().submit();
  run(d, "UPDATE findings SET decision='expired',held=1,selector_version='previous'");
  await job('expiry');
  await job('expiry');
  await flush();
  expect(count('findings', "held=0 AND decision='approved'")).toBe(1);
  expect(count('alert_deliveries')).toBe(1);
});
it('recovers queued work on scheduler restart without repeating the daily digest', async () => {
  const { startScheduler } = await import('../../src/core/scheduler.js');
  const { d, signup, advance, count } = setup();
  await signup();
  await startScheduler(d).stop();
  expect(count('tokens')).toBe(1);
  advance(60000);
  await startScheduler(d).stop();
  expect(count('admin_jobs', "kind='Daily review'")).toBe(1);
  expect(count('alert_queue', "kind='confirmation' AND status='sent'")).toBe(1);
});
