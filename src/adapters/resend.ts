import { EmailRejected } from './ports.js';
import type { EmailMessage, EmailPort, HttpClient, Suppression } from './ports.js';
export class ResendEmail implements EmailPort {
  constructor(
    private readonly sendToken: string,
    private readonly suppressionToken: string,
    private readonly http: HttpClient = fetch,
  ) {}
  async send(message: EmailMessage): Promise<string> {
    if (message.unsubscribeUrl !== null) {
      const unsubscribe = new URL(message.unsubscribeUrl);
      if (unsubscribe.protocol !== 'https:' || /[<>\r\n]/.test(message.unsubscribeUrl))
        throw new Error('Invalid unsubscribe URL');
    }
    const response = await this.http('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${this.sendToken}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': message.idempotencyKey,
      },
      body: JSON.stringify({
        from: 'Neutonic Japan Alert <alerts@neutonic.coolphill.com>',
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html || undefined,
        headers: !message.unsubscribeUrl
          ? undefined
          : {
              'List-Unsubscribe': `<${message.unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
      }),
    });
    if (response.status >= 400 && response.status < 500)
      throw new EmailRejected(`Resend send failed (${response.status})`);
    if (!response.ok) throw new Error(`Resend send failed (${response.status})`);
    const body = (await response.json()) as { id?: unknown };
    if (typeof body.id !== 'string') throw new Error('Invalid Resend response');
    return body.id;
  }
  async readSuppressions(): Promise<Suppression[]> {
    const all: Suppression[] = [];
    let after: string | undefined;
    do {
      const url = new URL('https://api.resend.com/suppressions');
      url.searchParams.set('limit', '100');
      if (after) url.searchParams.set('after', after);
      const response = await this.http(url, {
        headers: { Authorization: `Bearer ${this.suppressionToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Resend suppression read failed (${response.status})`);
      const page = (await response.json()) as { data: Suppression[]; has_more: boolean };
      if (
        !Array.isArray(page.data) ||
        typeof page.has_more !== 'boolean' ||
        page.data.some((s) => typeof s.id !== 'string' || typeof s.email !== 'string')
      )
        throw new Error('Invalid suppression response');
      all.push(...page.data);
      const next = page.data.at(-1)?.id;
      if (page.has_more && (!next || next === after)) throw new Error('Invalid suppression cursor');
      after = page.has_more ? next : undefined;
    } while (after);
    return all;
  }
}
