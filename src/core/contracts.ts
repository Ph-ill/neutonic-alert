import type Database from 'better-sqlite3';
import type { Readable } from 'node:stream';
import type { Config } from '../config.js';
import type { EmailPort, TelegramPort, TurnstilePort } from '../adapters/ports.js';
export type Retailer = 'amazon.co.jp' | 'rakuten.co.jp' | 'shopping.yahoo.co.jp';
export type Outcome = 'in_stock' | 'not_in_stock' | 'not_found' | 'delisted' | 'blocked' | 'error';
export interface ReportPage {
  product_id: string; outcome: Outcome; requested_url: string; final_url: string; http_status: number; captured_at: string;
  seller: string; title: string; brand_text: string; flavors: string[]; pack_count: number | null; can_ml: number | null;
  price_jpy: number | null; availability_text: string; condition_text: string; evidence_title: string;
  evidence_price: string; evidence_availability: string; evidence_flavors: string; evidence_pack: string; snapshot_sha256: string | null;
}
export interface BotReport {
  run_id: string; checked_at: string;
  retailers: { retailer: Retailer; search_results: string[]; search_status: 'ok' | 'blocked' | 'error'; pages: ReportPage[] }[];
}
export interface RequestContext { ip: string; now: Date }
export interface BotAuth { method: string; path: string; timestamp: string; nonce: string; bearer: string; signature: string; rawBody: Buffer }
export interface SnapshotUpload { runId: string; key: string; contentType: string; contentLength: number | undefined; stream: Readable }
export interface SnapshotInput { html: string; page: ReportPage; retailer: Retailer }
export interface ParsedProduct {
  title: string; embeddedTitle: string | null; brand: string | null; seller: string | null; productId: string | null;
  displayedPriceJpy: number | null; embeddedPriceJpy: number | null; flavors: string[]; packCount: number | null; packUnit?: string | null; canMl: number | null;
  buyable: boolean; unavailable: boolean; japanese: boolean; japanDelivery: boolean;
  titleBlock: string | null; offerBlock: string | null; detailBlock: string | null; sellerBlock: string | null;
  failedRules: string[];
}
export interface Verification { verified: boolean; outcome: Outcome; failedRules: string[]; parsed: ParsedProduct | null }
export interface ProductState {
  key: string; inStock: boolean; verifiedPriceJpy: number | null; flavors: string[]; canMl: number | null;
  goneStreak: number; staleStreak: number; unverifiedGoneStreak: number; stale: boolean; flagged: boolean; suppressed: boolean;
  latestVerifiedInStockAt: Date | null;
}
export interface Decision { state: ProductState; alert: 'restock' | 'price' | 'flavors' | null; flagged: boolean }
export interface CoreDependencies { db: Database.Database; config: Config; email: EmailPort; telegram: TelegramPort; turnstile: TurnstilePort; now: () => Date }
export interface ActionResult { statusCode: number; message: string }
export interface AdminIdentity { subject: string; email: string }
export type SchedulerJob = 'new_subscriber_alerts' | 'snapshot_timeouts' | 'suppression_sync' | 'daily_digest' | 'stale' | 'expiry' | 'disk' | 'retention' | 'queue_retry' | 'daily_check';
