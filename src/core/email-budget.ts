import type { CoreDependencies as D } from './contracts.js';
import { day, now, one, run } from './shared.js';

export function reserveEmail(d: D, table: 'alert_queue' | 'admin_jobs', id: string) {
  return d.db.transaction(() => {
    const t = now(d), start = t - t % day, job = table + ':' + id;
    if (one(d, 'SELECT 1 FROM email_budget WHERE window_start=? AND job_key=?', start, job)) return true;
    const used = one<{ count: number }>(d, 'SELECT count(*) AS count FROM email_budget WHERE window_start=?', start)!.count;
    if (used >= d.config.resendDailyLimit) {
      // No provider attempt: retain the job without incrementing attempts or
      // starting the delivery-failure/idempotency clock.
      run(d, `UPDATE ${table} SET due_at=?,last_error_code='provider_capacity' WHERE id=?`, start + day, id);
      return false;
    }
    run(d, 'INSERT INTO email_budget VALUES (?,?)', start, job);
    run(d, `UPDATE ${table} SET last_error_code=NULL WHERE id=?`, id);
    return true;
  })();
}
