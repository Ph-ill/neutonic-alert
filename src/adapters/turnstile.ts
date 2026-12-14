import type { HttpClient, TurnstilePort } from './ports.js';
export class Turnstile implements TurnstilePort {
  constructor(private readonly secret: string, private readonly http: HttpClient = fetch) {}
  async verify(token: string, remoteIp: string): Promise<boolean> {
    try {
      const response = await this.http('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({ secret: this.secret, response: token, remoteip: remoteIp })
      });
      return response.ok && (await response.json() as { success?: boolean }).success === true;
    } catch { return false; }
  }
}
