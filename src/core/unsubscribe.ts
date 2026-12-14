import type { ActionResult, CoreDependencies, RequestContext } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export async function unsubscribePage(_deps: CoreDependencies, _token: string): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function unsubscribe(_deps: CoreDependencies, _token: string, _oneClick: boolean, _context: RequestContext): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function smsWebhook(_deps: CoreDependencies, _signature: string, _body: unknown): Promise<ActionResult> {
  throw new Error("TODO core");
}
