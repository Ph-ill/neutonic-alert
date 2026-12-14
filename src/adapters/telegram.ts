import type { HttpClient, Sleep, TelegramPort, TelegramResult } from './ports.js';
const connectFailure = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
function causeCode(error: unknown) {
  if (typeof error !== 'object' || !error || !('cause' in error)) return;
  const code = (error as { cause?: { code?: unknown } }).cause?.code;
  return typeof code === 'string' ? code : undefined;
}
export class Telegram implements TelegramPort {
  constructor(private readonly token: string, private readonly chatId: string,
    private readonly http: HttpClient = fetch,
    private readonly sleep: Sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {}
  async sendMessage(publicAlertText: string): Promise<TelegramResult> {
    // HTTP, API, connect, and DNS failures are definitive non-delivery and retry.
    // A timeout, abort, reset, broken pipe, or unreadable 2xx body may already
    // have been accepted, so that attempt is not repeated.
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
          if (response.ok) return { ok: false, reason: 'sent-unknown', attempts: attempt + 1 };
        }
        if (accepted) return { ok: true };
      } catch (error) {
        if (!connectFailure.has(causeCode(error) ?? ''))
          return { ok: false, reason: 'sent-unknown', attempts: attempt + 1 };
      }
      if (attempt < 3) await this.sleep(1000 * 2 ** attempt);
    }
    return { ok: false, reason: 'delivery_failed', attempts: 4 };
  }
}
