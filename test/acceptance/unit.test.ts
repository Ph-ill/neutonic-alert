import { expect, it, vi } from 'vitest';
import { classifyContact } from '../../src/core/signup.js';
import { confirmCode, issueToken } from '../../src/core/confirm.js';
import { day, hmac, hour, one, open } from '../../src/core/shared.js';
import { compareTitles, productKey, verifyContent } from '../../src/core/rules.js';
import { decideProduct } from '../../src/core/decisions.js';
import { authenticateBot } from '../../src/core/bot.js';
import { amazon, check, empty, rakuten, sample, setup, yahoo } from './support.js';
import type { Verification, ProductState } from '../../src/core/contracts.js';
function stock(price = 5000, flavors = ['ピーチ']) {
  const v = verifyContent(sample());
  expect(v.verified).toBe(true);
  v.parsed!.displayedPriceJpy = price;
  v.parsed!.flavors = flavors;
  return v;
}
const advance = (s: ProductState, v: Verification) => decideProduct(s, v, new Date());
const gone: Verification = { outcome: 'delisted', verified: true, parsed: null, failedRules: [] };
it('req 1 signup classification', async () => {
  expect(classifyContact(' A@Example.test ', false)).toEqual({ channel: 'email', normalized: 'a@example.test' });
  for (const n of ['+18005550123', '+819012345678']) {
    expect(classifyContact(n, false)).toEqual({ error: "Phone alerts aren't available yet, please use email." });
    expect(classifyContact(n, true)).toMatchObject({ channel: 'sms' });
  }
  expect(classifyContact('09012345678', true)).toEqual({ error: 'Include your country code, e.g. +81…' });
  for (const x of ['abc', '+44123456789'])
    expect(classifyContact(x, true)).toEqual({ error: 'Enter a valid email or phone number' });
});
it('req 25, 2, 13 tokens', async () => {
  const { d, signup, advance, flush } = setup(),
    token = issueToken(d, 16);
  expect(Buffer.from(token.plaintext, 'base64url')).toHaveLength(16);
  expect(open(d, token.ciphertext)).toBe(token.plaintext);
  expect(token.hmac).toBe(hmac(d, token.plaintext));
  token.ciphertext[14] = 0xff - token.ciphertext[14]!;
  expect(() => open(d, token.ciphertext)).toThrow();
  await signup();
  advance(hour);
  await flush();
  expect(one(d, 'SELECT sent_at,expires_at FROM tokens')).toEqual({
    sent_at: +d.now(),
    expires_at: +d.now() + 2 * day,
  });
});
it('req 3 code attempts', async () => {
  const { d, app, flush, count, advance } = setup();
  d.config.smsEnabled = true;
  d.config.twilio = { accountSid: 'sid', authToken: 'key', from: '+18005550123' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ sid: 'ok' })),
  );
  const contact = '+819011112222';
  const signupSms = () =>
    app.inject({
      method: 'POST',
      url: '/api/signup',
      payload: { contact, turnstileToken: 'test', consent: 'yes' },
    });
  await signupSms();
  await flush();
  expect(one(d, 'SELECT expires_at FROM tokens')).toEqual({ expires_at: +d.now() + 900000 });
  for (let i = 0; i < 5; i++) {
    if (i === 2) {
      await signupSms();
      await flush();
    }
    await confirmCode(d, contact, 'invalid', { ip: '1.2.3.4', now: d.now() });
  }
  expect(count('tokens')).toBe(0);
  advance(hour);
  await signupSms();
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  advance(day);
  await signupSms();
  await flush();
  expect(fetch).toHaveBeenCalledTimes(3);
});
it('req 6 brand and signal rules', async () => {
  expect(check(yahoo, 'Neutonic', 'XNeutonic').verified).toBe(false);
  expect(check(yahoo, 'Neutonic', 'Neutonic-style').verified).toBe(false);
  expect(check(amazon, '在庫あり', '在庫あり 在庫切れ').verified).toBe(false);
  expect(check(amazon, '在庫あり', '').verified).toBe(false);
});
it('req 6, 10 title comparison', async () => {
  expect(compareTitles('【特価】 Ｎｅｕｔｏｎｉｃ １２缶', 'Neutonic 12缶')).toBe(true);
  expect(compareTitles('Other Drink', 'Other Drink')).toBe(false);
  expect(compareTitles('Neutonic', 'Neutonic something very long')).toBe(false);
});
it('req 6 Amazon location', async () => {
  expect(check(amazon, '100-0001', '東京都').verified).toBe(true);
  expect(check(amazon, 'お届け先', 'Deliver to').outcome).toBe('error');
});
it('req 6, 11 block-scoped matching', async () => {
  expect(check(yahoo, '<button', '<button disabled').verified).toBe(false);
  expect(check(amazon).parsed).toMatchObject({ flavors: ['ピーチ'], packCount: 12 });
});
it('req 10 price baseline', async () => {
  const s = advance(empty, stock()).state;
  expect(advance(s, stock(5249)).alert).toBeNull();
  expect(advance(s, stock(5250)).alert).toBe('price');
  expect(advance(s, stock(4750)).alert).toBe('price');
  expect(advance(s, { ...stock(7000), verified: false }).state.verifiedPriceJpy).toBe(5000);
  const change = stock();
  change.parsed!.seller = 'Other';
  expect(advance(s, change).alert).toBeNull();
});
it('req 10 flavors', async () => {
  const s = advance(empty, stock(100, [' A ', 'Ｂ'])).state;
  expect(advance(s, stock(100, ['b', 'a', 'a'])).alert).toBeNull();
  expect(advance(s, stock(100, ['c'])).alert).toBe('flavors');
  const none = advance(s, stock(100, []));
  expect(none.alert).toBeNull();
  expect(advance(none.state, stock(100, ['c'])).alert).toBeNull();
});
it('req 10 diff stale gone', async () => {
  const first = advance(empty, stock());
  expect(first.alert).toBe('restock');
  expect(advance(first.state, stock()).alert).toBeNull();
  for (const outcome of ['not_found', 'blocked', 'error', 'delisted'] as const) {
    let s = first.state;
    for (let i = 0; i < 7; i++) s = advance(s, { ...gone, verified: false, outcome }).state;
    expect(s).toMatchObject({ stale: true, inStock: true });
  }
});
it('req 10 stale clearing', async () => {
  const s = { ...empty, stale: true, inStock: true };
  expect(advance(s, stock()).state.stale).toBe(false);
  const first = advance(s, gone);
  expect(first.state.stale).toBe(true);
  expect(advance(first.state, gone).state).toMatchObject({ inStock: false, stale: false });
});
it('req 16 suppression', async () => {
  const decision = advance({ ...empty, suppressed: true }, stock());
  expect(decision.alert).toBeNull();
  expect(decision.state).toMatchObject({ inStock: true, suppressed: true });
});
it('req 27 bot signatures', async () => {
  const { d, sign } = setup();
  for (const skew of [-300000, 300000]) {
    const a = sign('/api/bot/report', Buffer.from('raw'), 'POST', skew);
    for (const bad of [
      { ...a, bearer: 'bad' },
      { ...a, rawBody: Buffer.from('other') },
      { ...a, path: '/other' },
    ])
      await expect(authenticateBot(d, bad)).rejects.toMatchObject({ statusCode: 401 });
    await authenticateBot(d, a);
    await expect(authenticateBot(d, a)).rejects.toMatchObject({ statusCode: 401 });
  }
  await expect(authenticateBot(d, sign('/status', undefined, 'GET', 301000))).rejects.toMatchObject({
    statusCode: 401,
  });
});
it('req 8, 10 product key', async () => {
  expect(productKey(rakuten, 'Store/Drink')).toBe('rakuten.co.jp:Store/Drink');
  expect(productKey(amazon, 'A')).not.toBe(productKey(yahoo, 'A'));
  expect(productKey(yahoo, 'a')).not.toBe(productKey(yahoo, 'a-2'));
});
it('req 12 weekly cap', async () => {
  const { d, subscribe, make, flush, count, advance } = setup();
  await subscribe();
  for (const n of [5000, 6000, 7000, 8000, 9000]) {
    const s = sample(amazon, { price_jpy: n, evidence_price: '￥' + n });
    s.html = s.html.replace('￥5,000', '￥' + n);
    await make(s).submit();
    await flush();
  }
  expect(count('alert_deliveries')).toBe(3);
  // The two held price changes are one unattempted intent, so the digest keeps the latest.
  expect(count('pending_products')).toBe(1);
  advance(7 * day);
  await flush();
  expect(count('alert_deliveries', "kind='digest'")).toBe(1);
  expect(d.email.messages.filter(m => m.text.includes('9000 JPY'))).toHaveLength(1);
  expect(count('pending_products')).toBe(0);
});
it('req 13, 25 tombstone', async () => {
  const { d, subscribe, app, count, signup, flush } = setup();
  const token = await subscribe();
  await app.inject({ method: 'POST', url: '/u/' + token });
  expect(count('subscribers')).toBe(0);
  expect(one(d, 'SELECT * FROM tombstones')).toEqual({
    contact_hmac: hmac(d, 'a@example.test'),
    deleted_at: +d.now(),
  });
  await signup();
  await flush();
  expect(count('tombstones')).toBe(1);
  expect(count('subscribers', "status='pending'")).toBe(1);
  await subscribe();
  expect(count('tombstones')).toBe(0);
});
