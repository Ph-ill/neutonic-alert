import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type {
  BotAuth,
  BotReport,
  CoreDependencies as D,
  ReportPage,
  Retailer,
  SnapshotUpload,
} from './contracts.js';
import { day, equal, fail, hmac, hour, limit, notify, now, one, rows, run } from './shared.js';
import { allowed, hosts, identity } from './parsers/common.js';
import { productKey } from './rules.js';
import { assess, current, finish, lookup, selectorVersion, unverified, type Finding } from './findings.js';
import { maintainDisk } from './disk.js';
export const sha = (body: Buffer | string) => createHash('sha256').update(body).digest('hex');
export async function authenticateBot(d: D, a: BotAuth) {
  const t = now(d),
    stamp = Number(a.timestamp) * 1000;
  const mac = createHmac('sha256', d.config.botHmacSecret)
    .update([a.method, a.path, a.timestamp, a.nonce, sha(a.rawBody)].join('\n'))
    .digest('hex');
  if (
    !equal(d.config.botBearerToken, a.bearer) ||
    !/^\d+$/.test(a.timestamp) ||
    Math.abs(t - stamp) > 300000 ||
    !a.nonce ||
    !equal(mac, a.signature)
  )
    fail(401);
  if (!run(d, 'INSERT OR IGNORE INTO bot_nonces VALUES (?,?)', hmac(d, a.nonce), stamp + 300001)) fail(401);
  if (!limit(d, 'bot', 'bot', 'api', 200)) fail(429);
}
export async function botStatus(d: D) {
  return {
    check_needed: !!one(d, "SELECT 1 FROM subscribers WHERE status='confirmed'"),
    known_products: rows<{ key: string; url: string }>(d, 'SELECT key,url FROM known_products ORDER BY key'),
  };
}
function recent(s: string, end: number) {
  const t = Date.parse(s);
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s) &&
    t <= end &&
    t >= end - 2 * hour
  );
}
function validate(report: BotReport, t: number) {
  const seen = new Set<string>();
  if (
    !report ||
    typeof report.run_id !== 'string' ||
    !/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(report.run_id) ||
    !recent(report.checked_at, t) ||
    !Array.isArray(report.retailers) ||
    !report.retailers.length
  )
    fail(400);
  let count = 0;
  for (const entry of report.retailers) {
    if (!entry) fail(400);
    const { retailer: r, pages, search_results, search_status } = entry;
    if (
      typeof r !== 'string' ||
      !Object.hasOwn(hosts, r) ||
      seen.has(r) ||
      !Array.isArray(pages) ||
      !Array.isArray(search_results) ||
      !search_results.every((x) => typeof x === 'string' && allowed(r, x)) ||
      !['ok', 'blocked', 'error'].includes(search_status)
    )
      fail(400);
    seen.add(r);
    for (const q of pages) {
      if (
        !q ||
        ++count > 50 ||
        ![
          q.product_id,
          q.requested_url,
          q.final_url,
          q.title,
          q.seller,
          q.brand_text,
          q.condition_text,
          q.availability_text,
          q.evidence_title,
          q.evidence_price,
          q.evidence_availability,
          q.evidence_flavors,
          q.evidence_pack,
        ].every((x) => typeof x === 'string') ||
        !['in_stock', 'not_in_stock', 'delisted', 'blocked', 'not_found', 'error'].includes(q.outcome) ||
        !Number.isInteger(q.http_status) ||
        q.http_status < 100 ||
        q.http_status > 599 ||
        !Array.isArray(q.flavors) ||
        !q.flavors.every((x) => typeof x === 'string') ||
        ![q.can_ml, q.price_jpy, q.pack_count].every((x) => x === null || (Number.isSafeInteger(x) && x > 0)) ||
        !(
          q.snapshot_sha256 === null ||
          (typeof q.snapshot_sha256 === 'string' && /^[a-f0-9]{64}$/.test(q.snapshot_sha256))
        ) ||
        !recent(q.captured_at, Date.parse(report.checked_at)) ||
        !allowed(r, q.final_url)
      )
        fail(400);
      const id = identity(r, q.requested_url),
        key = productKey(r, q.product_id);
      if (!id || q.product_id !== (r === 'shopping.yahoo.co.jp' ? id.split('/')[1] : id) || seen.has(key))
        fail(400);
      seen.add(key);
    }
  }
}
export function addProduct(d: D, r: Retailer, id: string, url: string, actor: string) {
  const key = productKey(r, id),
    t = now(d);
  run(
    d,
    'INSERT OR IGNORE INTO products(key,retailer,product_id,canonical_url,created_at) VALUES (?,?,?,?,?)',
    key,
    r,
    id,
    url,
    t,
  );
  run(d, 'INSERT OR IGNORE INTO product_state(product_key) VALUES (?)', key);
  run(d, 'INSERT OR IGNORE INTO known_products VALUES (?,?,?,?)', key, url, actor, t);
  return key;
}
function record(
  d: D,
  runId: string,
  key: string,
  q: Pick<
    ReportPage,
    'requested_url' | 'final_url' | 'http_status' | 'captured_at' | 'outcome' | 'snapshot_sha256'
  >,
  reason?: string,
) {
  const id = randomUUID(),
    t = now(d);
  const old = one<Finding>(d, lookup + " WHERE f.product_key=? AND f.verification='pending'", key);
  if (old) unverified(d, old, 'superseded');
  run(
    d,
    `INSERT INTO findings(id,run_id,product_key,outcome,requested_url,final_url,http_status,captured_at,page_json,expected_sha256,snapshot_deadline,expires_at)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    runId,
    key,
    reason ? 'error' : q.outcome,
    q.requested_url,
    q.final_url,
    q.http_status,
    Date.parse(q.captured_at),
    JSON.stringify(q),
    q.snapshot_sha256,
    t + hour,
    t + 7 * day,
  );
  const f = one<Finding>(d, lookup + ' WHERE f.id=?', id)!;
  if (reason || ['error', 'blocked', 'not_found'].includes(q.outcome)) unverified(d, f, reason ?? q.outcome, true);
}
export async function acceptReport(d: D, report: BotReport) {
  const t = now(d),
    body = JSON.stringify(report);
  if (!body || Buffer.byteLength(body) > 65536) fail(400);
  if (typeof report?.run_id === 'string' && one(d, 'SELECT 1 FROM runs WHERE id=?', report.run_id)) fail(409);
  validate(report, t);
  const { run_id: id, retailers } = report,
    checked = Date.parse(report.checked_at);
  d.db.transaction(() => {
    if (one(d, 'SELECT 1 FROM runs WHERE checked_at>?', checked)) fail(409);
    run(d, 'INSERT INTO runs(id,checked_at,received_at) VALUES (?,?,?)', id, checked, t);
    run(d, 'INSERT INTO reports(run_id,body_json,body_sha256) VALUES (?,?,?)', id, body, sha(body));
    for (const entry of retailers) {
      const { retailer: r, search_status: status } = entry;
      run(d, 'INSERT INTO retailer_runs VALUES (?,?,?,?)', id, r, status, JSON.stringify(entry.search_results));
      run(
        d,
        'INSERT OR IGNORE INTO retailer_state(retailer,selector_version) VALUES (?,?)',
        r,
        selectorVersion[r],
      );
      run(
        d,
        'UPDATE retailer_state SET blocked_search_streak=CASE WHEN ? THEN blocked_search_streak+1 ELSE 0 END WHERE retailer=?',
        +(status === 'blocked'),
        r,
      );
      if (one(d, 'SELECT 1 FROM retailer_state WHERE retailer=? AND blocked_search_streak=3', r))
        notify(d, 'Search blocked', r);
      for (const q of entry.pages) {
        const key = addProduct(d, r, q.product_id, q.requested_url, 'bot');
        const canonical = one<{ url: string }>(d, 'SELECT url FROM known_products WHERE key=?', key)!.url;
        record(d, id, key, q, identity(r, canonical) !== identity(r, q.final_url) ? 'redirect' : undefined);
      }
    }
    for (const k of rows<{ key: string; url: string; retailer: Retailer }>(
      d,
      'SELECT k.*,p.retailer FROM known_products k JOIN products p USING(key) WHERE NOT EXISTS(SELECT 1 FROM findings WHERE run_id=? AND product_key=k.key)',
      id,
    )) {
      if (!retailers.find((x) => x.retailer === k.retailer)?.search_results.includes(k.url))
        record(
          d,
          id,
          k.key,
          {
            requested_url: k.url,
            final_url: k.url,
            http_status: 200,
            captured_at: report.checked_at,
            outcome: 'error',
            snapshot_sha256: null,
          },
          'missing known product',
        );
    }
  })();
  return { run_id: id };
}
export async function bounded(stream: SnapshotUpload['stream'], size: number, status = 413) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size -= b.length;
    if (size < 0) fail(status);
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
export const maxSnapshot = 2097152;
export async function uploadSnapshot(d: D, u: SnapshotUpload): Promise<{ statusCode: 200 | 201; sha256: string }> {
  if ((u.contentLength ?? 0) > maxSnapshot) fail(413);
  return storeSnapshot(d, u, await bounded(u.stream, maxSnapshot));
}
export function storeSnapshot(
  d: D,
  u: Omit<SnapshotUpload, 'stream'>,
  bytes: Buffer,
): { statusCode: 200 | 201; sha256: string } {
  if (bytes.length > maxSnapshot) fail(413);
  const sha256 = sha(bytes);
  const f = one<Finding>(d, lookup + ' WHERE f.run_id=? AND f.product_key=?', u.runId, u.key);
  if (!f) fail(404);
  const existing = one<{ sha256: string }>(d, 'SELECT sha256 FROM snapshots WHERE finding_id=?', f.id);
  if (existing) {
    if (existing.sha256 !== sha256) fail(409);
    return { statusCode: 200, sha256 };
  }
  if (
    f.verification !== 'pending' ||
    f.decision !== 'undecided' ||
    !current(d, f) ||
    f.snapshot_deadline <= now(d) ||
    one(d, 'SELECT 1 FROM runs WHERE rowid>(SELECT rowid FROM runs WHERE id=?)', u.runId)
  )
    fail(409);
  function reject(reason: string, code: number): never {
    d.db.transaction(() => unverified(d, f!, reason))();
    fail(code);
  }
  if (!/^text\/html(?:\s*;\s*charset=["']?utf-8["']?)?$/i.test(u.contentType)) reject('content type', 415);
  let html: string;
  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return reject('encoding', 400);
  }
  if (html.includes('\0') || /<meta\b[^>]*charset\s*=\s*["']?(?!utf-8\b)[a-z0-9_-]+/i.test(html))
    reject('encoding', 400);
  if (sha256 !== f.expected_sha256) reject('hash', 400);
  if (!maintainDisk(d, bytes.length)) reject('disk', 507);
  const filename = encodeURIComponent(u.key);
  const path = join(
    d.config.snapshotDirectory,
    u.runId,
    (filename.length > 240 ? sha(u.key) : filename) + '.html',
  );
  mkdirSync(join(d.config.snapshotDirectory, u.runId), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(path, bytes, { mode: 0o600 });
  } catch (e) {
    rmSync(path, { force: true });
    if ((e as NodeJS.ErrnoException).code === 'ENOSPC') reject('disk', 507);
    throw e;
  }
  try {
    d.db.transaction(() => {
      run(
        d,
        "INSERT INTO snapshots VALUES (?,?,?,?,?,?,'UTF-8',?,?,?,NULL)",
        f.id,
        u.runId,
        u.key,
        path,
        sha256,
        bytes.length,
        f.captured_at,
        now(d),
        html.match(/^\s*<!-- neutonic-capture final_url=(\S+) captured_at=/)?.[1] ?? '',
      );
      finish(d, f, assess(d, f, html));
    })();
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  }
  return { statusCode: 201, sha256 };
}
