import { afterEach, beforeEach, vi } from 'vitest';
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Real network forbidden in tests: inject an HttpClient fake'); }));
});
afterEach(() => { vi.unstubAllGlobals(); });
