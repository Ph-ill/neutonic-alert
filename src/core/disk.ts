import { rmSync } from 'node:fs';
import type { CoreDependencies as D } from './contracts.js';
import { day, notify, now, one, rows, run } from './shared.js';
export const diskCap = 12 * 1024 ** 3;
export function maintainDisk(d: D, incoming = 0, cap = diskCap) {
  const t = now(d);
  const files = rows<{ path: string; bytes: number; held: number; decision: string; uploaded_at: number }>(
    d,
    'SELECT path,bytes,held,decision,uploaded_at FROM snapshots JOIN findings ON finding_id=id WHERE pruned_at IS NULL ORDER BY uploaded_at',
  );
  let total = files.reduce((sum, f) => sum + f.bytes, 0),
    held = files.reduce((sum, f) => sum + f.bytes * f.held, 0);
  let lost = 0;
  for (const f of files) {
    if (f.held) {
      if (held <= cap) continue;
      held -= f.bytes;
      lost++;
    } else if (
      f.decision === 'undecided' ||
      t - f.uploaded_at <= 30 * day ||
      (total + incoming <= cap && t - f.uploaded_at < 90 * day)
    )
      continue;
    rmSync(f.path, { force: true });
    run(d, 'UPDATE snapshots SET pruned_at=? WHERE path=?', t, f.path);
    total -= f.bytes;
  }
  if (lost) notify(d, 'Held snapshots pruned', String(lost));
  const fits = total + incoming <= cap;
  if (total + (fits ? incoming : 0) >= cap * 0.8) {
    if (!one(d, "SELECT 1 FROM scheduler_state WHERE job='disk_warning'")) {
      notify(d, 'Snapshot storage at 80%', 'Check disk capacity');
      run(d, "INSERT INTO scheduler_state(job) VALUES ('disk_warning')");
    }
  } else run(d, "DELETE FROM scheduler_state WHERE job='disk_warning'");
  return fits;
}
