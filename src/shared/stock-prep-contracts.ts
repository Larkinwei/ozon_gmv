/** Live submission progress is separate from cart-verified purchasing results. */
export interface StockPrepBatchProgress {
  phase: "initializing" | "adding" | "verifying";
  detail: string;
  submittedCount: number;
  processedCount: number;
  currentItem: { offerId: string; skuId: string } | null;
}
