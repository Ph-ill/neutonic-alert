import type { HttpClient, Sleep, TelegramPort, TelegramResult } from './ports.js';
export class Telegram implements TelegramPort {
  constructor(private readonly token: string, private readonly chatId: string,
    private readonly http: HttpClient = fetch,
    private readonly sleep: Sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {}
  async sendMessage(publicAlertText: string): Promise<TelegramResult> {
    // Definitive HTTP or API rejections retry. A timeout or lost response may
    // already have been accepted, so that attempt is not repeated.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const response = await this.http(`https://api.telegram.org/bot${this.token}/sendMessage`, {
          method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: this.chatId, text: publicAlertText })
        });
        let accepted = false;
        try {
          accepted = response.ok && (await response.json() as { ok?: boolean }).ok === true;
        } catch {
          return { ok: false, reason: 'sent-unknown', attempts: attempt + 1 };
        }
        if (accepted) return { ok: true };
      } catch {
        return { ok: false, reason: 'sent-unknown', attempts: attempt + 1 };
      }
      if (attempt < 3) await this.sleep(1000 * 2 ** attempt);
    }
    return { ok: false, reason: 'delivery_failed', attempts: 4 };
  }
}
