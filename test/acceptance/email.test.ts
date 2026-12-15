import { load } from 'cheerio';
import { expect, it } from 'vitest';
import type { EmailMessage } from '../../src/adapters/ports.js';
import { notify, one, site } from '../../src/core/shared.js';
import { subscriberHtml } from '../../src/ui/email.js';
import { alerts, override } from './delivery-support.js';
import { amazon, sample, setup, yahoo } from './support.js';

const footer = (token: string, address = '') =>
  `Unsubscribe: ${site}/u/${token}\nReplying won't unsubscribe you. Use the Unsubscribe link above.\n${address}\npootonic™`;

function check(message: EmailMessage) {
  const $ = load(message.html);
  expect($('html').attr('lang')).toBe('en');
  expect($('body').hasClass('body')).toBe(true);
  const css = $('style').text();
  expect(css).toContain('u + .body .ink{background-image:linear-gradient(#391b10,#391b10)');
  expect(css).toContain('background-clip:text');
  expect(css).toContain('u + .body .secondary .ink{background-image:linear-gradient(#75245d,#75245d)');
  expect(css).toContain('u + .body .gs{background:#000;mix-blend-mode:screen}');
  expect(css).toContain('u + .body .gf{background:#000;mix-blend-mode:difference}');
  expect($('.shop').css('background-image')).toBe('linear-gradient(#ffb6bd,#ffb6bd)');
  expect($('.panel > div > .ink').first().text()).toBe('JAPAN ALERT');
  $('h1, h2, .secondary').each((_, element) => {
    expect($(element).children('.ink').text()).toBe($(element).text());
  });
  $('.card').each((_, element) => {
    expect($(element).css('background-image')).toBe('linear-gradient(#fff5e5,#fff5e5)');
  });
  expect($('title').text()).toBe(message.subject);
  expect($('img').attr('src')).toBe(site + '/assets/email-logo.png');
  expect($('img').attr('alt')).toBe('Neutonic Japan Alert');
  const wordmark = $('img').eq(1);
  expect(wordmark.attr()).toMatchObject({
    src: site + '/assets/email-wordmark.png', alt: 'NEUTONIC', width: '340', height: '75',
  });
  expect(wordmark.css('display')).toBe('block');
  expect(wordmark.css('max-width')).toBe('100%');
  expect(wordmark.css('height')).toBe('auto');
  $('.panel, .card').each((_, element) => {
    expect($(element).css('border-bottom')).toMatch(/^[4-6]px solid #/);
  });
  expect($('svg,script')).toHaveLength(0);
  expect($('a').map((_, a) => $(a).attr('href')).get()).toEqual(message.text.match(/https:\/\/\S+/g) ?? []);
  if (message.unsubscribeUrl) {
    const buttons = $('td > a').parent();
    expect(buttons).toHaveLength($('.card').length || 1);
    buttons.each((_, button) => {
      expect($(button).find('a > .gs > .gf').text()).toBe($(button).find('a').text());
      expect($(button).attr('bgcolor')).toBe('#166c9c');
      expect($(button).css('background-image')).toContain('linear-gradient');
      expect($(button).css('border-bottom')).toBe('5px solid #153e64');
    });
    expect($('a').last().attr('href')).toBe(message.unsubscribeUrl);
    expect($('a').last().text()).toBe('Unsubscribe');
    expect($('.panel > div > .ink').last().text()).toContain("Replying won't unsubscribe you. Use the Unsubscribe link above.");
    expect($('body').text()).toContain('pootonic™');
  }
  return $;
}

it.each([
  ['email-logo.png', 192, 192],
  ['email-wordmark.png', 1025, 227],
] as const)('serves %s as PNG', async (name, width, height) => {
  const res = await setup().app.inject('/assets/' + name);
  expect(res.headers['content-type']).toBe('image/png');
  expect(res.rawPayload.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect([16, 20].map(offset => res.rawPayload.readUInt32BE(offset))).toEqual([width, height]);
});

it('freezes both confirmation parts and the key across retries', async () => {
  const h = setup();
  const address = 'Box <42> & Co';
  h.d.config.postalAddress = address;
  const calls: EmailMessage[] = [];
  h.d.email.send = async m => {
    calls.push(m);
    if (calls.length === 1) throw Error('timeout');
    return 'ok';
  };
  await h.signup();
  await h.flush();
  h.d.config.postalAddress = 'changed';
  h.advance(60000);
  await h.flush();
  const first = calls[0]!;
  expect(calls).toEqual([first, first]);
  const link = first.text.split('\n')[1]!;
  expect(link.startsWith(site + '/c/')).toBe(true);
  expect(first.subject).toBe('Confirm my alerts');
  expect(first.text).toBe('Confirm my alerts\n' + link + '\n' + footer(first.unsubscribeUrl!.split('/').pop()!, address));
  const $ = check(first);
  expect($('a').first().text()).toBe(first.subject);
  expect($('body').text()).toContain(address);
});

it.each(['alert', 'digest', 'new_subscriber'] as const)('renders the public fields and links for %s', async kind => {
  const h = setup();
  const catalog = kind === 'new_subscriber';
  const token = catalog ? '' : await h.subscribe();
  const id = await h.make().submit();
  const items = [[amazon, 'https://www.amazon.co.jp/dp/B0GC7DPQYF', id]];
  if (kind === 'digest')
    items.push([yahoo, 'https://store.shopping.yahoo.co.jp/shop/drink.html', await h.make(sample(yahoo)).submit()]);
  const personal = catalog ? await h.subscribe() : token;
  if (catalog) await h.job('new_subscriber_alerts');
  await h.flush();
  expect(h.count('alert_deliveries', `kind='${kind}'`)).toBe(1);
  const message = alerts(h)[0]!;
  const body = items.map(([retailer, url, finding]) =>
    `Neutonic\n${retailer}\n${url}\nピーチ\n5000 JPY\n12 cans\nReport wrong alert: ${site}/f/${personal}/${finding}`);
  expect(message.text).toBe(body.join('\n\n') + '\n' + footer(personal));
  const $ = check(message);
  expect($('.card')).toHaveLength(items.length);
  items.forEach(([retailer], i) => {
    const card = $('.card').eq(i);
    for (const field of [retailer, 'ピーチ', '5000 JPY', '12 cans']) expect(card.find('.ink').text()).toContain(field);
    expect(card.find('a').map((_, a) => $(a).text()).get()).toEqual(['View product', 'Report wrong alert']);
  });
});

it('labels overrides in both parts', async () => {
  const h = setup();
  await h.subscribe();
  await override(h);
  await h.flush();
  const alert = alerts(h)[0]!;
  expect(alert.text.startsWith('Neutonic (manually verified)\n')).toBe(true);
  expect(check(alert)('h2').text()).toBe('Neutonic (manually verified)');
});

it('keeps all admin text, including JSON and markup, inert', async () => {
  const h = setup();
  const kinds = ['Daily review', 'Search blocked', 'Confirmation limit', 'Alert rejected', 'Held snapshots pruned',
    'Snapshot storage at 80%', 'Layout change?', 'Scheduler failed', 'No verified report'];
  const text = JSON.stringify({ findings: ['</div><script>alert(1)</script>', 'A & B'] }, null, 2);
  for (const kind of kinds) notify(h.d, kind, text, kind);
  await h.flush();
  for (const subject of kinds) {
    const m = h.d.email.messages.find(m => m.subject === subject)!;
    expect(m).toMatchObject({ text, unsubscribeUrl: null, idempotencyKey: subject });
    const $ = check(m);
    expect($('h1').text()).toBe(subject);
    expect($('.card > .ink').text()).toBe(text);
  }
});

it('escapes product fields and links only HTTPS destinations', () => {
  const url = 'https://example.test/?x="&y=2';
  const $ = load(subscriberHtml([{ name: 'Neutonic', retailer: '<b>shop</b>', flavours: '<script>bad</script>',
    price: '5000 JPY', pack: '12 cans', url, report: 'javascript:bad' }], 'http://example.test', ''));
  expect($('script,b')).toHaveLength(0);
  expect($('.card').text()).toContain('<b>shop</b>');
  expect($('.card').text()).toContain('<script>bad</script>');
  expect($('a')).toHaveLength(1);
  expect($('a').attr('href')).toBe(url);
});

it('stores the admin HTML on first attempt and replays the complete request', async () => {
  const h = setup();
  const calls: EmailMessage[] = [];
  h.d.email.send = async m => {
    calls.push(m);
    if (calls.length === 1) throw Error('timeout');
    return 'ok';
  };
  notify(h.d, 'Search blocked', amazon, 'blocked');
  await h.flush();
  const saved = one<{ message_text: string }>(h.d, "SELECT message_text FROM admin_jobs WHERE id='blocked'");
  expect(saved!.message_text).toBe(calls[0]!.html);
  h.advance(60000);
  await h.flush();
  expect(calls).toEqual([calls[0], calls[0]]);
});
