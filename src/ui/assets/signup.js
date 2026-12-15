/* global document, window, FormData, setTimeout */
const form = document.querySelector('form[action="/api/signup"]');
const notice = document.querySelector('#verification');
const hasToken = () => Boolean(new FormData(form).get('turnstileToken'));

form.addEventListener('submit', (event) => {
  if (hasToken()) {
    notice.hidden = true;
    return;
  }
  event.preventDefault();
  notice.hidden = false;
  form.querySelector('.cf-turnstile').scrollIntoView({ block: 'nearest' });
});

// Cancel the pending submit if the user edits their details while waiting.
form.addEventListener('input', (event) => {
  if (event.target.matches('#contact, [name=consent]')) notice.hidden = true;
});
window.signupVerified = () => {
  // Allow Turnstile to finish populating its response field.
  setTimeout(() => {
    if (notice.hidden || !hasToken()) return;
    notice.hidden = true;
    form.requestSubmit();
  }, 0);
};
