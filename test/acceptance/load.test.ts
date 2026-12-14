import { describe, it } from 'vitest';

// Run B enables these after implementing core logic. Expected behavior is the contract.
describe('load acceptance from PLAN Testing', () => {
  // Expected: For unknown, pending and confirmed classes run >=500 signups each excluding failed Turnstile; same status/body, pairwise two-sample KS tests do not distinguish timing at predefined significance 0.05 and absolute median differences <20ms.
  it.todo("req 4 500 signups per class");

});
