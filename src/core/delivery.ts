import { subscriberHtml, type Product } from '../ui/email.js';
import { releaseAlertEmail, reserveEmail } from './email-budget.js';
import { randomUUID } from 'node:crypto';
import { EmailRejected, type TelegramResult } from '../adapters/ports.js';
import type { CoreDependencies as D, Decision } from './contracts.js';
import { day, hmac, limit, notify, now, one, open, retry, rows, run, seal, site } from './shared.js';

interface Finding {
  id: string;
  product_key: string;
  retailer: string;
  canonical_url: string;
  decision: string;
  evidence_json: string;
}
// The current evidence pointer changes on override, verified stock or confirmed absence.
// A single verified absence pauses automatic evidence but cannot revoke an override.
const eligible = `SELECT f.*,p.retailer,p.canonical_url FROM findings f JOIN products p ON p.key=f.product_key
 JOIN product_state s ON s.product_key=p.key WHERE s.suppressed=0 AND s.latest_finding_id=f.id
 AND (f.decision='overridden' OR (f.decision='approved' AND s.flagged=0 AND f.verification='verified'
 AND s.in_stock=1 AND s.stale=0 AND s.gone_streak=0 AND NOT EXISTS (
 SELECT 1 FROM findings later WHERE later.product_key=f.product_key AND later.rowid>f.rowid
 AND later.verification='verified' AND later.outcome IN ('not_in_stock','delisted'))))`;
function evidence(d: D, id: string) {
  return one<Finding>(d, eligible + ` AND f.product_key=(SELECT product_key FROM findings WHERE id=?)
    AND (f.decision!='overridden' OR f.id=?)`, id, id);
}
function publicProduct(f: Finding): Omit<Product, 'report'> {
  const { price, flavors, pack, packUnit } = JSON.parse(f.evidence_json);
  return {
    name: f.decision === 'overridden' ? 'Neutonic (manually verified)' : 'Neutonic',
    retailer: f.retailer,
    url: f.canonical_url,
    flavours: flavors.join(', ') || 'Flavor not listed',
    price: price + ' JPY',
    pack: pack && packUnit
      ? pack + ' ' + ({ 缶: 'cans', 本: 'bottles', 個: 'items', パック: 'packs' }[packUnit as string] ?? packUnit)
      : 'Pack size not listed',
  };
}
function publicText({ name, retailer, url, flavours, price, pack }: Omit<Product, 'report'>) {
  return [name, retailer, url, flavours, price, pack].join('\n');
}
function coalesceTelegram(d: D, findingId: string, product: string) {
  const pending = rows<{ id: string }>(
    d,
    `SELECT j.id FROM admin_jobs j JOIN findings f ON f.id=json_extract(j.payload_json,'$.text')
     WHERE j.kind='telegram' AND j.status='queued' AND j.attempts=0 AND j.message_text IS NULL AND f.product_key=?
     ORDER BY j.created_at`,
    product,
  );
  if (!pending.length) return false;
  const keep = pending[0]!;
  for (const extra of pending.slice(1)) run(d, 'DELETE FROM admin_jobs WHERE id=?', extra.id);
  run(d, 'UPDATE admin_jobs SET payload_json=? WHERE id=?', JSON.stringify({ text: findingId }), keep.id);
  return true;
}
// Leave covered products off the queue until evidence changes or they need cleanup.
function hasWork(d: D, sub: string) {
  return one(d, `SELECT 1 FROM pending_products p JOIN product_state s USING(product_key)
    LEFT JOIN expired_alert_products e USING(subscriber_id,product_key)
    LEFT JOIN findings old ON old.id=e.finding_id
    LEFT JOIN findings latest ON latest.id=s.latest_finding_id
    JOIN findings intent ON intent.id=p.finding_id
    JOIN subscribers sub ON sub.id=p.subscriber_id
    WHERE p.subscriber_id=? AND (e.job_id IS NULL OR intent.rowid>old.rowid OR latest.rowid>old.rowid
      OR s.suppressed OR s.latest_finding_id IS NULL
      OR (p.catalog_only AND (sub.new_subscriber_alerted_at IS NOT NULL OR s.latest_verified_in_stock_at<?)))`,
    sub, now(d) - 2 * day);
}
// An offer during a frozen send must survive rejection without changing that body.
function schedulePending(d: D, sub: string, kind: 'alert' | 'new_subscriber' = 'alert', delay = 0) {
  if (!hasWork(d, sub)) return;
  const t = now(d);
  run(d, `INSERT INTO alert_queue(id,subscriber_id,kind,created_at,due_at)
    VALUES (?,?,?,?,?)
    ON CONFLICT(subscriber_id) WHERE status IN ('queued','sending')
    DO UPDATE SET follow_up=1 WHERE message_ciphertext IS NOT NULL AND excluded.kind='alert'`,
    randomUUID(), sub, kind, t, t + delay);
}
function offer(d: D, sub: string, product: string, id: string, catalogOnly: boolean) {
  // Catalog refreshes must never impose the 48-hour cutoff on an actual change.
  run(d, `INSERT INTO pending_products VALUES (?,?,?,?)
    ON CONFLICT(subscriber_id,product_key) DO UPDATE SET
      catalog_only=min(catalog_only,excluded.catalog_only),
      finding_id=CASE WHEN (SELECT rowid FROM findings WHERE id=excluded.finding_id) >=
                           (SELECT rowid FROM findings WHERE id=pending_products.finding_id)
                      THEN excluded.finding_id ELSE pending_products.finding_id END`,
    sub, product, id, +catalogOnly);
}
export function queueAlerts(d: D, id: string, decision: Decision) {
  if (!decision.alert || decision.flagged || decision.state.suppressed) return;
  const product = decision.state.key;
  run(d, "UPDATE subscribers SET catalog_blocked=0 WHERE status='confirmed' AND catalog_blocked=1");
  for (const s of rows<{ id: string }>(d, "SELECT id FROM subscribers WHERE status='confirmed'")) {
    offer(d, s.id, product, id, false);
    schedulePending(d, s.id);
  }
  if (!coalesceTelegram(d, id, product)) notify(d, 'telegram', id, 'telegram:' + id);
}
function catalog(d: D) {
  return rows<Finding>(
    d,
    eligible + " AND f.decision='approved' AND s.latest_verified_in_stock_at>=?",
    now(d) - 2 * day,
  );
}
export function initialAlerts(d: D) {
  // An unchanged verification can supersede an expired key without triggering queueAlerts.
  for (const s of rows<{ id: string }>(d, `SELECT id FROM subscribers WHERE status='confirmed' AND catalog_blocked=0
    AND EXISTS (SELECT 1 FROM expired_alert_products e WHERE e.subscriber_id=subscribers.id)
    AND NOT EXISTS (SELECT 1 FROM alert_queue q WHERE q.subscriber_id=subscribers.id
      AND q.status IN ('queued','sending'))`))
    schedulePending(d, s.id);
  const items = catalog(d);
  if (!items.length) return;
  for (const s of rows<{ id: string }>(
    d,
    `SELECT id FROM subscribers WHERE status='confirmed' AND catalog_blocked=0 AND new_subscriber_alerted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM alert_queue q WHERE q.subscriber_id=subscribers.id
       AND q.status IN ('queued','sending') AND q.message_ciphertext IS NOT NULL)`,
  )) {
    for (const f of items) offer(d, s.id, f.product_key, f.id, true);
    schedulePending(d, s.id, 'new_subscriber');
  }
}
function cap(d: D, id: string) {
  const t = now(d),
    row = one<{ sent_at: number }>(
      d,
      `SELECT sent_at FROM alert_deliveries WHERE subscriber_id=? AND sent_at>?
       UNION ALL SELECT first_attempt_at FROM ambiguous_alerts WHERE subscriber_id=? AND first_attempt_at>?
       ORDER BY sent_at DESC LIMIT 1 OFFSET 2`,
      id,
      t - 7 * day,
      id,
      t - 7 * day,
    );
  return { allowed: !row, nextAllowedAt: new Date(row ? row.sent_at + 7 * day : t) };
}
export async function weeklyCap(d: D, id: string) {
  return cap(d, id);
}
export async function sendQueuedTelegram(d: D, job: string) {
  if (!run(d, "UPDATE admin_jobs SET status='sending' WHERE id=? AND status='queued'", job)) return;
  const row = one<{ payload_json: string; message_text: string | null }>(
    d,
    'SELECT payload_json, message_text FROM admin_jobs WHERE id=?',
    job,
  );
  if (!row) return;
  const findingId = JSON.parse(row.payload_json).text as string;
  const saved = row.message_text;
  const f = evidence(d, findingId);
  const text = saved ?? (f ? publicText(publicProduct(f)) : null);
  if (text && !saved) run(d, 'UPDATE admin_jobs SET message_text=? WHERE id=?', text, job);
  if (!text) {
    run(d, "UPDATE admin_jobs SET status='failed',failed_at=? WHERE id=?", now(d), job);
    return;
  }
  let result: TelegramResult;
  try {
    result = await d.telegram.sendMessage(text);
  } catch {
    result = { ok: false, reason: 'sent-unknown', attempts: 1 };
  }
  if (result.ok) {
    run(d, "UPDATE admin_jobs SET status='sent',failed_at=NULL WHERE id=?", job);
    return;
  }
  // Ambiguous acceptance is at-most-once. Only a definitive rejection can be retried.
  if (result.reason === 'sent-unknown') {
    run(d, "UPDATE admin_jobs SET status='sent-unknown',failed_at=? WHERE id=?", now(d), job);
    return;
  }
  run(d, "UPDATE admin_jobs SET status='failed',failed_at=? WHERE id=?", now(d), job);
}
interface Job {
  id: string;
  subscriber_id: string;
  contact_hmac: string;
  contact_ciphertext: Buffer;
  unsubscribe_ciphertext: Buffer;
  payload_ciphertext: Buffer | null;
  new_subscriber_alerted_at: number | null;
  message_ciphertext: Buffer | null;
  channel: string;
  kind: string;
  attempts: number;
  first_attempt_at: number | null;
  reserved_at: number | null;
  subscriber_status: string;
  created_at: number;
}
function reserve(d: D, j: Job, net: string) {
  const sms = j.channel === 'sms',
    t = now(d);
  if (
    t - j.created_at >= 7 * day ||
    one(d, 'SELECT 1 FROM code_attempts WHERE contact_hmac=? AND blocked_until>?', j.contact_hmac, t) ||
    !limit(d, 'network', net, 'send', 20, day, false) ||
    !limit(d, 'contact', j.contact_hmac, 'send', 3, day, false)
  ) {
    run(d, 'DELETE FROM alert_queue WHERE id=?', j.id);
    return false;
  }
  if (!limit(d, 'global', j.channel, 'send', sms ? 50 : 80, day)) {
    const next = t - (t % day) + day;
    run(d, 'UPDATE alert_queue SET due_at=? WHERE id=?', next, j.id);
    notify(d, 'Confirmation limit', j.channel + ' confirmations deferred', 'limit:' + j.channel + next);
    return false;
  }
  run(d, 'UPDATE alert_queue SET reserved_at=? WHERE id=?', t, j.id);
  limit(d, 'network', net, 'send', 20, day);
  limit(d, 'contact', j.contact_hmac, 'send', 3, day);
  return true;
}
async function sms(d: D, to: string, body: string) {
  const tw = d.config.twilio;
  if (!tw || !d.config.smsEnabled) throw Error('SMS disabled');
  const res = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + tw.accountSid + '/Messages.json', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Basic ' + Buffer.from(tw.accountSid + ':' + tw.authToken).toString('base64') },
    body: new URLSearchParams({ To: to, From: tw.from, Body: body }),
  });
  if (!res.ok) throw Error('SMS failed');
  return ((await res.json()) as { sid: string }).sid;
}
interface Message {
  html?: string;
  text: string;
  items: (Pick<Finding, 'id' | 'product_key' | 'decision'> & { catalog_only: number })[];
}
function composeProducts(d: D, j: Job) {
  const sub = j.subscriber_id;
  // A live change may beat the ten-minute catalog scan to the first send.
  if (j.new_subscriber_alerted_at === null)
    for (const f of catalog(d)) offer(d, sub, f.product_key, f.id, true);

  // Eligibility can be temporary. Age and prior catalog delivery are independent of flags.
  run(d, `DELETE FROM pending_products AS p WHERE subscriber_id=? AND EXISTS (
    SELECT 1 FROM product_state s WHERE s.product_key=p.product_key
    AND (s.suppressed OR s.latest_finding_id IS NULL
      OR (p.catalog_only AND (? IS NOT NULL OR s.latest_verified_in_stock_at<?))))`,
    sub, j.new_subscriber_alerted_at, now(d) - 2 * day);
  type Item = Finding & { catalog_only: number };
  const items: Item[] = [], overrides: Item[] = [];
  for (const p of rows<{ finding_id: string; catalog_only: number }>(
    d, 'SELECT finding_id,catalog_only FROM pending_products WHERE subscriber_id=? ORDER BY product_key', sub,
  )) {
    const f = evidence(d, p.finding_id);
    if (!f || covered(d, sub, f)) continue;
    const target = j.new_subscriber_alerted_at === null && f.decision === 'overridden' ? overrides : items;
    target.push({ ...f, catalog_only: p.catalog_only });
  }
  return items.length ? items : overrides;
}
function covered(d: D, sub: string, f: Finding) {
  return one(d, `SELECT 1 FROM expired_alert_products e JOIN findings old ON old.id=e.finding_id
    JOIN findings current ON current.id=? WHERE e.subscriber_id=? AND e.product_key=?
    AND old.rowid>=current.rowid`, f.id, sub, f.product_key);
}
// Only retire a frozen send after rejection or expiry of the provider's replay window.
type FrozenJob = Pick<Job, 'id' | 'subscriber_id' | 'message_ciphertext' | 'first_attempt_at'>;
function retire(d: D, j: FrozenJob, rejected: boolean) {
  const { id, subscriber_id: sub } = j;
  if (rejected) {
    run(d, `UPDATE alert_queue SET status='failed',failed_at=?,last_error_code='rejected',
      message_ciphertext=NULL,first_attempt_at=NULL WHERE id=? AND status IN ('sending','queued')`, now(d), id);
    notify(d, 'Alert rejected', 'Resend rejected alert ' + id, 'rejected:' + id);
  } else if (!run(d, "DELETE FROM alert_queue WHERE id=? AND status IN ('sending','queued')", id)) return;
  // A definitive rejection frees capacity even if unsubscribe already removed the job.
  releaseAlertEmail(d, id);
  if (rejected && !one(d, "SELECT 1 FROM subscribers WHERE id=?", sub)) return;

  if (!one(d, 'SELECT 1 FROM alert_deliveries WHERE id=?', id)) {
    if (!rejected)
      run(d, 'INSERT INTO ambiguous_alerts VALUES (?,?,?)', id, sub, j.first_attempt_at);
    // Older builds marked the first catalog sent at freeze time.
    run(d, `UPDATE subscribers SET new_subscriber_alerted_at=NULL WHERE id=? AND new_subscriber_alerted_at=?
      AND NOT EXISTS (SELECT 1 FROM alert_deliveries WHERE subscriber_id=?)`, sub, j.first_attempt_at, sub);
    const message: Message = JSON.parse(open(d, j.message_ciphertext!));
    for (const f of message.items) {
      offer(d, sub, f.product_key, f.id, !!f.catalog_only);
      if (!rejected) run(d, 'INSERT INTO expired_alert_products VALUES (?,?,?,?)', sub, f.product_key, id, f.id);
    }
  }
  if (rejected && !one(d, 'SELECT 1 FROM alert_queue WHERE id=? AND follow_up=1', id)) {
    run(d, 'UPDATE subscribers SET catalog_blocked=1 WHERE id=?', sub);
    return;
  }
  schedulePending(d, sub, 'alert', 60000);
}
export function recoverAlertQueue(d: D) {
  d.db.transaction(() => {
    run(d, "UPDATE alert_queue SET status='queued' WHERE status='sending'");
    for (const j of rows<FrozenJob>(d, `SELECT id,subscriber_id,message_ciphertext,first_attempt_at FROM alert_queue
      WHERE status='queued' AND kind!='confirmation' AND message_ciphertext IS NOT NULL
      AND first_attempt_at<=?`, now(d) - day)) retire(d, j, false);
  }).immediate();
}
function prepare(d: D, id: string) {
  const t = now(d);
  const j = one<Job>(
    d,
    `SELECT q.*,s.contact_ciphertext,s.contact_hmac,s.unsubscribe_ciphertext,s.channel,s.status AS subscriber_status,s.new_subscriber_alerted_at
     FROM alert_queue q JOIN subscribers s ON q.subscriber_id=s.id WHERE q.id=? AND q.status='queued' AND q.due_at<=?`,
    id, t,
  );
  if (!j) return;
  const confirm = j.kind === 'confirmation', sub = j.subscriber_id;
  if (j.first_attempt_at !== null && t - j.first_attempt_at >= day) {
    if (confirm) retry(d, 'alert_queue', id);
    else retire(d, j, false);
    return;
  }
  const payload = confirm ? JSON.parse(open(d, j.payload_ciphertext!)) : null;
  if (confirm) {
    const newDay = j.reserved_at !== null && Math.floor(j.reserved_at / day) !== Math.floor(t / day);
    if (j.subscriber_status !== 'pending') return;
    if (j.channel === 'sms' && (!j.attempts || newDay) && !reserve(d, j, payload.net)) return;
  } else {
    if (j.subscriber_status !== 'confirmed') return;
    const window = cap(d, sub);
    if (!window.allowed) {
      const due = j.first_attempt_at === null ? +window.nextAllowedAt : Math.min(+window.nextAllowedAt, j.first_attempt_at + day);
      run(d, `UPDATE alert_queue SET due_at=?,kind=CASE WHEN message_ciphertext IS NULL THEN 'digest' ELSE kind END
        WHERE id=?`, due, id);
      return;
    }
  }
  const token = open(d, j.unsubscribe_ciphertext), url = site + '/u/' + token;
  const to = open(d, j.contact_ciphertext);
  const items = confirm || j.message_ciphertext ? [] : composeProducts(d, j);
  if (!confirm && !j.message_ciphertext && !items.length) {
    if (hasWork(d, sub))
      run(d, 'UPDATE alert_queue SET due_at=? WHERE id=?', t + 60000, id);
    else run(d, 'DELETE FROM alert_queue WHERE id=?', id);
    return;
  }
  if (j.channel === 'email') {
    const reserveConfirmation = confirm ? () => reserve(d, j, payload.net) : undefined;
    if (!reserveEmail(d, 'alert_queue', id, reserveConfirmation)) return;
  }

  let message: Message;
  if (j.message_ciphertext) {
    message = JSON.parse(open(d, j.message_ciphertext));
  } else {
    const products = items.map(f => ({ ...publicProduct(f), report: site + '/f/' + token + '/' + f.id }));
    const sms = j.channel === 'sms';
    const confirmation = confirm ? site + '/c/' + payload.secret : '';
    const body = confirm
      ? (sms ? 'Confirmation code: ' + payload.secret : 'Confirm my alerts\n' + confirmation)
      : products.map(p => publicText(p) + '\nReport wrong alert: ' + p.report).join('\n\n');
    const notice = sms ? 'Reply STOP'
      : 'Reply unsubscribe is unsupported.\n' + d.config.postalAddress +
        '\nUnofficial fan alert page, not affiliated with Neutonic';
    message = {
      text: body + '\nUnsubscribe: ' + url + '\n' + notice,
      ...(!sms && { html: subscriberHtml(confirm ? confirmation : products, url, notice) }),
      items: items.map(({ id, product_key, decision, catalog_only }) => ({ id, product_key, decision, catalog_only })),
    };
    if (j.kind === 'new_subscriber' && items.some(f => f.decision === 'overridden')) j.kind = 'alert';
    if (j.kind === 'alert' && message.items.length > 1) j.kind = 'digest';
    j.message_ciphertext = seal(d, JSON.stringify(message));
    run(d, 'UPDATE alert_queue SET kind=?,message_ciphertext=? WHERE id=?', j.kind, j.message_ciphertext, id);
    for (const f of items)
      run(d, 'DELETE FROM pending_products WHERE subscriber_id=? AND product_key=?', sub, f.product_key);
  }
  run(
    d,
    "UPDATE alert_queue SET status='sending',first_attempt_at=coalesce(first_attempt_at,?),attempts=attempts+1 WHERE id=?",
    t, id,
  );
  return { j, confirm, sub, payload, url, to, t, ...message };
}
export async function sendQueuedEmail(d: D, id: string) {
  const attempt = d.db.transaction(() => prepare(d, id)).immediate();
  if (!attempt) return;
  const { j, confirm, sub, payload, url, to, t, text, items } = attempt;
  let provider: string;
  if (!one(d, "SELECT 1 FROM alert_queue WHERE id=? AND status='sending'", id)) {
    // A cancelled replay may still have been accepted on the original attempt.
    if (j.channel === 'email' && j.first_attempt_at === null) releaseAlertEmail(d, id);
    return;
  }
  try {
    provider =
      j.channel === 'sms'
        ? await sms(d, to, text)
        : await d.email.send({
            to,
            text,
            // Messages frozen before HTML support must replay their original request.
            html: attempt.html ?? '',
            subject: confirm ? 'Confirm my alerts' : 'Neutonic Japan stock alert',
            unsubscribeUrl: url,
            idempotencyKey: id,
          });
  } catch (error) {
    d.db.transaction(() => {
      const rejected = error instanceof EmailRejected;
      const firstAttempt = j.first_attempt_at ?? t;
      if (!confirm && (rejected || now(d) - firstAttempt >= day))
        retire(d, { ...j, first_attempt_at: firstAttempt }, rejected);
      else retry(d, 'alert_queue', id);
    })();
    return;
  }
  const record = d.db.transaction(() => {
    if (!one(d, 'SELECT 1 FROM subscribers WHERE id=?', sub)) return;
    const sent = now(d);
    if (
      !run(
        d,
        "UPDATE alert_queue SET status='sent',sent_at=?,message_ciphertext=CASE WHEN kind!='confirmation' THEN message_ciphertext END,payload_ciphertext=NULL WHERE id=?",
        sent,
        id,
      )
    )
      return;
    if (confirm) {
      const code = j.channel === 'sms';
      run(d, 'DELETE FROM tokens WHERE subscriber_id=?', sub);
      run(
        d,
        'INSERT INTO tokens VALUES (?,?,?,?,?,?,NULL)',
        hmac(d, code ? j.contact_hmac + ':' + payload.secret : payload.secret),
        sub,
        code ? 'sms_code' : 'confirm',
        t,
        sent,
        sent + (code ? 900000 : 2 * day),
      );
      run(d, 'UPDATE subscribers SET confirmation_sent_at=?,confirmation_failed_at=NULL WHERE id=?', sent, sub);
    } else {
      run(
        d,
        'INSERT INTO alert_deliveries VALUES (?,?,?,?,?,?,?)',
        id,
        sub,
        items[0]?.id,
        sent,
        j.kind,
        provider,
        +items.some((f) => f.decision === 'overridden'),
      );
      if (j.new_subscriber_alerted_at === null && items.some(f => f.decision !== 'overridden')) {
        // Closing the catalog must preserve stock that became eligible while the body was frozen.
        const sentKeys = new Set(items.map(f => f.product_key));
        for (const f of catalog(d))
          if (!sentKeys.has(f.product_key) && !covered(d, sub, f)) offer(d, sub, f.product_key, f.id, false);
        run(d, 'UPDATE subscribers SET new_subscriber_alerted_at=? WHERE id=?', sent, sub);
      }
      run(d, "DELETE FROM alert_queue WHERE subscriber_id=? AND status='failed' AND last_error_code='rejected'", sub);
      schedulePending(d, sub);
      for (const f of items)
        run(d, 'UPDATE overrides SET subscribers_reached=subscribers_reached+1 WHERE finding_id=?', f.id);
    }
  });
  try {
    record.immediate();
  } catch (error) {
    run(d, "UPDATE alert_queue SET status='queued' WHERE id=? AND status='sending'", id);
    throw error;
  }
}
