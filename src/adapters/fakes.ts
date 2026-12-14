import type { EmailMessage, EmailPort, Suppression, TelegramPort, TelegramResult, TurnstilePort } from './ports.js';
export class FakeEmail implements EmailPort {
  messages: EmailMessage[] = []; suppressions: Suppression[] = []; failure?: Error;
  async send(message: EmailMessage): Promise<string> { if (this.failure) throw this.failure; this.messages.push(message); return `fake-${this.messages.length}`; }
  async readSuppressions(): Promise<Suppression[]> { if (this.failure) throw this.failure; return [...this.suppressions]; }
}
export class FakeTelegram implements TelegramPort {
  messages: string[] = []; result: TelegramResult = { ok: true };
  async sendMessage(text: string): Promise<TelegramResult> { this.messages.push(text); return this.result; }
}
export class FakeTurnstile implements TurnstilePort {
  valid = true; calls: { token: string; remoteIp: string }[] = [];
  async verify(token: string, remoteIp: string): Promise<boolean> { this.calls.push({ token, remoteIp }); return this.valid; }
}
