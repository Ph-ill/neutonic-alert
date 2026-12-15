import { describe, expect, it, vi } from 'vitest';
import { ResendEmail } from '../src/adapters/resend.js';
import { Telegram } from '../src/adapters/telegram.js';
import { Turnstile } from '../src/adapters/turnstile.js';
import { FakeEmail, FakeTelegram, FakeTurnstile } from '../src/adapters/fakes.js';
import type { EmailMessage, HttpClient } from '../src/adapters/ports.js';
const message: EmailMessage = { to: 'test@example.com', subject: 'ニュートニック バラエティパック 12缶', text: 'Japanese 日本語', html: '<p>日本語</p>', unsubscribeUrl: 'https://neutonic.coolphill.com/u/test', idempotencyKey: 'job-1' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
describe('req 11, 13, 21 Resend', () => {
  it('sends UTF-8 contents with RFC 8058 one-click headers and idempotency key', async () => {
    const http = vi.fn<HttpClient>().mockResolvedValue(json({ id: 'email-1' }));
    expect(await new ResendEmail('send', 'read', http).send(message)).toBe('email-1');
    const [url, init] = http.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer send', 'Idempotency-Key': 'job-1' });
    expect(JSON.parse(init!.body as string)).toMatchObject({ subject: message.subject, text: message.text, html: message.html, headers: { 'List-Unsubscribe': `<${message.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
  });
  it('reads every suppression page with the separate read credential', async () => {
    const first = { id: 'a', email: 'a@example.com', origin: 'bounce', created_at: '2026-12-13' };
    const http = vi.fn<HttpClient>().mockResolvedValueOnce(json({ data: [first], has_more: true })).mockResolvedValueOnce(json({ data: [], has_more: false }));
    expect(await new ResendEmail('send', 'read', http).readSuppressions()).toEqual([first]);
    expect(String(http.mock.calls[1]![0])).toContain('after=a');
    expect(http.mock.calls[0]![1]?.headers).toEqual({ Authorization: 'Bearer read' });
  });
  it('propagates failures without exposing provider response or contact', async () => {
    const http = vi.fn<HttpClient>().mockResolvedValue(json({ error: 'private' }, 429));
    await expect(new ResendEmail('send', 'read', http).send(message)).rejects.toThrow('Resend send failed (429)');
    await expect(new ResendEmail('send', 'read', http).readSuppressions()).rejects.toThrow('suppression read failed (429)');
  });
  it('rejects malformed provider data and non-advancing pagination', async () => {
    const http = vi.fn<HttpClient>().mockResolvedValue(json({}));
    await expect(new ResendEmail('send', 'read', http).send(message)).rejects.toThrow('Invalid Resend');
    http.mockResolvedValue(json({ data: [], has_more: true }));
    await expect(new ResendEmail('send', 'read', http).readSuppressions()).rejects.toThrow('cursor');
  });
  it('rejects unsafe unsubscribe headers before network', async () => {
    const http = vi.fn<HttpClient>();
    await expect(new ResendEmail('s', 'r', http).send({ ...message, unsubscribeUrl: 'http://example.com/u/test' })).rejects.toThrow('Invalid unsubscribe');
    expect(http).not.toHaveBeenCalled();
  });
});
describe('req 11 Telegram provider decision', () => {
  it('uses sendMessage with configured chat and public text only', async () => {
    const http = vi.fn<HttpClient>().mockResolvedValue(json({ ok: true }));
    expect(await new Telegram('token', '-100', http).sendMessage('ニュートニック')).toEqual({ ok: true });
    expect(http.mock.calls[0]![0]).toBe('https://api.telegram.org/bottoken/sendMessage');
    expect(JSON.parse(http.mock.calls[0]![1]!.body as string)).toEqual({ chat_id: '-100', text: 'ニュートニック' });
  });
  it('retries definitive rejections three times with exponential backoff', async () => {
    const http = vi.fn<HttpClient>().mockResolvedValue(json({ ok: false }, 500));
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    expect(await new Telegram('token', '-100', http, sleep).sendMessage('public')).toEqual({ ok: false, reason: 'delivery_failed', attempts: 4 });
    expect(http).toHaveBeenCalledTimes(4); expect(sleep.mock.calls.flat()).toEqual([1000, 2000, 4000]);
  });
  it('does not retry a request whose response was lost', async () => {
    let accepted = 0;
    const http = vi.fn<HttpClient>(async () => { accepted++; throw new Error('response lost'); });
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    expect(await new Telegram('token', '-100', http, sleep).sendMessage('public')).toEqual({ ok: false, reason: 'sent-unknown', attempts: 1 });
    expect(accepted).toBe(1); expect(sleep).not.toHaveBeenCalled();
  });
  it('retries connect and DNS failures with the same backoff', async () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']) {
      const http = vi.fn<HttpClient>().mockRejectedValue(Object.assign(new Error('fetch failed'), { cause: { code } }));
      const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
      expect(await new Telegram('token', '-100', http, sleep).sendMessage('public')).toEqual({ ok: false, reason: 'delivery_failed', attempts: 4 });
      expect(http).toHaveBeenCalledTimes(4);
      expect(sleep.mock.calls.flat()).toEqual([1000, 2000, 4000]);
    }
  });
  it('does not retry timeout, abort, reset, broken pipe, or an unreadable 2xx body', async () => {
    const lost = [
      Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
      Object.assign(new Error('aborted'), { name: 'AbortError' }),
      Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } }),
      Object.assign(new Error('fetch failed'), { cause: { code: 'EPIPE' } }),
    ];
    for (const error of lost) {
      const http = vi.fn<HttpClient>().mockRejectedValue(error);
      const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
      expect(await new Telegram('token', '-100', http, sleep).sendMessage('public')).toEqual({ ok: false, reason: 'sent-unknown', attempts: 1 });
      expect(http).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    }
    const http = vi.fn<HttpClient>().mockResolvedValue(new Response('not-json', { status: 200 }));
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    expect(await new Telegram('token', '-100', http, sleep).sendMessage('public')).toEqual({ ok: false, reason: 'sent-unknown', attempts: 1 });
    expect(http).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
  it('recovers from HTTP and API failures without extra attempts', async () => {
    const http = vi.fn<HttpClient>().mockResolvedValueOnce(json({}, 500)).mockResolvedValueOnce(json({ ok: false })).mockResolvedValueOnce(json({ ok: true }));
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    expect(await new Telegram('token', '-100', http, sleep).sendMessage('public')).toEqual({ ok: true });
    expect(http).toHaveBeenCalledTimes(3);
  });
  it('email can complete while Telegram is still pending', async () => {
    let finish!: (response: Response) => void;
    const telegramHttp = vi.fn<HttpClient>(() => new Promise(resolve => { finish = resolve; }));
    const telegram = new Telegram('token', '-100', telegramHttp).sendMessage('public');
    const emailHttp = vi.fn<HttpClient>().mockResolvedValue(json({ id: 'sent' }));
    expect(await new ResendEmail('s', 'r', emailHttp).send(message)).toBe('sent');
    finish(json({ ok: true })); expect(await telegram).toEqual({ ok: true });
  });
});
describe('req 4, 24 Turnstile', () => {
  it('sends token and IP to fixed verify endpoint without contact', async () => {
    const http = vi.fn<HttpClient>().mockResolvedValue(json({ success: true }));
    expect(await new Turnstile('secret', http).verify('proof', '192.0.2.1')).toBe(true);
    expect(String(http.mock.calls[0]![1]!.body)).toBe('secret=secret&response=proof&remoteip=192.0.2.1');
    expect(http.mock.calls[0]![0]).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
  });
  it('fails closed on HTTP, API, network and malformed responses', async () => {
    for (const response of [json({}, 500), json({ success: false }), json({}), new Response('broken')]) {
      expect(await new Turnstile('secret', vi.fn<HttpClient>().mockResolvedValue(response)).verify('bad', 'ip')).toBe(false);
    }
    expect(await new Turnstile('secret', vi.fn<HttpClient>().mockRejectedValue(new Error('offline'))).verify('bad', 'ip')).toBe(false);
  });
});
it('req 28 default test fetch blocks all real network', () => { expect(() => fetch('https://example.com')).toThrow('Real network forbidden'); });
it('req 11 fake ports record calls and simulate failures without network', async () => {
  const email = new FakeEmail(); const telegram = new FakeTelegram(); const turnstile = new FakeTurnstile();
  await email.send(message); expect(email.messages).toEqual([message]); expect(await email.readSuppressions()).toEqual([]);
  email.failure = new Error('fake'); await expect(email.send(message)).rejects.toThrow('fake');
  expect(await telegram.sendMessage('public')).toEqual({ ok: true }); expect(telegram.messages).toEqual(['public']);
  turnstile.valid = false; expect(await turnstile.verify('token', 'ip')).toBe(false); expect(turnstile.calls).toEqual([{ token: 'token', remoteIp: 'ip' }]);
});
