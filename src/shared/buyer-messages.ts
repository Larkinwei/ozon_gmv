export const maxBuyerReceipts = 10;

export interface BuyerMessageTask {
  id: string;
  revision: number;
  storeId: string;
  storeName: string;
  name: string;
  status: "draft" | "running" | "pausing" | "paused" | "completed";
  mode: "check" | "send";
  note: string;
  createdAt: number;
  startedAt: number | null;
  checkMs: number;
  sendMs: number;
  duplicates: number;
  total: number;
  pending: number;
  checked: number;
  sending: number;
  sent: number;
  skipped: number;
  timedOut: number;
  retryable: number;
  unknown: number;
}

export interface BuyerMessageItem {
  row: number;
  posting: string;
  buyer: string;
  status: "pending" | "checked" | "sending" | "sent" | "skipped" | "unknown";
  note: string;
  updatedAt: number | null;
}

export interface BuyerMessageDetail {
  message: string;
  items: BuyerMessageItem[];
  count: number;
}

export const buyerMessageActions = ["check", "recheck", "send", "retrySend", "retryErrors", "verifyUnknown", "pause"] as const;
export type BuyerMessageAction = typeof buyerMessageActions[number];
