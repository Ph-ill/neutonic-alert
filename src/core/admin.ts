import type { ActionResult, AdminIdentity, CoreDependencies, RequestContext } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export async function authenticateAdmin(_deps: CoreDependencies, _assertion: string | undefined): Promise<AdminIdentity> {
  throw new Error("TODO core");
}

export async function adminDashboard(_deps: CoreDependencies, _actor: AdminIdentity): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function adminSnapshot(_deps: CoreDependencies, _actor: AdminIdentity, _findingId: string): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function adminAction(_deps: CoreDependencies, _actor: AdminIdentity, _input: { action: 'approve' | 'reject' | 'override' | 'clear_stale' | 'clear_suppression' | 'add_known_product'; findingId?: string; key?: string; url?: string; confirmation?: string }): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function flagFinding(_deps: CoreDependencies, _token: string, _findingId: string, _context: RequestContext): Promise<ActionResult> {
  throw new Error("TODO core");
}

export async function flagPage(_deps: CoreDependencies, _token: string, _findingId: string): Promise<ActionResult> {
  throw new Error("TODO core");
}
