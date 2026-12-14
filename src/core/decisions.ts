import type { CoreDependencies, Decision, ProductState, Verification } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export function decideProduct(_previous: ProductState, _finding: Verification, _now: Date): Decision {
  throw new Error("TODO core");
}

export async function queueAlerts(_deps: CoreDependencies, _findingId: string, _decision: Decision): Promise<void> {
  throw new Error("TODO core");
}

export async function weeklyCap(_deps: CoreDependencies, _subscriberId: string): Promise<{ allowed: boolean; nextAllowedAt: Date }> {
  throw new Error("TODO core");
}

export async function sendQueuedEmail(_deps: CoreDependencies, _jobId: string): Promise<void> {
  throw new Error("TODO core");
}

export async function sendQueuedTelegram(_deps: CoreDependencies, _findingId: string): Promise<void> {
  throw new Error("TODO core");
}
