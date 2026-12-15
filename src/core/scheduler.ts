import { adminHtml } from '../ui/email.js';
import { reserveEmail } from './email-budget.js';
import type { CoreDependencies as D, SchedulerJob } from './contracts.js';
import { day, hmac, hour, notify, now, one, retry, rows, run } from './shared.js';
import { initialAlerts, recoverAlertQueue, sendQueuedEmail, sendQueuedTelegram } from './delivery.js';
import {
  assess,
  current,
  finish,
  lookup,
  selectorVersion,
  snapshot,
  unverified,
  type Finding,
} from './findings.js';
import { maintainDisk } from './disk.js';
import { processSignupQueue } from './signup.js';
import { removeContact } from './unsubscribe.js';
import { review } from './admin.js';
async function sync(d: D) {
  const list = await d.email.readSuppressions();
  d.db.transaction(() => {
    run(d, 'DELETE FROM suppressed_contacts');
    for (const s of list) {
      const hash = hmac(d, s.email.trim().toLowerCase());
      run(d, 'INSERT OR IGNORE INTO suppressed_contacts VALUES (?)', hash);
      removeContact(d, hash, 'bounce');
    }
  })();
}
function expiry(d: D, t: number) {
  run(d, 'DELETE FROM signup_requests WHERE created_at<=?', t - 7 * day);
  for (const s of rows<{ contact_hmac: string }>(
    d,
    `SELECT contact_hmac FROM subscribers s WHERE status='pending' AND
 CASE WHEN EXISTS(SELECT 1 FROM alert_queue WHERE subscriber_id=s.id AND status IN ('queued','sending')) THEN
 (SELECT max(created_at) FROM alert_queue WHERE subscriber_id=s.id)+?
 WHEN confirmation_failed_at IS NOT NULL THEN confirmation_failed_at+?
 WHEN confirmation_sent_at IS NOT NULL THEN confirmation_sent_at+? ELSE created_at+? END<=?`,
    7 * day,
    7 * day,
    2 * day,
    7 * day,
    t,
  ))
    removeContact(d, s.contact_hmac, 'expired');
  run(
    d,
    `UPDATE findings SET decision='expired',decided_at=?,held=(outcome='in_stock' AND product_key IN
 (SELECT key FROM products JOIN retailer_state USING(retailer) WHERE layout_hold=1)) WHERE decision='undecided' AND expires_at<=?`,
    t,
    t,
  );
  for (const [retailer, version] of Object.entries(selectorVersion)) {
    run(
      d,
      'UPDATE retailer_state SET layout_hold=0,unverified_streak=0,selector_version=? WHERE retailer=? AND selector_version IS NOT ?',
      version,
      retailer,
      version,
    );
    for (const f of rows<Finding>(
      d,
      lookup +
        " WHERE f.decision='expired' AND f.outcome='in_stock' AND p.retailer=? AND f.selector_version IS NOT ?",
      retailer,
      version,
    )) {
      run(d, 'UPDATE findings SET held=0,rechecked_at=?,selector_version=? WHERE id=?', t, version, f.id);
      const html = snapshot(d, f.id);
      if (!html || !current(d, f)) continue;
      const v = assess(d, f, html);
      if (v.verified) finish(d, f, v);
    }
  }
}
function stale(d: D, t: number) {
  const since = one<{ start: number | null }>(
    d,
    "SELECT min(confirmed_at) AS start FROM subscribers WHERE status='confirmed'",
  )?.start;
  if (since == null) return;
  const last = one<{ last: number | null }>(
    d,
    'SELECT max(accepted_at) AS last FROM runs WHERE verified_pages>0',
  )?.last;
  const start = Math.max(since, last ?? 0);
  if (
    t - start >= 36 * hour &&
    !one(
      d,
      "SELECT 1 FROM admin_jobs WHERE kind='No verified report' AND created_at>? AND created_at>=?",
      t - day,
      start,
    )
  )
    notify(d, 'No verified report', 'No verified pages for 36 hours');
}
async function adminMail(d: D) {
  for (const j of rows<{ id: string; kind: string; payload_json: string; message_text: string | null; first_attempt_at: number | null }>(
    d,
    "SELECT * FROM admin_jobs WHERE status='queued' AND kind!='telegram' AND due_at<=?",
    now(d),
  )) {
    if (j.first_attempt_at !== null && now(d) - j.first_attempt_at >= day) {
      retry(d, 'admin_jobs', j.id);
      continue;
    }
    if (!reserveEmail(d, 'admin_jobs', j.id)) continue;
    // The payload already freezes the text. Save the rendered part with the first
    // attempt so retries across template changes (including old text-only jobs) match.
    const { text } = JSON.parse(j.payload_json);
    const html = j.first_attempt_at === null ? adminHtml(j.kind, text) : j.message_text ?? '';
    run(
      d,
      "UPDATE admin_jobs SET status='sending',message_text=?,attempts=attempts+1,first_attempt_at=coalesce(first_attempt_at,?) WHERE id=?",
      html,
      now(d),
      j.id,
    );
    try {
      await d.email.send({
        to: d.config.adminEmail,
        subject: j.kind,
        text,
        html,
        unsubscribeUrl: null,
        idempotencyKey: j.id,
      });
      run(d, "UPDATE admin_jobs SET status='sent' WHERE id=?", j.id);
    } catch {
      retry(d, 'admin_jobs', j.id);
    }
  }
}
async function emailQueue(d: D) {
  await processSignupQueue(d);
  // A successful retry can unblock products offered after that message froze.
  for (let i = 0; i < 100; i++) {
    const j = one<{ id: string }>(d,
      "SELECT id FROM alert_queue WHERE status='queued' AND due_at<=? ORDER BY due_at,kind='confirmation' DESC,rowid LIMIT 1", now(d));
    if (!j) break;
    await sendQueuedEmail(d, j.id);
  }
  await adminMail(d);
}
async function telegramQueue(d: D) {
  for (const j of rows<{ id: string }>(d, "SELECT id FROM admin_jobs WHERE status='queued' AND kind='telegram'"))
    await sendQueuedTelegram(d, j.id);
}
export async function runJob(d: D, job: SchedulerJob) {
  const t = now(d);
  switch (job) {
    case 'queue_retry':
      await Promise.all([emailQueue(d), telegramQueue(d)]);
      break;
    case 'new_subscriber_alerts':
      d.db.transaction(() => initialAlerts(d))();
      break;
    case 'snapshot_timeouts':
      for (const f of rows<Finding>(d, lookup + " WHERE f.verification='pending' AND f.snapshot_deadline<=?", t))
        d.db.transaction(() => unverified(d, f, 'timeout'))();
      break;
    case 'suppression_sync':
      await sync(d);
      break;
    case 'daily_digest':
      notify(d, 'Daily review', JSON.stringify(review(d, t - day), null, 2), 'digest:' + Math.floor(t / day));
      break;
    case 'stale':
      stale(d, t);
      break;
    case 'expiry':
      d.db.transaction(() => expiry(d, t))();
      break;
    case 'disk':
      maintainDisk(d);
      break;
    case 'retention':
      run(d, 'DELETE FROM rate_limit WHERE window_start<=?', t - 2 * day);
      run(d, 'DELETE FROM email_budget WHERE window_start<?', t - 2 * day);
      run(d, 'DELETE FROM bot_nonces WHERE expires_at<=?', t);
      run(d, 'DELETE FROM ambiguous_alerts WHERE first_attempt_at<=?', t - 7 * day);
      run(d, 'DELETE FROM flags WHERE created_at<=?', t - 365 * day);
      run(d, 'DELETE FROM code_attempts WHERE window_start<=?', t - day);
      run(d, 'DELETE FROM tokens WHERE expires_at<=?', t);
      run(d, `DELETE FROM alert_queue WHERE (status='sent' AND sent_at<=?)
        OR (status='failed' AND failed_at<=?)`, t - 7 * day, t - 7 * day);
      maintainDisk(d);
      break;
    case 'daily_check':
      if (one(d, "SELECT 1 FROM subscribers WHERE status='confirmed'"))
        run(d, "INSERT OR REPLACE INTO scheduler_state(job,last_completed_at) VALUES ('check_needed',?)", t);
      else run(d, "DELETE FROM scheduler_state WHERE job='check_needed'");
  }
}
export function startScheduler(d: D) {
  recoverAlertQueue(d);
  run(d, "UPDATE admin_jobs SET status='queued' WHERE status='sending' AND kind!='telegram'");
  // The request may already have been accepted. Never send that Telegram job again.
  run(d, "UPDATE admin_jobs SET status='sent-unknown',failed_at=? WHERE status='sending' AND kind='telegram'", now(d));
  const active = new Map<string, Promise<void>>();
  function schedule(job: string, period: number, fn: () => Promise<void>) {
    const t = now(d);
    if (
      active.has(job) ||
      one(
        d,
        'SELECT 1 FROM scheduler_state WHERE job=? AND (last_completed_at>=? OR lease_until>?)',
        job,
        t - (t % period),
        t,
      )
    )
      return;
    const work = fn()
      .then(() => {
        run(d, 'INSERT OR REPLACE INTO scheduler_state(job,last_completed_at) VALUES (?,?)', job, t);
      })
      .catch(() => {
        const previous = one<{ state_json: string; last_started_at: number }>(
          d,
          'SELECT * FROM scheduler_state WHERE job=?',
          job,
        );
        const attempts = previous ? (JSON.parse(previous.state_json).attempts ?? 0) : 0;
        const since = attempts ? previous!.last_started_at : t;
        const delay = ([1, 5, 30][attempts] ?? 60) * 60000;
        run(
          d,
          'INSERT OR REPLACE INTO scheduler_state(job,last_started_at,lease_until,state_json) VALUES (?,?,?,?)',
          job,
          since,
          t + delay,
          JSON.stringify({ attempts: attempts + 1 }),
        );
        if (t - since >= day) notify(d, 'Scheduler failed', job, 'scheduler:' + job + Math.floor(t / day));
      })
      .finally(() => {
        active.delete(job);
      });
    active.set(job, work);
  }
  function tick() {
    // UTC midnight is 09:00 JST. Recover missed intervals on restart.
    for (const job of [
      'daily_check',
      'suppression_sync',
      'daily_digest',
      'expiry',
      'retention',
      'stale',
      'disk',
      'snapshot_timeouts',
      'new_subscriber_alerts',
    ] as const) {
      const period = ['daily_check', 'suppression_sync', 'daily_digest'].includes(job)
        ? day
        : ['snapshot_timeouts', 'new_subscriber_alerts'].includes(job)
          ? 600000
          : hour;
      schedule(job, period, () => runJob(d, job));
    }
    schedule('email', 10000, async () => {
      await active.get('suppression_sync');
      await emailQueue(d);
    });
    schedule('telegram', 10000, () => telegramQueue(d));
  }
  tick();
  const timer = setInterval(tick, 5000);
  return {
    stop: async () => {
      clearInterval(timer);
      await Promise.all(active.values());
    },
  };
}
