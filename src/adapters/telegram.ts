import type { HttpClient, Sleep, TelegramPort, TelegramResult } from './ports.js';
export class Telegram implements TelegramPort {
  constructor(private readonly token: string, private readonly chatId: string,
    private readonly http: HttpClient = fetch,
    private readonly sleep: Sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {}
  async sendMessage(publicAlertText: string): Promise<TelegramResult> {
    // Initial attempt + three retries. Return a digest-ready failure, never throw provider errors.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const response = await this.http(`https://api.telegram.org/bot${this.token}/sendMessage`, {
          method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: this.chatId, text: publicAlertText })
        });
        if (response.ok && (await response.json() as { ok?: boolean }).ok === true) return { ok: true };
      } catch { /* Network/timeout errors are retried without logging the token URL. */ }
      if (attempt < 3) await this.sleep(1000 * 2 ** attempt);
    }
    return { ok: false, reason: 'delivery_failed', attempts: 4 };
  }
}
