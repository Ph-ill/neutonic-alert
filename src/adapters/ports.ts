export interface EmailMessage { to: string; subject: string; text: string; html: string; unsubscribeUrl: string | null; idempotencyKey: string }
export interface Suppression { id: string; email: string; origin: 'bounce' | 'complaint' | 'manual'; created_at: string }
export class EmailRejected extends Error {}
export interface EmailPort { send(message: EmailMessage): Promise<string>; readSuppressions(): Promise<Suppression[]> }
/** Public alert text only: never contact details or personal links. */
export interface TelegramPort { sendMessage(publicAlertText: string): Promise<TelegramResult> }
export type TelegramResult =
  | { ok: true }
  | { ok: false; reason: 'delivery_failed' | 'sent-unknown'; attempts: number };
export interface TurnstilePort { verify(token: string, remoteIp: string): Promise<boolean> }
export type HttpClient = typeof fetch;
export type Sleep = (milliseconds: number) => Promise<void>;
