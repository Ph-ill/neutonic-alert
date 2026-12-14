import type { ActionResult, CoreDependencies, RequestContext } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export async function confirmationPage(_deps: CoreDependencies, _token: string): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function confirmEmail(_deps: CoreDependencies, _token: string, _context: RequestContext): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function confirmCode(_deps: CoreDependencies, _contact: string, _code: string, _context: RequestContext): Promise<ActionResult> {
  throw new Error("TODO core");
}

export function issueToken(_deps: CoreDependencies, _bytes: number): { plaintext: string; hmac: string; ciphertext: Buffer } {
  throw new Error("TODO core");
}
