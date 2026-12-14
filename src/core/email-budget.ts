import type { CoreDependencies as D } from './contracts.js';
import { day, now, one, run } from './shared.js';

export function releaseAlertEmail(d: D, id: string) {
  run(d, 'DELETE FROM email_budget WHERE job_key=?', 'alert_queue:' + id);
}

export function reserveEmail(d: D, table: 'alert_queue' | 'admin_jobs', id: string, reserveConfirmation?: () => boolean) {
  return d.db.transaction(() => {
    const t = now(d), start = t - (t % day), job = table + ':' + id;
    if (one(d, 'SELECT 1 FROM email_budget WHERE window_start=? AND job_key=?', start, job)) return true;
    // Resend keeps an idempotency key for 24 hours. Replaying a possibly accepted
    // send must not take a second day's slot or wait for fresh capacity.
    const attempted = one<{ first_attempt_at: number | null }>(d, `SELECT first_attempt_at FROM ${table} WHERE id=?`, id);
    if (attempted?.first_attempt_at != null && t - attempted.first_attempt_at < day &&
      one(d, 'SELECT 1 FROM email_budget WHERE job_key=?', job)) return true;
    const used = one<{ count: number }>(d, 'SELECT count(*) AS count FROM email_budget WHERE window_start=?', start)!.count;
    if (used >= d.config.resendDailyLimit) {
      // No provider attempt: retain the job without incrementing attempts or
      // starting the delivery-failure/idempotency clock.
      run(d, `UPDATE ${table} SET due_at=?,last_error_code='provider_capacity' WHERE id=?`, start + day, id);
      return false;
    }
    // Charge confirmation limits only alongside a new provider reservation.
    if (reserveConfirmation && !reserveConfirmation()) return false;
    run(d, 'INSERT INTO email_budget VALUES (?,?)', start, job);
    run(d, `UPDATE ${table} SET last_error_code=NULL WHERE id=?`, id);
    return true;
  })();
}
