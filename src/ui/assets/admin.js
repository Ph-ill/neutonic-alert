/* global document, location, FormData, fetch */
const dialog = document.querySelector('dialog');
document.querySelector('#show-warning')?.addEventListener('click', () => dialog.showModal());
document.querySelector('#cancel')?.addEventListener('click', () => dialog.close());

document.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form, event.submitter);
  if (form.hasAttribute('aria-busy')) return;
  form.setAttribute('aria-busy', 'true');
  const error = form.querySelector('[role=alert]') || document.createElement('p');
  error.setAttribute('role', 'alert');
  form.append(error);
  try {
    const response = await fetch('/admin/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(data)),
    });
    if (response.ok && (await response.json()).message === 'Saved') location.assign('/admin');
    else error.textContent = 'Action refused. Check the evidence, permissions and current finding status.';
  } catch {
    error.textContent = 'Could not verify the result. Reload the queue before retrying.';
  } finally {
    form.removeAttribute('aria-busy');
  }
});
