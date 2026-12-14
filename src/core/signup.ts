import type { ActionResult, CoreDependencies, RequestContext } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export function classifyContact(_input: string, _smsEnabled: boolean): { channel: 'email' | 'sms'; normalized: string } | { error: string } {
  throw new Error("TODO core");
}

export async function queueSignup(_deps: CoreDependencies, _input: { contact: string; turnstileToken: string }, _context: RequestContext): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function processSignupQueue(_deps: CoreDependencies): Promise<void> {
  throw new Error("TODO core");
}
