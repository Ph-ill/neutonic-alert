import { it, expect } from 'vitest';
import { setup } from './support.js';

// Two-sided two-sample KS, alpha .05. Evaluate the empirical CDF at each observed time.
function compare(a: number[], b: number[]) {
  let i = 0,
    j = 0,
    max = 0;
  for (const t of [...a, ...b].sort((x, y) => x - y)) {
    while (i < a.length && a[i]! <= t) i++;
    while (j < b.length && b[j]! <= t) j++;
    max = Math.max(max, Math.abs(i / a.length - j / b.length));
  }
  expect(Math.abs(a[a.length / 2]! - b[b.length / 2]!)).toBeLessThan(20);
  expect(max).toBeLessThan(1.36 * Math.sqrt(1 / a.length + 1 / b.length));
}
it('req 4 500 signups per class', async () => {
  const { subscribe, signup, flush, count } = setup();
  await subscribe('a@example.test');
  await signup('b@example.test');
  await flush();
  expect(count('subscribers', "status='confirmed'")).toBe(1);
  expect(count('subscribers', "status='pending'")).toBe(1);
  const samples = [[], [], []] as number[][];
  const replies = new Set<string>();
  // Interleave all six permutations to balance effects from GC, warmup and rate-limit buckets.
  const orders = ['012', '120', '201', '210', '102', '021'];
  for (let i = 0; i < 600; i++) {
    for (const k of orders[i % 6]!) {
      const contact = 'abc'[+k] + '@example.test',
        ip = '10.' + Math.floor(i / 250) + '.' + (i % 250) + '.1';
      const start = performance.now();
      const response = await signup(contact, ip);
      const elapsed = performance.now() - start;
      replies.add(response.statusCode + response.body);
      if (i >= 60) samples[+k]!.push(elapsed);
    }
  }
  expect(replies.size).toBe(1);
  expect(count('signup_requests')).toBe(1800);
  for (const a of samples) a.sort((x, y) => x - y);
  for (const [a, b] of [
    [0, 1],
    [0, 2],
    [1, 2],
  ] as const)
    compare(samples[a]!, samples[b]!);
});
