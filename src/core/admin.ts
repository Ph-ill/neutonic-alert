import { createPublicKey, randomUUID, verify, type JsonWebKey } from 'node:crypto';
import type { AdminIdentity, CoreDependencies as D, RequestContext, Retailer } from './contracts.js';
import { day, fail, hour, limit, hmac, now, one, result, rows, run } from './shared.js';
import { assess, current, finish, lookup, snapshot, state, type Finding } from './findings.js';
import { queueAlerts } from './delivery.js';
import { addProduct } from './bot.js';
import { hosts, identity } from './parsers/common.js';
import { productKey } from './rules.js';

const cache = new WeakMap<D, { keys: (JsonWebKey & { kid: string })[]; expires: number }>();
export async function authenticateAdmin(d: D, assertion: string | undefined): Promise<AdminIdentity> {
  try {
    const parts = assertion?.split('.');
    if (parts?.length !== 3) fail(403);
    const [head = '', body = '', signature = ''] = parts;
    const header = JSON.parse(Buffer.from(head, 'base64url').toString());
    const issuer = 'https://' + d.config.accessTeamDomain;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') fail(403);
    let entry = cache.get(d);
    if (!entry || entry.expires <= now(d)) {
      const response = await fetch(issuer + '/cdn-cgi/access/certs', {
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      if (!response.ok) fail(403);
      entry = {
        keys: ((await response.json()) as { keys: (JsonWebKey & { kid: string })[] }).keys,
        expires: now(d) + hour,
      };
      cache.set(d, entry);
    }
    const key = entry.keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
    if (
      !key ||
      !verify(
        'RSA-SHA256',
        Buffer.from(head + '.' + body),
        createPublicKey({ key, format: 'jwk' }),
        Buffer.from(signature, 'base64url'),
      )
    )
      fail(403);
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()),
      t = now(d) / 1000;
    if (
      claims.iss !== issuer ||
      ![claims.aud].flat().includes(d.config.accessAudience) ||
      typeof claims.exp !== 'number' ||
      claims.exp <= t ||
      claims.nbf > t ||
      claims.iat > t ||
      typeof claims.sub !== 'string' ||
      !claims.sub ||
      claims.email?.toLowerCase() !== d.config.adminEmail
    )
      fail(403);
    return { subject: claims.sub, email: claims.email };
  } catch {
    fail(403);
  }
}
export function review(d: D, failedSince?: number, includeEvidence = false) {
  return {
    findings: rows(
      d,
      `SELECT ${includeEvidence ? 'f.page_json,f.decision,f.verification,' : ''} f.id, f.product_key,f.failed_rules_json,s.stale,s.flagged,s.suppressed,s.suppression_reason FROM findings f JOIN product_state s USING(product_key)
 WHERE f.decision='undecided' AND f.verification='unverified' OR (s.flagged OR s.stale OR s.suppressed) AND f.rowid=(SELECT max(newest.rowid) FROM findings newest WHERE newest.product_key=f.product_key) OR f.outcome='error' AND f.captured_at>=?`,
      now(d) - day,
    ),
    searches: rows(
      d,
      "SELECT retailer,search_status FROM retailer_runs JOIN runs ON run_id=id WHERE search_status!='ok' AND received_at>=?",
      now(d) - day,
    ),
    overrides: rows(d, 'SELECT * FROM overrides WHERE created_at>=?', now(d) - day),
    failures:
      failedSince === undefined
        ? rows<{ id: string; kind: string }>(
            d,
            `SELECT id,kind FROM admin_jobs WHERE status IN ('failed','sent-unknown')
             UNION ALL SELECT id,kind FROM alert_queue WHERE status='failed'`,
          )
        : rows<{ id: string; kind: string }>(
            d,
            `SELECT id,kind FROM admin_jobs WHERE status IN ('failed','sent-unknown') AND failed_at>=?
             UNION ALL SELECT id,kind FROM alert_queue WHERE status='failed' AND failed_at>=?`,
            failedSince,
            failedSince,
          ),
  };
}
export async function adminDashboard(d: D, _actor: AdminIdentity, includeEvidence = false) {
  const pending = review(d, undefined, includeEvidence);
  return {
    review: pending,
    failures: pending.failures,
    findings: rows(
      d,
      'SELECT f.*,s.stale,s.flagged,s.suppressed,s.suppression_reason FROM findings f JOIN product_state s USING(product_key) ORDER BY f.rowid DESC LIMIT 500',
    ),
    overrides: rows<{
      finding_id: string; actor: string; created_at: number; failed_rules_json: string; subscribers_reached: number;
    }>(d, 'SELECT * FROM overrides'),
    searches: rows(d, 'SELECT * FROM retailer_runs ORDER BY rowid DESC LIMIT 100'),
    known: rows<{ key: string; url: string }>(d, 'SELECT * FROM known_products'),
  };
}
export async function adminSnapshot(d: D, actor: AdminIdentity, id: string) {
  const html = snapshot(d, id);
  if (!html) fail(404);
  run(d, 'INSERT OR REPLACE INTO snapshot_views VALUES (?,?,?)', actor.subject, id, now(d));
  return {
    ...result(200, html.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')),
    warning: one<{ failed_rules_json: string }>(d, 'SELECT failed_rules_json FROM findings WHERE id=?', id),
  };
}
interface Action {
  action:
    'approve' | 'reject' | 'override' | 'clear_stale' | 'clear_suppression' | 'suppress' | 'add_known_product';
  findingId?: string;
  key?: string;
  url?: string;
  confirmation?: string;
}
export async function adminAction(d: D, actor: AdminIdentity, input: Action) {
  const { action, findingId: id, key, url } = input,
    t = now(d);
  return d.db.transaction(() => {
    if (action === 'add_known_product' && key && url) {
      const r = key.split(':')[0] as Retailer;
      const path = Object.hasOwn(hosts, r) && identity(r, url);
      if (!path) fail(400);
      const code = path;
      if (key !== productKey(r, code)) fail(400);
      addProduct(d, r, code, url, actor.subject);
    } else if (key && ['clear_stale', 'clear_suppression', 'suppress'].includes(action)) {
      if (action === 'suppress') {
        if (
          one(d, "SELECT 1 FROM subscribers WHERE status='confirmed' LIMIT 1 OFFSET 1") ||
          !one(d, 'SELECT 1 FROM flags JOIN findings ON finding_id=id WHERE product_key=?', key)
        )
          fail(409);
        run(d, 'UPDATE product_state SET suppressed=1 WHERE product_key=?', key);
      } else if (action === 'clear_stale')
        run(
          d,
          'UPDATE product_state SET stale=0,stale_streak=0,unverified_gone_streak=0 WHERE product_key=?',
          key,
        );
      else
        run(d, 'UPDATE product_state SET suppressed=0,flagged=0,suppression_reason=NULL WHERE product_key=?', key);
    } else if (id) {
      const f = one<Finding>(d, lookup + ' WHERE f.id=?', id);
      if (!f || f.decision !== 'undecided' || f.verification !== 'unverified' || f.expires_at <= t) fail(409);
      if (action === 'reject') run(d, "UPDATE findings SET decision='rejected',decided_at=? WHERE id=?", t, id);
      else {
        const html = snapshot(d, id);
        if (!html || !current(d, f) || f.search_status !== 'ok') fail(409);
        const v = assess(d, f, html);
        if (action === 'approve') {
          if (!v.verified) fail(409);
          finish(d, f, v);
        } else if (action === 'override') {
          if (
            input.confirmation !== 'OVERRIDE' ||
            !one(d, 'SELECT 1 FROM snapshot_views WHERE actor=? AND finding_id=?', actor.subject, id)
          )
            fail(403);
          const q = JSON.parse(f.page_json);
          if (
            f.outcome !== 'in_stock' ||
            !q.price_jpy ||
            v.verified ||
            v.failedRules.some((x) => ['capture', 'delivery', 'redirect', 'blank', 'product id'].includes(x))
          )
            fail(409);
          run(
            d,
            "UPDATE findings SET decision='overridden',decided_at=?,evidence_json=? WHERE id=?",
            t,
            JSON.stringify({
              price: q.price_jpy,
              pack: v.parsed?.packCount ?? null,
              packUnit: v.parsed?.packUnit ?? null,
              flavors: v.parsed?.flavors ?? [],
            }),
            id,
          );
          run(
            d,
            'INSERT INTO overrides VALUES (?,?,?,?,?,0)',
            randomUUID(),
            id,
            actor.subject,
            t,
            f.failed_rules_json,
          );
          run(d, 'UPDATE product_state SET latest_verified_in_stock_at=NULL,latest_finding_id=? WHERE product_key=?', id, f.product_key);
          queueAlerts(d, id, { state: state(d, f.product_key), flagged: false, alert: 'restock' });
        } else fail(400);
      }
    } else fail(400);
    run(
      d,
      'INSERT INTO audit(actor,action,finding_id,created_at,details_json) VALUES (?,?,?,?,?)',
      actor.subject,
      action,
      id ?? null,
      t,
      JSON.stringify({ key }),
    );
    return result(200, 'Saved');
  })();
}
function confirmedSubscriber(d: D, token: string) {
  return one<{ id: string }>(
    d,
    "SELECT id FROM subscribers WHERE unsubscribe_hmac=? AND status='confirmed'",
    hmac(d, token),
  );
}
export function flagProduct(d: D, token: string, id: string) {
  if (!confirmedSubscriber(d, token)) return;
  return one<{ retailer: string; page_json: string }>(
    d,
    'SELECT retailer,page_json FROM findings JOIN products ON products.key=findings.product_key WHERE findings.id=?',
    id,
  );
}
export async function flagFinding(d: D, token: string, id: string, c: RequestContext) {
  if (!limit(d, 'ip', c.ip, 'flag', 30)) fail(429);
  const sub = confirmedSubscriber(d, token);
  if (sub && one(d, 'SELECT 1 FROM findings WHERE id=?', id)) {
    if (!limit(d, 'contact', sub.id, 'flag', 10, day)) fail(429);
    d.db.transaction(() => {
      if (run(d, 'INSERT OR IGNORE INTO flags VALUES (?,?,?)', sub.id, id, +c.now))
        run(
          d,
          `UPDATE product_state SET flagged=1,suppressed=max(suppressed,(SELECT count(*)>=2 FROM flags WHERE finding_id=?)) WHERE product_key=(SELECT product_key FROM findings WHERE id=?)`,
          id,
          id,
        );
    })();
  }
  return result(200, 'Thank you');
}
