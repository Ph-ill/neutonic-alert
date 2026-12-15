import { animatedEye, eye, eyeDefs } from './eye.js';
import type { Config } from '../config.js';
import type { ReportPage } from '../core/contracts.js';

export function escape(value: unknown) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// Keep the clay letters decorative. Screen readers get the whole heading once.
function heading(title: string, landing: boolean) {
  let i = 0;
  const letters = title
    .split(' ')
    .map((word) => {
      const glyphs = [...word].map((c) => {
        const letter = escape(c);
        const colour = `c${i++ % 8}`;
        if (landing) return `<b class="${colour}"><span data-letter="${letter}">${letter}</span></b>`;
        return `<b class="${colour}" data-letter="${letter}">${letter}</b>`;
      });
      return '<span>' + glyphs.join('') + '</span>';
    })
    .join(' ');
  return `<h1 aria-label="${escape(title)}"><span aria-hidden="true">${letters}</span></h1>`;
}
const flavours = ['Tropical Ice', 'Strawberry Lemonade', 'Wild Citrus', 'Blue Raspberry', 'Orange Sunrise', 'White Peach'];
function can(name: string, index: number) {
  const arc = `flavour-${index}`;
  const lines = name.split(' ').map((word, row) =>
    `<text transform="translate(0 ${row * 22})"><textPath href="#${arc}" startOffset="50%">${word}</textPath></text>`,
  );
  // Extend the baseline past the viewBox for long words compressed by --fit.
  return `<div class="can can${index}" role="img" aria-label="${name}">${eye}
    <svg class="flavour" viewBox="0 0 100 46" aria-hidden="true">
      <defs><path id="${arc}" d="M-30 13 Q50 29 130 13"/></defs>
      ${lines.join('')}
    </svg></div>`;
}
const cans = `<div class="cans">${flavours.map(can).join('')}</div>`;
export function page(title: string, body: string, style = '', displayCans = false) {
  const slow = style.includes('slow');
  const panelEye = slow ? animatedEye : style.includes('success') ? eye : '';
  const isLanding = style.includes('landing');
  const movingEye = slow || isLanding;
  const admin = style.includes('admin');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<title>${escape(title)} | Neutonic Japan</title>
<link rel="icon" type="image/x-icon" href="/favicon.ico">
<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png">
<link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png">
<link rel="preload" as="font" type="font/woff2" href="/assets/fredoka-latin-700-normal.woff2" crossorigin>
<link rel="stylesheet" href="/assets/shop.css?v=${isLanding ? 5 : 4}">
${movingEye ? `<script defer src="/assets/motion.js?v=${isLanding ? 4 : 3}"></script>` : ''}
${admin ? '<script defer src="/assets/admin.js"></script>' : ''}
</head><body class="${style}">
${displayCans || panelEye || movingEye ? eyeDefs : ''}
<main><div class="panel">${panelEye}${heading(title, isLanding)}
${admin ? '<noscript><p>Review actions require the admin script. Enable JavaScript and reload this page.</p></noscript>' : ''}
${body}</div>${displayCans ? cans : ''}</main>
<footer>${
    admin
      ? 'Admin only'
      : `<nav><a href="/unsubscribe">Unsubscribe</a> | <a href="/privacy">Privacy</a></nav>
<span>pootonic™</span>`
  }</footer></body></html>`;
}

const home = '<a class="button" href="/">Back to Home</a>';
const mascot = (name: string) => `<i class="mascot ${name}" aria-hidden="true"></i>`;
const submit = (label: string, extra = '') => `<form method="post"><button>${label}</button>${extra}</form>`;

export function landing(config: Config, error = '', contact = '') {
  const sms = config.smsEnabled;
  return page(
    'Neutonic is back in Japan?',
    `
  <form action="/api/signup" method="post">
    <div class="contact-heading">${animatedEye}<div><span>Stock alerts</span>
    <label for="contact">${sms ? 'Email or phone number' : 'Email address'}</label></div></div>
    <input id="contact" name="contact" required maxlength="254" placeholder="you@example.com"
      ${sms ? 'autocomplete="username"' : 'autocomplete="email" inputmode="email"'} autocapitalize="none" spellcheck="false"
      value="${escape(contact)}" ${error ? 'aria-invalid="true" aria-describedby="problem" autofocus' : ''}>
    ${error ? `<p role="alert" id="problem">${escape(error)}</p>` : ''}
    ${
      sms
        ? `<label class="consent"><input type="checkbox" name="consent" value="yes">I agree to optional Neutonic stock texts (up to 3 per week). Message and data rates may apply. Reply STOP to cancel or HELP for help.</label>
    <a href="/terms">SMS terms</a>`
        : ''
    }
    <div class="cf-turnstile" data-sitekey="${escape(config.turnstileSiteKey)}" data-appearance="interaction-only" data-response-field-name="turnstileToken" data-callback="signupVerified"></div>
    <p hidden role="alert" id="verification">Please complete verification. If it doesn’t load, reload the page.</p>
    <noscript>Enable JavaScript for verification.</noscript>
    <button>Notify me</button>
  </form><script src="/assets/signup.js"></script><script async defer src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>`,
    'landing' + (error ? ' error' : '') + (sms ? ' sms' : ''),
    !error && !sms,
  );
}

export function inbox(phone?: string) {
  if (!phone)
    return page(
      'Check your inbox',
      `<p>If we can send you alerts,<br>a confirmation link is on its way.</p>${mascot('mail')}`,
      'inbox success',
      true,
    );
  return page(
    'Enter code',
    `<p>If eligible, you’ll receive a text. Your code lasts 15 minutes.</p>
    <form action="/api/confirm-code" method="post">
    <input type="hidden" name="contact" value="${escape(phone)}">
    <label for="code">6-digit code</label>
    <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
    <button>Confirm my alerts</button></form>`,
    'code',
  );
}

export const confirm = () =>
  page(
    'One more step',
    `<p>Tap the button to start your<br> Neutonic stock alerts.</p>${submit('Confirm my alerts')}`,
    'confirm',
  );
export const confirmed = (sms = false) =>
  page(
    'You’re in!',
    `<p>If your ${sms ? 'code' : 'link'} is valid, we’ll ${sms ? 'text' : 'email'} you when Neutonic shows up at a Japanese retailer.</p>${mascot('happy')}`,
    'success',
  );
export const unsubscribe = () =>
  page(
    'Unsubscribe?',
    `<p>Stop getting Neutonic stock alerts?</p>${submit('Unsubscribe', '<a href="/" class="button light">Keep alerts</a>')}`,
    'leave',
  );
export const unsubscribed = () =>
  page(
    'Unsubscribe request',
    `<p>If your link was valid, we stopped your alerts and deleted your contact details.</p>${mascot('wave')}`,
    'leave success',
  );
export const instructions = () =>
  page(
    'Unsubscribe',
    `<p>Every Neutonic Japan Alert email has an Unsubscribe link at the bottom. Click it, then press Unsubscribe on the page that opens. We'll stop your alerts and delete your email address straight away.</p><p>Can't find one? Search your inbox for "Neutonic Japan Alert".</p>${home}`,
    'leave',
  );
export function flag(product?: { retailer: string; page_json: string }) {
  const item: ReportPage | undefined = product && JSON.parse(product.page_json);
  return page(
    'Was this alert wrong?',
    `${
      item
        ? `<div class="item">${escape(product?.retailer)}<br>${escape(item.title)}
    ${item.price_jpy ? '<br>¥' + item.price_jpy.toLocaleString('en-US') : ''}</div>`
        : ''
    }
    <p>Tell us this alert was wrong</p>${submit('Report this alert')}`,
    'flag',
  );
}
export const thanks = () =>
  page(
    'Thanks!',
    `<p>If your link was valid, we received your report and will check this alert.</p>${mascot('thumb')}`,
    'success',
  );
export const problem = (code: number) =>
  code === 429
    ? page(
        'Whoa, slow down!',
        `<strong>429</strong><span class="tab">Error</span><p>Too many tries.<br>Please wait a bit and try again.</p>${mascot('dizzy')}`,
        'error slow',
      )
    : page(
        String(code),
        `<p>${code === 403 ? 'Access denied.' : code === 404 ? 'Page not found.' : 'Request failed. Please try again.'}</p>${home}`,
        'error',
      );
export const privacy = () =>
  page(
    'Privacy',
    `<p>We store your encrypted email or phone number to send stock alerts. We don’t sell or share your details for marketing. Delivery providers process messages for us.</p>
<p>Unsubscribe from any alert. We delete your contact and keep a keyed hash and date while the service runs, unless you sign up again and confirm.</p>
<p>Deleted contacts may stay in encrypted backups for up to 8 weeks. We keep IP rate-limit records for 48 hours.</p>
<p>Text messaging originator opt-in data and consent will not be shared with any third parties.</p>${home}`,
    'notice',
  );
export const terms = () =>
  page(
    'SMS terms',
    `<p>Text alerts are optional.<br>Up to 3 stock alerts per 7 days.<br>Message and data rates may apply.<br>Reply STOP to stop text alerts.</p>${home}`,
    'notice terms',
    true,
  );
