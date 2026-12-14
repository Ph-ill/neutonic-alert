import type { ParsedProduct, Retailer, SnapshotInput, Verification } from './contracts.js';

// Run B: contracts only; intentionally no core behavior in run A.
export function verifyContent(_input: SnapshotInput): Verification {
  throw new Error("TODO core");
}

export function inStockRules(_parsed: ParsedProduct, _retailer: Retailer): Verification {
  throw new Error("TODO core");
}

export function compareTitles(_visible: string, _embedded: string): boolean {
  throw new Error("TODO core");
}

export function productKey(_retailer: Retailer, _productId: string): string {
  throw new Error("TODO core");
}
