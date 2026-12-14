import { reserveEmail } from './email-budget.js';
import { randomUUID } from 'node:crypto';
import type { TelegramResult } from '../adapters/ports.js';
import type { CoreDependencies as D, Decision } from './contracts.js';
import { day, hmac, limit, notify, now, one, open, retry, rows, run, seal, site } from './shared.js';

interface Finding {
  id: string;
  retailer: string;
  canonical_url: string;
  decision: string;
  evidence_json: string;
}
const eligible = `SELECT f.*,p.retailer,p.canonical_url FROM findings f JOIN products p ON p.key=f.product_key
 JOIN product_state s ON s.product_key=p.key WHERE s.suppressed=0 AND s.flagged=0 AND
 NOT EXISTS (SELECT 1 FROM findings later WHERE later.product_key=f.product_key AND later.rowid>f.rowid
 AND (later.outcome IN ('not_in_stock','delisted') OR later.decision='overridden')) AND
 ((f.decision='approved' AND f.verification='verified' AND s.in_stock=1 AND s.stale=0 AND s.gone_streak=0)
 OR (f.decision='overridden' AND NOT EXISTS (SELECT 1 FROM findings newer WHERE newer.product_key=f.product_key AND newer.rowid>f.rowid)))`;
// Unattempted intents for one subscriber share a queue row. An attempted job keeps
// its idempotency key and frozen body; later evidence is a separate alert.
function evidence(d: D, id: string) {
  const intent = one<Finding>(d, eligible + ' AND f.id=?', id);
  if (!intent || intent.decision === 'overridden') return intent;
  return one<Finding>(d, eligible + ` AND f.id=(SELECT latest_finding_id FROM product_state
    WHERE product_key=(SELECT product_key FROM findings WHERE id=?))`, id);
}
function publicText(f: Finding) {
  const { price, flavors, pack, packUnit } = JSON.parse(f.evidence_json);
  return [
    f.decision === 'overridden' ? 'Neutonic (manually verified)' : 'Neutonic',
    f.retailer,
    f.canonical_url,
    flavors.join(', ') || 'Flavor not listed',
    price + ' JPY',
    pack && packUnit
      ? pack + ' ' + ({ 缶: 'cans', 本: 'bottles', 個: 'items', パック: 'packs' }[packUnit as string] ?? packUnit)
      : 'Pack size not listed',
  ].join('\n');
}
function coalesceAlert(d: D, subscriber: string, findingId: string, product: string) {
  const pending = rows<{ id: string }>(
    d,
    `SELECT q.id FROM alert_queue q JOIN findings f ON f.id=q.finding_id
     WHERE q.subscriber_id=? AND q.kind='alert' AND q.status IN ('queued','held')
       AND q.attempts=0 AND q.message_ciphertext IS NULL AND f.product_key=? ORDER BY q.created_at`,
    subscriber,
    product,
  );
  if (!pending.length) return false;
  const keep = pending[0]!;
  for (const extra of pending.slice(1)) run(d, 'DELETE FROM alert_queue WHERE id=?', extra.id);
  run(
    d,
    'UPDATE alert_queue SET finding_id=?,payload_ciphertext=?,dedupe_key=? WHERE id=?',
    findingId,
    seal(d, JSON.stringify([findingId])),
    subscriber + ':' + findingId,
    keep.id,
  );
  return true;
}
// An open digest or new-subscriber send absorbs the change: replace that product's id, or append it.
function coalesceBundle(d: D, subscriber: string, findingId: string, product: string) {
  const pending = rows<{ id: string; payload_ciphertext: Buffer }>(
    d,
    `SELECT id,payload_ciphertext FROM alert_queue WHERE subscriber_id=? AND kind IN ('digest','new_subscriber')
     AND status='queued' AND attempts=0 AND message_ciphertext IS NULL ORDER BY created_at`,
    subscriber,
  );
  if (!pending.length) return false;
  for (const row of pending) {
    const current = JSON.parse(open(d, row.payload_ciphertext)) as string[];
    let replaced = false;
    const ids = current.map((existing) => {
      const key = one<{ product_key: string }>(d, 'SELECT product_key FROM findings WHERE id=?', existing)?.product_key;
      if (key !== product) return existing;
      replaced = true;
      return findingId;
    });
    if (!replaced) ids.push(findingId);
    const unique = [...new Set(ids)];
    const dedupe = [subscriber, ...unique].join(':');
    run(
      d,
      `DELETE FROM alert_queue WHERE id IN (
         SELECT q.id FROM alert_queue q JOIN findings f ON f.id=q.finding_id
         WHERE q.subscriber_id=? AND q.kind='alert' AND q.attempts=0 AND q.message_ciphertext IS NULL
           AND q.status IN ('queued','held') AND f.product_key=?)`,
      subscriber,
      product,
    );
    run(
      d,
      'UPDATE alert_queue SET finding_id=?,payload_ciphertext=?,dedupe_key=? WHERE id=?',
      unique[0]!,
      seal(d, JSON.stringify(unique)),
      dedupe,
      row.id,
    );
  }
  return true;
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
function enqueue(d: D, subscriber: string, ids: string[], kind: string) {
  const t = now(d);
  run(
    d,
    `INSERT OR IGNORE INTO alert_queue(id,subscriber_id,finding_id,kind,created_at,due_at,payload_ciphertext,dedupe_key)
 VALUES (?,?,?,?,?,?,?,?)`,
    randomUUID(),
    subscriber,
    ids[0],
    kind,
    t,
    t,
    seal(d, JSON.stringify(ids)),
    [subscriber, ...ids].join(':'),
  );
}
export function queueAlerts(d: D, id: string, decision: Decision) {
  if (!decision.alert || decision.flagged || decision.state.suppressed) return;
  const product = one<{ product_key: string }>(d, 'SELECT product_key FROM findings WHERE id=?', id)?.product_key;
  for (const s of rows<{ id: string }>(d, "SELECT id FROM subscribers WHERE status='confirmed'")) {
    d.db.transaction(() => {
      if (product && coalesceBundle(d, s.id, id, product)) return;
      if (!product || !coalesceAlert(d, s.id, id, product)) enqueue(d, s.id, [id], 'alert');
    })();
  }
  if (!product || !coalesceTelegram(d, id, product)) notify(d, 'telegram', id, 'telegram:' + id);
}
export function initialAlerts(d: D) {
  const t = now(d);
  const ids = rows<Finding>(
    d,
    eligible +
      " AND s.latest_finding_id=f.id AND f.decision='approved' AND s.latest_verified_in_stock_at>=? AND NOT EXISTS (SELECT 1 FROM flags WHERE finding_id=f.id)",
    t - 2 * day,
  ).map((f) => f.id);
  if (!ids.length) return;
  for (const s of rows<{ id: string }>(
    d,
    `SELECT id FROM subscribers WHERE status='confirmed' AND new_subscriber_alerted_at IS NULL
     AND NOT EXISTS(SELECT 1 FROM alert_queue q WHERE q.subscriber_id=subscribers.id AND q.kind!='confirmation' AND q.status IN ('queued','sending','held'))`,
  )) {
    enqueue(d, s.id, ids, 'new_subscriber');
  }
}
function cap(d: D, id: string) {
  const t = now(d),
    row = one<{ sent_at: number }>(
      d,
      'SELECT sent_at FROM alert_deliveries WHERE subscriber_id=? AND sent_at>? ORDER BY sent_at DESC LIMIT 1 OFFSET 2',
      id,
      t - 7 * day,
    );
  return { allowed: !row, nextAllowedAt: new Date(row ? row.sent_at + 7 * day : t) };
}
export async function weeklyCap(d: D, id: string) {
  return cap(d, id);
}
function unionFinding(d: D, ids: string[], findingId: string) {
  const incoming = one<{ product_key: string; rowid: number }>(
    d,
    'SELECT product_key,rowid FROM findings WHERE id=?',
    findingId,
  );
  if (!incoming) return;
  const index = ids.findIndex(
    (existing) =>
      one<{ product_key: string }>(d, 'SELECT product_key FROM findings WHERE id=?', existing)?.product_key ===
      incoming.product_key,
  );
  if (index < 0) {
    ids.push(findingId);
    return;
  }
  const current = one<{ rowid: number }>(d, 'SELECT rowid FROM findings WHERE id=?', ids[index]);
  if (current && current.rowid < incoming.rowid) ids[index] = findingId;
}
export function releaseDigests(d: D) {
  for (const { subscriber_id: id } of rows<{ subscriber_id: string }>(
    d,
    'SELECT DISTINCT subscriber_id FROM digest_items',
  )) {
    if (!cap(d, id).allowed) continue;
    const ids = rows<{ finding_id: string }>(
      d,
      `SELECT DISTINCT CASE WHEN f.decision='overridden' THEN f.id ELSE s.latest_finding_id END AS finding_id
       FROM digest_items i JOIN findings f ON f.id=i.finding_id JOIN product_state s USING(product_key)
       WHERE i.subscriber_id=?`,
      id,
    ).map((f) => f.finding_id);
    for (const row of rows<{ payload_ciphertext: Buffer }>(
      d,
      `SELECT payload_ciphertext FROM alert_queue WHERE subscriber_id=? AND status='held'
       AND kind IN ('digest','new_subscriber')`,
      id,
    )) {
      for (const findingId of JSON.parse(open(d, row.payload_ciphertext)) as string[]) unionFinding(d, ids, findingId);
    }
    run(d, "DELETE FROM alert_queue WHERE subscriber_id=? AND status='held'", id);
    enqueue(d, id, ids, 'digest');
    run(d, 'DELETE FROM digest_items WHERE subscriber_id=?', id);
  }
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
  const text = saved ?? (f ? publicText(f) : null);
  if (text && !saved) run(d, 'UPDATE admin_jobs SET message_text=? WHERE id=?', text, job);
  if (!text) {
    run(d, "UPDATE admin_jobs SET status='sent',failed_at=NULL WHERE id=?", job);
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
  payload_ciphertext: Buffer;
  message_ciphertext: Buffer | null;
  channel: string;
  kind: string;
  attempts: number;
  first_attempt_at: number | null;
  reserved_at: number | null;
  status: string;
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
export async function sendQueuedEmail(d: D, id: string) {
  const t = now(d);
  const j = one<Job>(
    d,
    `SELECT q.*,s.contact_ciphertext,s.contact_hmac,s.unsubscribe_ciphertext,s.channel,s.status FROM alert_queue q JOIN subscribers s ON q.subscriber_id=s.id WHERE q.id=? AND q.status='queued' AND q.due_at<=?`,
    id,
    t,
  );
  if (!j) return;
  const confirm = j.kind === 'confirmation',
    sub = j.subscriber_id;
  if (j.first_attempt_at !== null && t - j.first_attempt_at >= day) {
    retry(d, 'alert_queue', id);
    return;
  }
  const payload = JSON.parse(open(d, j.payload_ciphertext));
  const url = site + '/u/' + open(d, j.unsubscribe_ciphertext),
    to = open(d, j.contact_ciphertext);
  let text: string,
    items: Finding[] = [];
  if (confirm) {
    const newDay = j.reserved_at !== null && Math.floor(j.reserved_at / day) !== Math.floor(t / day);
    // An email retry is still inside the provider idempotency window, so it does not take another daily slot.
    const emailReplay = j.channel === 'email' && j.attempts > 0;
    if (j.status !== 'pending' || (!emailReplay && (!j.attempts || newDay) && !reserve(d, j, payload.net))) return;
    text =
      j.channel === 'sms'
        ? 'Confirmation code: ' + payload.secret
        : 'Confirm my alerts\n' + site + '/c/' + payload.secret;
  } else {
    if (j.status !== 'confirmed') return;
    if (
      j.kind === 'new_subscriber' &&
      one(d, 'SELECT 1 FROM subscribers WHERE id=? AND new_subscriber_alerted_at IS NOT NULL', sub)
    ) {
      run(d, 'DELETE FROM alert_queue WHERE id=?', id);
      return;
    }
    items = (payload as string[]).flatMap((key) => {
      const f = evidence(d, key);
      if (!f) return [];
      if (j.kind === 'new_subscriber' && !one(d, `SELECT 1 FROM product_state
        WHERE latest_finding_id=? AND latest_verified_in_stock_at>=?`, f.id, t - 2 * day)) return [];
      return [f];
    });
    if (!items.length) {
      run(d, 'DELETE FROM alert_queue WHERE id=?', id);
      return;
    }
    if (!cap(d, sub).allowed) {
      for (const f of items) run(d, 'INSERT OR IGNORE INTO digest_items VALUES (?,?,?)', sub, f.id, t);
      run(d, "UPDATE alert_queue SET status='held' WHERE id=?", id);
      return;
    }
    text = items
      .map(
        (f) =>
          publicText(f) + '\nReport wrong alert: ' + site + '/f/' + open(d, j.unsubscribe_ciphertext) + '/' + f.id,
      )
      .join('\n\n');
  }
  text +=
    '\nUnsubscribe: ' +
    url +
    (j.channel === 'sms'
      ? '\nReply STOP'
      : '\nReply unsubscribe is unsupported.\n' +
        d.config.postalAddress +
        '\nUnofficial fan alert page, not affiliated with Neutonic');
  if (j.channel === 'email' && !reserveEmail(d, 'alert_queue', id)) return;
  if (j.message_ciphertext) {
    const frozen = JSON.parse(open(d, j.message_ciphertext)) as { text: string; items: Finding[] };
    text = frozen.text;
    items = frozen.items;
  } else {
    run(d, 'UPDATE alert_queue SET message_ciphertext=? WHERE id=?', seal(d, JSON.stringify({ text, items })), id);
  }
  run(
    d,
    "UPDATE alert_queue SET status='sending',first_attempt_at=coalesce(first_attempt_at,?),attempts=attempts+1 WHERE id=?",
    t,
    id,
  );
  let provider: string;
  try {
    provider =
      j.channel === 'sms'
        ? await sms(d, to, text)
        : await d.email.send({
            to,
            text,
            html: '',
            subject: confirm ? 'Confirm my alerts' : 'Neutonic Japan stock alert',
            unsubscribeUrl: url,
            idempotencyKey: id,
          });
  } catch {
    retry(d, 'alert_queue', id);
    return;
  }
  d.db.transaction(() => {
    const sent = now(d);
    if (
      !run(
        d,
        "UPDATE alert_queue SET status='sent',sent_at=?,message_ciphertext=NULL,payload_ciphertext=? WHERE id=?",
        sent,
        Buffer.alloc(0),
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
      for (const f of items)
        run(d, 'UPDATE overrides SET subscribers_reached=subscribers_reached+1 WHERE finding_id=?', f.id);
      run(
        d,
        'UPDATE subscribers SET new_subscriber_alerted_at=coalesce(new_subscriber_alerted_at,?) WHERE id=?',
        sent,
        sub,
      );
    }
  })();
}
