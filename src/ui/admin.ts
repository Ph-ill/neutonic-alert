import type { adminDashboard, adminSnapshot } from '../core/admin.js';
import type { ReportPage } from '../core/contracts.js';
import { escape, page } from './pages.js';

type Dashboard = Awaited<ReturnType<typeof adminDashboard>>;
type Review = {
  id: string;
  product_key: string;
  failed_rules_json: string;
  stale: number;
  flagged: number;
  suppressed: number;
  decision: string;
  verification: string;
  page_json: string;
};
function rules(json: string) {
  const failures: string[] = JSON.parse(json);
  return failures.map(escape).join(', ') || 'None recorded';
}
function review(f: Review) {
  const p: ReportPage = JSON.parse(f.page_json);
  const pending = f.decision === 'undecided' && f.verification === 'unverified';
  const state = [
    f.flagged && 'flagged',
    f.suppressed && 'suppressed',
    f.stale && 'stale',
    pending && 'unverified',
  ].filter(Boolean);
  return `<article>
    <details><summary>${escape(f.product_key.split(':')[0])} <span class="badge">${state.join(', ') || escape(p.outcome)}</span></summary>
    <p>${escape(p.title)} · ${escape(p.seller)}<br>${escape(f.product_key)}</p>
    <p>Failed rules — ${rules(f.failed_rules_json)}</p>
    <pre tabindex="0" aria-label="Finding evidence">${escape(JSON.stringify(p, null, 2))}</pre></details>
    <a href="/admin/snapshots/${encodeURIComponent(f.id)}">View snapshot${pending ? ' / override' : ''}</a>
    <form method="post" action="/admin/actions">
    <input type="hidden" name="key" value="${escape(f.product_key)}">
    <input type="hidden" name="findingId" value="${escape(f.id)}">
    ${pending ? '<button name="action" value="approve">Approve</button><button name="action" value="reject">Reject</button>' : ''}
    ${f.stale ? '<button name="action" value="clear_stale">Clear stale</button>' : ''}
    ${f.suppressed || f.flagged ? '<button name="action" value="clear_suppression">Clear suppression / flag</button>' : ''}
    ${f.flagged && !f.suppressed ? '<button name="action" value="suppress">Suppress</button>' : ''}
    </form></article>`;
}
function records(title: string, data: unknown[], empty: string) {
  return `<section><h2>${title}</h2>${data.length ? `<details><summary>View records (${data.length})</summary><pre tabindex="0" aria-label="${title}">${escape(JSON.stringify(data, null, 2))}</pre></details>` : empty}</section>`;
}
function overrides(log: Dashboard['overrides']) {
  return log
    .slice()
    .reverse()
    .map(
      (entry) => `<details>
    <summary>${new Date(entry.created_at).toISOString()} · ${escape(entry.actor)}</summary>
    <p>Finding ${escape(entry.finding_id)}</p>
    <p>Failed rules — ${rules(entry.failed_rules_json)}</p>
    <p>Subscribers reached — ${entry.subscribers_reached}</p></details>`,
    )
    .join('');
}
export function dashboard(data: Dashboard) {
  return page(
    'Admin',
    `
  <section><h2>Review queue</h2>
  ${(data.review.findings as Review[]).map(review).join('') || 'No findings to review'}</section>
  <section><h2>Override log</h2>${overrides(data.overrides) || 'No overrides yet'}</section>
  <section><h2>Known products</h2>
    <details><summary>${data.known.length} product URL${data.known.length === 1 ? '' : 's'}</summary>
    ${data.known.map((item) => `<p>${escape(item.key)}<br>${escape(item.url)}</p>`).join('')}
    <form method="post" action="/admin/actions">
      <label>Product key<input required name="key"></label>
      <label>Product URL<input required name="url" type="url"></label>
      <button name="action" value="add_known_product">Add product</button>
    </form></details>
  </section>
  ${data.failures.length ? records('Failed jobs', data.failures, '') : ''}
  ${data.review.searches.length ? records('Search issues', data.review.searches, '') : ''}`,
    'admin',
  );
}
export function snapshot(data: Awaited<ReturnType<typeof adminSnapshot>>, id: string) {
  const warning = rules(data.warning!.failed_rules_json);
  // adminSnapshot has already escaped the raw HTML for a text context.
  return page(
    'Snapshot',
    `<section>
    <a href="/admin">Review queue</a>
    <p>Failed rules — ${warning}</p>
    <pre tabindex="0" aria-label="Snapshot HTML">${data.message}</pre>
    <button type="button" id="show-warning">Override…</button></section>
    <dialog aria-labelledby="warning">
      <h2 id="warning">Override warning</h2>
      <p>This finding failed these rules</p><p>${warning}</p>
      <form method="post" action="/admin/actions">
        <input type="hidden" name="findingId" value="${escape(id)}">
        <label>Type OVERRIDE to confirm<input autofocus name="confirmation" pattern="OVERRIDE" required autocomplete="off"></label>
        <button name="action" value="override">Override and alert</button>
        <button type="button" class="light" id="cancel">Cancel</button>
      </form>
    </dialog>`,
    'admin snapshot',
  );
}
