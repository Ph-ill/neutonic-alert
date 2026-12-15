import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { load } from 'cheerio';
import { expect, it, vi } from 'vitest';
import { sample, setup } from './support.js';

const headers = { accept: 'text/html' };
const footer = 'pootonic™';
function client() {
  const h = setup();
  async function visit(
    url: string,
    expected: string,
    status = 200,
    payload?: Record<string, string>,
    extra = {},
  ) {
    const res = await h.app.inject({
      url,
      headers: { ...headers, ...extra },
      ...(payload ? { method: 'POST' as const, payload } : {}),
    });
    expect(res.statusCode).toBe(status);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.body).toContain(expected);
    if (!url.startsWith('/admin')) expect(res.body).toContain(footer);
    return res.body;
  }
  async function signupPage(data: Record<string, string>, location: string, expected: string, status = 200) {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/signup',
      headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(data).toString(),
    });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(location);
    expect(res.headers['cache-control']).toBe('no-store');
    const cookie = String(res.headers['set-cookie'] ?? '');
    if (location === '/inbox') expect(cookie).toBe('');
    else {
      expect(cookie).toContain('HttpOnly; Secure; SameSite=Lax');
      expect(cookie).not.toContain(data.contact);
    }
    return visit(location, expected, status, undefined, { cookie: cookie.split(';')[0] });
  }
  return { ...h, visit, signupPage };
}
async function adminFixture(h: ReturnType<typeof client>) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  vi.stubGlobal('fetch', async () =>
    Response.json({ keys: [{ kid: 'fixture', ...publicKey.export({ format: 'jwk' }) }] }),
  );
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const data =
    encode({ alg: 'RS256', kid: 'fixture' }) +
    '.' +
    encode({
      iss: 'https://' + h.d.config.accessTeamDomain,
      sub: 'phill',
      email: h.d.config.adminEmail,
      aud: h.d.config.accessAudience,
      exp: +h.d.now() / 1000 + 3600,
    });
  const auth = {
    'cf-access-jwt-assertion':
      data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url'),
  };
  const broken = sample(undefined, { title: 'Neutonic variety pack 12 cans' });
  broken.html =
    broken.html.replace('corePrice_desktop', 'newSelector') + '<!-- <script>alert(1)</script> -->';
  const id = await h.make(broken).submit();
  return { auth, id };
}

it.each([
  ['/', 'Notify me'],
  ['/privacy', '8 weeks'],
  ['/terms', 'Reply STOP'],
  ['/unsubscribe', 'Every Neutonic Japan Alert email has an Unsubscribe link at the bottom'],
  ['/c/test', 'Confirm my alerts'],
  ['/u/test', 'Keep alerts'],
  ['/f/test/item', 'Report this alert'],
])('renders %s with notices and private headers', async (url, content) => {
  await client().visit(url, content);
});
it('redirects GET signup to the landing page', async () => {
  const res = await setup().app.inject({ url: '/api/signup' });
  expect(res.statusCode).toBe(303);
  expect(res.headers.location).toBe('/');
});

it('restores the contact once after failed verification and ignores expired or invalid cookies', async () => {
  const h = client();
  h.d.turnstile.valid = false;
  const res = await h.app.inject({
    method: 'POST', url: '/api/signup', headers, payload: { contact: 'a@example.test' },
  });
  expect(res.statusCode).toBe(303);
  expect(res.headers.location).toBe('/');
  const cookie = String(res.headers['set-cookie']).split(';')[0]!;
  const read = (value: string) => h.app.inject({ url: '/', headers: { cookie: value } });
  const page = await read(cookie);
  expect(page.body).toContain('Verification failed');
  expect(page.body).toContain('value="a@example.test"');
  expect(page.headers['set-cookie']).toContain('Max-Age=0');
  expect((await read(cookie + 'xxxx')).body).not.toContain('a@example.test');
  h.advance(61000);
  expect((await read(cookie)).body).not.toContain('a@example.test');
});

it('uses Turnstile before validation, escapes errors and rate limits HTML', async () => {
  const { visit, d, signupPage } = client();
  expect(await visit('/', 'test-public-site-key')).not.toContain(d.config.turnstileSecretKey);
  const data = { contact: '"><script>alert(1)</script>', turnstileToken: 'test' };
  d.turnstile.valid = false;
  const body = await signupPage(data, '/', 'Verification failed');
  expect(body).toContain('value="&quot;&gt;&lt;script&gt;');
  expect(d.turnstile.calls[0]?.token).toBe('test');
  d.turnstile.valid = true;
  for (let i = 0; i < 4; i++)
    expect(await signupPage(data, '/', 'Enter a valid email')).not.toContain(data.contact);
  await signupPage(data, '/', 'Too many tries', 429);
});
it('gives identical HTML for all signup states and retains the default JSON', async () => {
  const h = client();
  const signup = () => h.signupPage({ contact: 'a@example.test' }, '/inbox', 'Check your inbox');
  const first = await signup();
  await h.flush();
  expect(await signup()).toBe(first);
  const path = new URL(h.d.email.messages[0]!.text.split('\n')[1]!).pathname;
  expect((await h.app.inject({ url: path })).json().message).toBe('Confirm my alerts');
  expect(await h.visit(path, 'You’re in!', 200, {})).toBe(await h.visit('/c/bad', 'You’re in!', 200, {}));
  expect(await signup()).toBe(first);
  expect(h.count('subscribers', "status='confirmed'")).toBe(1);
});
it('shows SMS consent and enter-code only for enabled phone signups', async () => {
  const { d, visit, signupPage } = client();
  expect(await visit('/', 'Email address')).not.toContain('SMS terms');
  d.config.smsEnabled = true;
  await visit('/', 'SMS terms');
  const contact = '+18005550123';
  await signupPage({ contact }, '/', 'agree to SMS');
  const code = await signupPage({ contact, consent: 'yes' }, '/enter-code', '6-digit code');
  expect(code).toContain(`value="${contact}"`);
  await visit('/api/confirm-code', 'If your code is valid', 200, { contact, code: '123456' });
});
it('hides the product card for a pending subscriber', async () => {
  const h = client();
  await h.signup();
  await h.flush();
  const token = h.d.email.messages[0]!.unsubscribeUrl!.split('/').pop()!;
  const id = await h.make().submit();
  expect(await h.visit('/f/' + token + '/' + id, 'Report this alert')).not.toContain('class="item"');
});
it('renders Japanese evidence, reports a finding, then unsubscribes only on POST', async () => {
  const h = client();
  const token = await h.subscribe();
  const id = await h.make(sample(undefined, { title: 'ニュートニック バラエティパック 12缶' })).submit();
  const url = '/f/' + token + '/' + id;
  await h.visit(url, 'ニュートニック バラエティパック 12缶');
  expect(h.count('flags')).toBe(0);
  const report = 'If your link was valid, we received your report';
  const invalid = '/f/invalid/' + id;
  const generic = await h.visit(invalid, 'Report this alert');
  expect(generic).not.toContain('class="item"');
  expect(await h.visit(invalid, report, 200, {})).toBe(await h.visit(url, report, 200, {}));
  expect(h.count('flags')).toBe(1);
  await h.visit('/u/' + token, 'Stop getting');
  expect(h.count('subscribers')).toBe(1);
  const leave = 'If your link was valid, we stopped your alerts';
  expect(await h.visit('/u/invalid', leave, 200, {})).toBe(await h.visit('/u/' + token, leave, 200, {}));
  expect(await h.visit(url, 'Report this alert')).toBe(generic);
  expect(h.count('subscribers')).toBe(0);
});
it('guards HTML review and exposes escaped snapshots before override', async () => {
  const h = client();
  const { auth, id } = await adminFixture(h);
  await h.visit('/admin', 'Access denied', 403);
  const notice = '<noscript><p>Review actions require the admin script.';
  expect(await h.visit('/admin', 'Review queue', 200, undefined, auth)).toContain(notice);
  const url = '/admin/snapshots/' + id;
  await h.visit(url, 'Access denied', 403);
  const body = await h.visit(url, 'Type OVERRIDE', 200, undefined, auth);
  expect(body).toContain(notice);
  expect(body).toContain('&lt;script&gt;');
  expect(body).not.toContain('<script>alert');
});
it('rejects form-encoded admin actions even with valid access', async () => {
  const h = client();
  const { auth, id } = await adminFixture(h);
  const res = await h.app.inject({
    method: 'POST',
    url: '/admin/actions',
    headers: { ...headers, ...auth, 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ action: 'reject', findingId: id }).toString(),
  });
  expect(res.statusCode).toBe(415);
  expect(res.headers['content-type']).toContain('application/json');
  expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(res.headers['x-frame-options']).toBe('DENY');
});
it('serves the eye icons and links them from public and admin pages', async () => {
  const h = client();
  const { auth } = await adminFixture(h);
  for (const url of [
    '/favicon.ico', '/assets/favicon.ico', '/assets/favicon-32.png',
    '/assets/apple-touch-icon.png', '/assets/icon-192.png', '/assets/icon-512.png',
  ]) {
    const res = await h.app.inject(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe(url.endsWith('.ico') ? 'image/x-icon' : 'image/png');
  }
  for (const url of ['/', '/inbox', '/admin']) {
    const res = await h.app.inject({ url, headers: url === '/admin' ? { ...headers, ...auth } : headers });
    expect(res.statusCode).toBe(200);
    const $ = load(res.body);
    expect($('head link[rel="icon"][href="/favicon.ico"]')).toHaveLength(1);
    expect($('head link[rel="icon"][href="/assets/favicon-32.png"]')).toHaveLength(1);
    expect($('head link[rel="apple-touch-icon"][href="/assets/apple-touch-icon.png"]')).toHaveLength(1);
  }
});

it('limits animations to users who allow motion', async () => {
  const css = (await setup().app.inject({ url: '/assets/shop.css' })).body;
  expect(css).toMatch(/prefers-reduced-motion:\s*no-preference/);
  expect(css).toMatch(/prefers-reduced-motion:\s*reduce[^}]*animation:\s*none[^}]*transition:\s*none/);
});

it('leaves API requests JSON by default and when HTML is excluded', async () => {
  const h = client();
  for (const accept of ['*/*', 'application/json', 'text/html;q=0, application/json']) {
    const response = await h.app.inject({
      url: '/api/signup',
      method: 'POST',
      headers: { accept },
      payload: { contact: 'a@example.test' },
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({
      statusCode: 202,
      message: 'If eligible, you will receive a confirmation.',
    });
  }
});

it(
  'checks layout, motion and keyboard controls in Chromium',
  async () => {
    const out = process.env.UI_SHOTS;
    const { chromium } = await import('playwright');
    if (out) await mkdir(out, { recursive: true });
    const browser = await chromium.launch();
    try {
      const native = client();
      native.d.turnstile.valid = false;
      const baseURL = await native.app.listen({ host: '127.0.0.1', port: 0 });
      const plain = await browser.newPage({ baseURL, javaScriptEnabled: false });
      await plain.goto('/');
      await plain.fill('#contact', 'native@example.test');
      await plain.click('button');
      await plain.getByText('Verification failed', { exact: false }).waitFor();
      expect(plain.url()).toBe(baseURL + '/');
      expect(await plain.inputValue('#contact')).toBe('native@example.test');
      await plain.close();

      for (const width of [1280, 360, 430]) {
        const h = client();
        const { auth, id } = await adminFixture(h);
        const baseURL = await h.app.listen({ host: '127.0.0.1', port: 0 });
        const page = await browser.newPage({
          baseURL,
          viewport: { width, height: width === 1280 ? 720 : 640 },
          hasTouch: width < 640,
          reducedMotion: 'reduce',
        });
        await page.route('**/*', (route) => {
          if (
            !route
              .request()
              .url()
              .startsWith(baseURL + '/')
          )
            return route.abort();
          return route.continue({ headers: { ...route.request().headers(), ...auth } });
        });
        await page.route('https://challenges.cloudflare.com/**', (route) => route.fulfill({
          contentType: 'text/javascript',
          body: `
            const widget = document.querySelector('.cf-turnstile');
            const field = document.createElement('input');
            field.type = 'hidden';
            field.name = widget.dataset.responseFieldName;
            widget.append(field);
            widget.addEventListener('verify', () => {
              field.value = 'test';
              window[widget.dataset.callback]();
            });
          `,
        }));
        const go = (url: string) => page.goto(url);
        async function shot(name: string) {
          await page.evaluate(() => document.fonts.ready);
          const problems = await page.evaluate(() => {
            const issues: string[] = [];
            if (document.documentElement.scrollWidth > innerWidth) issues.push('overflow');
            if (document.getAnimations().length) issues.push('motion');
            for (const eye of document.querySelectorAll('.eye')) {
              if (!eye.getClientRects().length) continue;
              const gaze = eye.querySelector('.gaze')!;
              if (!gaze.getBoundingClientRect().width || getComputedStyle(gaze).transform !== 'none')
                issues.push('eye should be open and centred');
            }
            for (const el of document.querySelectorAll('input,button,a,summary')) {
              const box = el.getBoundingClientRect();
              if (!box.width || el.closest('dialog:not([open])')) continue;
              if (box.width < 44 || box.height < 44 || parseFloat(getComputedStyle(el).fontSize) < 16)
                issues.push(el.outerHTML.slice(0, 80));
            }
            return issues;
          });
          if (out && width !== 430)
            await page.screenshot({
              path: out + '/' + name + '-' + (width === 1280 ? 'desktop' : '360') + '.png',
              fullPage: true,
            });
          expect.soft(problems, name + ' ' + width).toEqual([]);
        }
        async function submit(label: string) {
          await Promise.all([
            page.waitForEvent('load'),
            page.getByRole('button', { name: label, exact: true }).click(),
          ]);
        }
        async function signup(contact: string) {
          await go('/');
          await page.locator('#contact').fill(contact);
          if (h.d.config.smsEnabled) await page.check('[name=consent]');
          await page.locator('.cf-turnstile').dispatchEvent('verify');
          await submit('Notify me');
        }
        await go('/');
        await shot('landing');
        const labels = await page.locator('.can').evaluateAll((cans) =>
          cans.map((can) => {
            const face = can.getBoundingClientRect();
            const eye = can.querySelector('.eye')!.getBoundingClientRect();
            const label = can.querySelector('.flavour')!;
            const style = getComputedStyle(label);
            const lines = [...label.querySelectorAll('text')];
            const boxes = lines.map((line) => line.getBoundingClientRect());
            return {
              name: can.getAttribute('aria-label'),
              words: lines.map((line) => line.textContent),
              curved: lines.every((line) => {
                const count = line.getNumberOfChars();
                const middle = line.getStartPositionOfChar(Math.floor(count / 2)).y;
                return middle > line.getStartPositionOfChar(0).y && middle > line.getEndPositionOfChar(count - 1).y;
              }),
              onFace: boxes.every((box) => box.left >= face.left + face.width * 0.07 &&
                box.right <= face.right - face.width * 0.07 && box.bottom <= face.bottom),
              bare: style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundImage === 'none' &&
                style.boxShadow === 'none' && style.stroke === 'none',
              fill: style.fill,
              shadow: style.textShadow,
              dominant: boxes.some((box) => box.width > eye.width) && boxes.every((box) => box.top >= eye.bottom),
            };
          }),
        );
        expect(await page.locator('.cans').getByRole('img', { name: /.+/ }).count()).toBe(6);
        expect(labels).toHaveLength(6);
        for (const { name, words, shadow, ...label } of labels) {
          expect(words).toHaveLength(2);
          expect(words.join(' ')).toBe(name);
          expect(label, name!).toEqual({ curved: true, onFace: true, bare: true, dominant: true, fill: 'rgb(255, 255, 255)' });
          // Check the white fill against the bevel colour, before blur over the gradient.
          const rgb = shadow.match(/rgb\((\d+), (\d+), (\d+)\)/);
          expect(rgb).not.toBeNull();
          const luminance = rgb!.slice(1).reduce((sum, value, i) => {
            const c = Number(value) / 255;
            const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            return sum + linear * [0.2126, 0.7152, 0.0722][i]!;
          }, 0);
          expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(3);
        }
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('contact');
        if (width === 360) {
          await page.setViewportSize({ width, height: 320 });
          await page.locator('#contact').fill('a@example.test');
          const rect = await page.locator('#contact').boundingBox();
          expect(rect!.y).toBeGreaterThanOrEqual(0);
          expect(rect!.y + rect!.height).toBeLessThanOrEqual(320);
          await page.setViewportSize({ width, height: 640 });
        }
        await page.locator('#contact').fill('abc');
        await page.getByRole('button', { name: 'Notify me' }).click();
        expect(await page.locator('#verification').isVisible()).toBe(true);
        expect(h.d.turnstile.calls).toHaveLength(0);
        await Promise.all([
          page.waitForEvent('load'),
          page.locator('.cf-turnstile').dispatchEvent('verify'),
        ]);
        expect(page.url()).toBe(baseURL + '/');
        expect(await page.locator('#contact').inputValue()).toBe('abc');
        await page.getByText('Enter a valid email', { exact: false }).waitFor();
        await shot('signup-error');
        await signup('a@example.test');
        await shot('check-inbox');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        expect(await page.locator('.panel > .eye .squint').isVisible()).toBe(true);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await h.flush();
        const mail = h.d.email.messages[0]!;
        await go(new URL(mail.text.split('\n')[1]!).pathname);
        await shot('confirm');
        await submit('Confirm my alerts');
        await shot('confirm-result');
        const leave = new URL(mail.unsubscribeUrl!).pathname;
        await go('/f/' + leave.split('/').pop() + '/' + id);
        await shot('flag');
        await submit('Report this alert');
        await page.getByText('If your link was valid, we received your report').waitFor();
        await shot('flag-result');
        await go(leave);
        await shot('unsubscribe');
        await submit('Unsubscribe');
        await page.getByText('If your link was valid, we stopped your alerts').waitFor();
        await shot('unsubscribed');
        for (const name of ['privacy', 'terms', 'admin', 'unsubscribe']) {
          await go('/' + name);
          await shot(name === 'unsubscribe' ? 'unsubscribe-help' : name);
        }
        await go('/admin/snapshots/' + id);
        await shot('snapshot');
        await page.click('#show-warning');
        await page.keyboard.press('Escape');
        expect(await page.locator('dialog').isVisible()).toBe(false);
        await page.keyboard.press('Enter');
        await page.fill('[name=confirmation]', 'OVERRIDE');
        await shot('admin-override');
        await submit('Override and alert');
        expect(h.count('overrides')).toBe(1);
        h.d.config.smsEnabled = true;
        await go('/');
        await shot('signup-sms');
        await signup('+18005550123');
        await shot('enter-code');
        await page.fill('#code', '123456');
        await submit('Confirm my alerts');
        await shot('code-result');
        h.d.config.smsEnabled = false;
        for (let i = 0; i < 3; i++) await signup('abc');
        await page.getByText('Too many tries.', { exact: false }).waitFor();
        expect(await page.locator('#contact').inputValue()).toBe('abc');
        for (let i = 0; i < 30; i++) await h.app.inject({ url: '/u/test' });
        await go('/u/test');
        await shot('error-429');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const animation = (selector: string) =>
          page.locator(selector).evaluate((el) => getComputedStyle(el).animationName);
        expect(await animation('.slow .gaze')).toBe('glance');
        await go('/');
        expect(await page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0);
        expect(await animation('.contact-heading .blink')).toBe('blink');
        expect(await animation('h1 b >> nth=0')).toBe('ripple');
        expect(await animation('.can0')).toBe('sway');
        const particles = page.locator('.ambient span');
        expect(await particles.count()).toBe(width < 640 ? 6 : 12);
        expect(await particles.evaluateAll((lanes) => lanes.every((el) =>
          el.querySelector('canvas') && getComputedStyle(el).animationIterationCount === 'infinite'
        ))).toBe(true);
        expect(await page.locator('.cans .eye').count()).toBe(6);
        expect(await page.locator('h1 b').first().evaluate((el) => getComputedStyle(el).filter)).toBe('none');
        const blinkState = () => page.locator('.contact-heading .blink')
          .evaluate((el) => getComputedStyle(el).animationPlayState);
        const offscreen = await page.addStyleTag({
          content: '.contact-heading, h1, .cans { transform: translateY(-200vh) }',
        });
        await expect.poll(blinkState).toBe('paused');
        await expect.poll(() => page.locator('h1.paused, .cans.paused').count()).toBe(2);
        await offscreen.evaluate((el) => { el.textContent = ''; });
        await expect.poll(blinkState).toBe('running');
        await page.locator('#contact').focus();
        const pupil = page.locator('.contact-heading .pupil');
        const offsetX = () => pupil.evaluate((el) => {
          const transform = getComputedStyle(el).transform;
          return transform === 'none' ? 0 : new DOMMatrix(transform).e;
        });
        await page.mouse.move(1, 1);
        await expect.poll(offsetX).toBeLessThan(0);
        await page.mouse.move(width - 1, 1);
        await expect.poll(offsetX).toBeGreaterThan(0);
        if (width < 640) {
          await page.touchscreen.tap(5, 5);
          await expect.poll(offsetX).toBeLessThan(0);
          await expect.poll(offsetX).toBe(0);
          // Continuous sway means a can never passes Playwright's stability check.
          for (const selector of ['h1 b', '.contact-heading .eye', '.can0', 'button']) {
            const target = page.locator(selector).first();
            const box = (await target.boundingBox())!;
            await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
            const names = await target.evaluate((el) => getComputedStyle(el).animationName.split(', '));
            expect(names).toContain('squish');
            if (selector === 'h1 b') expect(names).toContain('ripple');
            if (selector === '.can0') expect(names).toContain('sway');
            expect(await page.locator('.burst span').count()).toBe(5);
          }
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect.poll(offsetX).toBe(0);
        await expect.poll(() => page.locator('.confetti, .pressed').count()).toBe(0);
        expect(await animation('.contact-heading .blink')).toBe('none');
        await page.close();
      }
    } finally {
      await browser.close();
    }
  },
  120000,
);
