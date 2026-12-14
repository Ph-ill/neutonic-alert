import type { BotAuth, BotReport, CoreDependencies, SnapshotUpload } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export async function authenticateBot(_deps: CoreDependencies, _auth: BotAuth): Promise<void> {
  throw new Error("TODO core");
}

export async function botStatus(_deps: CoreDependencies): Promise<{ check_needed: boolean; known_products: { key: string; url: string }[] }> {
  throw new Error("TODO core");
}

export async function acceptReport(_deps: CoreDependencies, _report: BotReport): Promise<{ run_id: string }> {
  throw new Error("TODO core");
}

export async function uploadSnapshot(_deps: CoreDependencies, _upload: SnapshotUpload): Promise<{ statusCode: 200 | 201; sha256: string }> {
  throw new Error("TODO core");
}
