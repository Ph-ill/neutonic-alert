import type { CoreDependencies, SchedulerJob } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export async function runJob(_deps: CoreDependencies, _job: SchedulerJob): Promise<void> {
  throw new Error("TODO core");
}

export function startScheduler(_deps: CoreDependencies): { stop: () => Promise<void> } {
  throw new Error("TODO core");
}
