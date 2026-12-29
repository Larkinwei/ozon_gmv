import type {
  DashboardRange,
  DashboardSnapshot,
  BuyerQuestionView,
  NetworkSettingsView,
  MyDataImportPreview,
  MyDataImportResult,
  MyDataImportView,
  MyDataOverview,
  MyDataProductPage,
  MyDataFulfillmentMode,
  MyDataSort,
  ImageStorageView,
  ResellPreflightInput,
  ResellPreflightView,
  ResellSourceView,
  PublishDraftView,
  PublishDraftStage,
  PublishVariantDraft,
  ResellImageUploadView,
  ResellTaskView,
  ResellTaskDetailView,
  ResellTaskListPage,
  OrderNotificationSettings,
  OrderDetail,
  OrderSearchPage,
  ProxyMode,
  PublishSourceType,
  ProxyTestResult,
  RuntimeView,
  SelectionCandidate,
  SelectionCandidateCreateInput,
  SelectionCandidateStatus,
  SelectionCandidateUpdateInput,
  SelectionCategoryOverview,
  SelectionCategoryPage,
  SelectionCategoryPeriod,
  SelectionCategorySort,
  SelectionCategorySourceSettingsInput,
  SelectionCategorySourceSettingsView,
  SelectionCategorySyncView,
  SelectionDiscoverySourceSettings,
  SelectionDiscoverySourceSettingsInput,
  SelectionDiscoverySyncJob,
  SelectionImportMapping,
  SelectionImportPreview,
  SelectionImportResult,
  SelectionImportView,
  SelectionKeywordDetail,
  SelectionKeywordPage,
  SelectionKeywordSort,
  SelectionMarketProductDetail,
  SelectionMarketProductPage,
  SelectionMarketProductSort,
  SelectionMarketProductRankingDetail,
  SelectionMarketProductRankingPage,
  SelectionMarketQueryDetail,
  SelectionMarketQueryPage,
  SelectionMarketQuerySort,
  SelectionMarketRankingSort,
  SelectionOverview,
  SessionView,
  StoreCreateInput,
  StoreCreateResult,
  WallboardBalanceSnapshot,
  WallboardStoreOption,
  StoreOperationsSnapshot,
  StoreView,
  StorePlatform,
  UpdateView,
  WallboardPairingView,
  WordstatJobView,
  WordstatSettingsView,
  AiApplicationView,
  AiConversationStreamEvent,
  AiConversationView,
  AiProductContext,
  AiRelayStatusView,
  AiRelaySettingsView,
  AiRelayTestResult,
  PerformanceAdsDataView,
  AiProductSourceView,
  FinanceExceptionView,
  FinanceCoverageView,
  FinanceOrderDetail,
  FinanceOrderStatus,
  FinanceOrderSummary,
  FinanceOverview,
  FinanceSyncView,
  ExchangeRateSnapshot,
  PricingScenarioCreateInput,
  PricingScenarioView,
  InventoryLowStockAlert,
} from "../shared/contracts";
import type { StockPrepBatchProgress } from "../shared/stock-prep-contracts";
import {
  createDemoFinanceExceptions,
  createDemoFinanceOrderPage,
  createDemoFinanceOrderDetail,
  createDemoFinanceOverview,
  createDemoFinanceSync,
  createDemoOrderDetail,
  createDemoQuestionDetail,
  createDemoSnapshot,
  createDemoStoreOperations,
  createDemoExchangeRate,
  demoStores,
} from "./demo-data";

import type { BuyerMessageAction, BuyerMessageDetail, BuyerMessageTask } from "../shared/buyer-messages";

export const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === "true";
let runtimeRole: RuntimeView["role"] = "admin";

interface DashboardFilters {
  range: DashboardRange;
  storeId: string;
  platform: StorePlatform | "all";
  from?: string;
  to?: string;
}

/** Preserves the HTTP status and structured error payload for actionable UI recovery. */
export class ApiRequestError extends Error {
  public constructor(
    message: string,
    public readonly status: number,
    public readonly payload: { existingTaskId?: string; [key: string]: unknown } | null,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

interface StoreUpdateInput {
  name?: string;
  apiKey?: string;
  apiToken?: string;
  color?: string;
  enabled?: boolean;
  fulfillmentModes?: StoreView["fulfillmentModes"];
  inventoryMonitorEnabled?: boolean;
}

/** Sends JSON API requests without declaring a content type for an empty body. */
async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    headers,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string; existingTaskId?: string; [key: string]: unknown } | null;
    throw new ApiRequestError(body?.message ?? `请求失败（${response.status}）`, response.status, body);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

export async function fetchSession(): Promise<SessionView> {
  if (DEMO_MODE) {
    return { authenticated: true, username: "demo", setupRequired: false };
  }
  if (runtimeRole === "wallboard") {
    const session = await apiFetch<{ authenticated: boolean }>("/api/wallboard/session");
    return session.authenticated ? { authenticated: true, username: "wallboard" } : { authenticated: false };
  }
  return apiFetch("/api/auth/session");
}

export async function fetchRuntime(): Promise<RuntimeView> {
  const runtime = DEMO_MODE ? { role: "admin" as const } : await apiFetch<RuntimeView>("/api/runtime");
  runtimeRole = runtime.role;
  return runtime;
}

export async function initializeSetup(username: string, password: string): Promise<SessionView> {
  return apiFetch("/api/setup/initialize", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export async function login(username: string, password: string): Promise<SessionView> {
  return apiFetch("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export async function logout(): Promise<void> {
  if (!DEMO_MODE) {
    await apiFetch("/api/auth/logout", { method: "POST" });
  }
}

export async function fetchDashboard(filters: DashboardFilters): Promise<DashboardSnapshot> {
  if (DEMO_MODE) {
    return createDemoSnapshot(filters.range, filters.storeId);
  }
  const params = new URLSearchParams({ range: filters.range });
  if (filters.storeId !== "all") {
    params.set("storeIds", filters.storeId);
  }
  if (filters.platform !== "all") {
    params.set("platform", filters.platform);
  }
  if (filters.from) {
    params.set("from", filters.from);
  }
  if (filters.to) {
    params.set("to", filters.to);
  }
  const prefix = runtimeRole === "wallboard" ? "/api/wallboard" : "/api/dashboard";
  return apiFetch(`${prefix}/overview?${params.toString()}`);
}

/** Reads one order from the local SQLite projection for the current runtime role. */
export async function fetchOrderDetail(id: string): Promise<OrderDetail> {
  if (DEMO_MODE) {
    return createDemoOrderDetail(id);
  }
  const prefix = runtimeRole === "wallboard" ? "/api/wallboard" : "/api/dashboard";
  return apiFetch(`${prefix}/orders/${encodeURIComponent(id)}`);
}

export interface OrderSearchFilters {
  q?: string;
  from?: string;
  to?: string;
  storeId?: string;
  cancelledOnly?: boolean;
  page?: number;
  pageSize?: number;
}

export async function fetchOrderSearch(filters: OrderSearchFilters = {}): Promise<OrderSearchPage> {
  if (DEMO_MODE) {
    const snapshot = createDemoSnapshot("30d", "all");
    const q = filters.q?.trim().toLocaleLowerCase("zh-CN") ?? "";
    const from = filters.from ? Date.parse(filters.from) : Date.now() - 90 * 24 * 60 * 60 * 1000;
    const to = filters.to ? Date.parse(filters.to) : Date.now();
    const items = snapshot.recentOrders
      .filter((order) => order.platform === "ozon")
      .map((order) => ({ ...order, orderNumber: order.postingNumber.split("-").slice(0, -1).join("-"), imageUrl: null, skus: [] as string[], offerIds: [] as string[] }))
      .filter((order) => {
        const searchable = `${order.postingNumber} ${order.orderNumber} ${order.productNames.join(" ")} ${order.skus.join(" ")} ${order.offerIds.join(" ")}`.toLocaleLowerCase("zh-CN");
        return Date.parse(order.orderAt) >= from && Date.parse(order.orderAt) < to
          && (!filters.storeId || order.storeId === filters.storeId)
          && (!filters.cancelledOnly || order.cancelled)
          && (!q || searchable.includes(q));
      });
    const page = filters.page ?? 1;
    const pageSize = filters.pageSize ?? 20;
    return { items: items.slice((page - 1) * pageSize, page * pageSize).map((item) => ({ ...item, platform: "ozon" as const })), page, pageSize, total: items.length };
  }
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.storeId) params.set("storeId", filters.storeId);
  if (filters.cancelledOnly) params.set("cancelledOnly", "true");
  params.set("page", String(filters.page ?? 1));
  params.set("pageSize", String(filters.pageSize ?? 20));
  const path = runtimeRole === "wallboard" ? "/api/wallboard/orders/search" : "/api/orders/search";
  return apiFetch(`${path}?${params.toString()}`);
}

export function dashboardStreamUrl(): string {
  return runtimeRole === "wallboard" ? "/api/wallboard/stream" : "/api/dashboard/stream";
}

export async function fetchStores(): Promise<StoreView[]> {
  return DEMO_MODE ? demoStores : apiFetch("/api/stores");
}

export interface StockPrepOrderKey { postingNumber: string; offerId: string }
export interface StockPrepOrder { postingNumber: string; orderNumber?: string; buyerPrefix?: string | null; offerId: string; productName: string; imageUrl: string | null; quantity: number; orderQuantity?: number; currentOrderCount?: number; currentOrderIndex?: number | null; shipmentDeadlineAt?: number | null; buyerHistory?: { syncState: "queued" | "running" | "complete" | "failed" | "not_started"; syncError: string | null; ordersInYear: number; deliveredOrders: number; cancelledOrders: number; refusalOrders: number; returnCount: number; returnedPieces: number; latestOutcome: string | null; latestAt: number | null; orderSequenceByPostingNumber: Record<string, number>; recentOrders: Array<{ postingNumber: string; status: string; orderAt: number; cancellationInitiator: string | null; cancellationType: string | null; returns: Array<{ type: string; reason: string | null; status: string | null; quantity: number }> }> }; riskLevel?: "none" | "review" | "blacklist"; blacklistStatus?: string | null; approved?: boolean; state: string; error: string | null; selectedByDefault: boolean; postingSkuCount?: number; postingPieceCount?: number; postingCanAdd?: boolean; postingBlockReason?: string | null; completionMethod?: "automatic" | "manual_mapped" | "manual_unmapped" | null | undefined; completionNote?: string | null | undefined }
export interface StockPrepGroup { offerUrl: string | null; offerId: string; skuId: string | null; imageUrl: string | null; status: string; quantity: number; error: string | null; orders: StockPrepOrder[] }
export interface StockPrepScan { storeId: string; groups: StockPrepGroup[]; buyerHistorySync?: Record<string, unknown> | null; lastOrderSyncAt?: number | null }
export interface StockPrepBatch { id: string; status: string; total_count: number; completed_count: number; progress: StockPrepBatchProgress | null; items: Array<{ id: string; offer_id: string; sku_id: string; quantity: number; status: string; error: string | null; order_keys_json?: string; cart_before?: number | null; cart_after?: number | null; supplier_name?: string | null; cart_mode?: "wholesale" | "dropship" | null }> }
export interface StockPrepConnection { platform: string; feishu: { connected: boolean; profile: string | null; userName: string | null; message: string; appIdConfigured: boolean; appSecretConfigured: boolean; authorization: { state: string; url?: string; qrCode?: string; message?: string } | null }; configuredStoreCount: number; browserBridge: { ready: boolean; message: string }; dropshipSuppliers: string[] }
export interface StockPrepBlacklistEntry { id: string; buyerPrefix: string | null; status: "candidate" | "active" | "inactive"; source: string; reason_code: string; summary: string | null; evidenceOrders: string[]; rule_version: string | null; notes: string | null; created_at_ms: number; updated_at_ms: number }
export interface StockPrepAgentApiDocs {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers: Array<{ url: string }>;
  paths: Record<string, Record<string, { summary?: string; description?: string }>>;
}

export async function fetchStockPrepConnection(): Promise<StockPrepConnection> {
  return apiFetch("/api/stock-prep/connection");
}

/** Reads the authenticated copy of the external-agent OpenAPI contract. */
export async function fetchStockPrepAgentApiDocs(): Promise<StockPrepAgentApiDocs> {
  return apiFetch("/api/stock-prep/agent-api-docs");
}

export async function saveStockPrepFeishuApp(appId: string, appSecret: string): Promise<{ configured: boolean }> {
  return apiFetch("/api/stock-prep/connection/app", { method: "PUT", body: JSON.stringify({ appId, appSecret }) });
}

export async function saveStockPrepDropshipSuppliers(names: string[]): Promise<{ suppliers: string[] }> {
  return apiFetch("/api/stock-prep/dropship-suppliers", { method: "PUT", body: JSON.stringify({ names }) });
}

export async function beginStockPrepFeishuAuthorization(): Promise<{ verificationUrl: string; qrCode: string }> {
  return apiFetch("/api/stock-prep/connection/authorize", { method: "POST" });
}

export async function scanStockPrep(storeId: string, forceRefresh = false): Promise<StockPrepScan> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/scan`, { method: "POST", body: JSON.stringify({ forceRefresh }) });
}

export async function saveStockPrepSource(storeId: string, url: string): Promise<{ url: string; tableId: string }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/source`, { method: "PUT", body: JSON.stringify({ url }) });
}

export async function fetchStockPrepState(storeId: string): Promise<{ source: { url: string } | null; latestBatch: StockPrepBatch | null; connection: StockPrepConnection; lastOrderSyncAt: number | null }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}`);
}

export async function createStockPrepBatch(storeId: string, keys: StockPrepOrderKey[]): Promise<{ id: string; status: string }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/batches`, { method: "POST", body: JSON.stringify({ keys }) });
}

export async function fetchStockPrepBatch(id: string): Promise<StockPrepBatch> {
  return apiFetch(`/api/stock-prep/batches/${encodeURIComponent(id)}`);
}

/** Lists recent procurement batches for diagnostic retrieval. */
export async function fetchRecentStockPrepBatches(storeId: string): Promise<{ batches: Array<{ id: string; status: string; created_at_ms: number }> }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/batches`);
}

/** Downloads a batch's local, redacted diagnostic trace. */
export async function downloadStockPrepDiagnostics(id: string): Promise<void> {
  const response = await fetch(`/api/stock-prep/batches/${encodeURIComponent(id)}/diagnostics`, { credentials: "same-origin" });
  if (!response.ok) throw new Error(response.status === 404 ? "该批次诊断日志不存在或已过期" : "诊断日志下载失败");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `stock-prep-${id}.ndjson`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function resetStockPrepOrders(storeId: string, keys: StockPrepOrderKey[]): Promise<{ resetCount: number }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/reset`, { method: "POST", body: JSON.stringify({ keys }) });
}

export async function markStockPrepOrdersAdded(storeId: string, keys: StockPrepOrderKey[]): Promise<{ markedCount: number }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/mark-added`, { method: "POST", body: JSON.stringify({ keys }) });
}

export async function markUnmatchedStockPrepOrdersAdded(storeId: string, keys: StockPrepOrderKey[], note: string): Promise<{ markedCount: number }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/mark-unmatched-added`, { method: "POST", body: JSON.stringify({ keys, note }) });
}

export async function fetchStockPrepFulfillmentPostings(storeId: string): Promise<{ postings: Array<{ posting_number: string; status: string; sku_count: number; piece_count: number; added_sku_count: number; offer_ids: string; can_prepare?: boolean; prepare_block_reason?: string | null }> }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/fulfillment-postings`);
}

export async function prepareStockPrepPosting(storeId: string, postingNumber: string): Promise<{ status: string }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/fulfillment-postings/${encodeURIComponent(postingNumber)}/prepare`, { method: "POST", body: JSON.stringify({}) });
}

export async function resolveUncertainStockPrepOrders(storeId: string, keys: StockPrepOrderKey[]): Promise<{ resolvedCount: number }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/resolve-no-add`, { method: "POST", body: JSON.stringify({ keys }) });
}

export async function approveStockPrepRiskOrder(storeId: string, buyerPrefix: string): Promise<{ approved: boolean }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/risk-approvals`, { method: "POST", body: JSON.stringify({ buyerPrefix }) });
}

export async function revokeStockPrepRiskOrder(storeId: string, buyerPrefix: string): Promise<{ revoked: boolean }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/risk-approvals/${encodeURIComponent(buyerPrefix)}`, { method: "DELETE" });
}

export async function fetchStockPrepBlacklist(storeId: string): Promise<StockPrepBlacklistEntry[]> {
  const result = await apiFetch<{ entries: StockPrepBlacklistEntry[] }>(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/buyer-blacklist`);
  return result.entries;
}

export async function addStockPrepBlacklistBuyer(storeId: string, buyerPrefix: string, reason: string): Promise<{ added: boolean }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/buyer-blacklist`, { method: "POST", body: JSON.stringify({ buyerPrefix, reason }) });
}

export async function addStockPrepOrderBuyerToBlacklist(storeId: string, postingNumber: string, reason: string): Promise<{ added: boolean }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/buyer-blacklist/from-order`, { method: "POST", body: JSON.stringify({ postingNumber, reason }) });
}

export async function updateStockPrepBlacklistEntry(storeId: string, entryId: string, status: "active" | "inactive"): Promise<{ updated: boolean }> {
  return apiFetch(`/api/stock-prep/stores/${encodeURIComponent(storeId)}/buyer-blacklist/${encodeURIComponent(entryId)}`, { method: "PATCH", body: JSON.stringify({ status }) });
}

export async function fetchWallboardStoreOptions(): Promise<WallboardStoreOption[]> {
  return DEMO_MODE
    ? demoStores.map(({ id, name, platform, color }) => ({ id, name, platform, color }))
    : apiFetch("/api/wallboard/store-options");
}

export async function fetchInventoryAlerts(): Promise<{ threshold: number; items: InventoryLowStockAlert[] }> {
  return DEMO_MODE ? { threshold: 30, items: [] } : apiFetch("/api/inventory/alerts");
}

export async function acknowledgeInventoryAlerts(ids: string[]): Promise<void> {
  if (!DEMO_MODE) {
    await apiFetch<void>("/api/inventory/alerts/acknowledge", {
      method: "POST",
      body: JSON.stringify({ ids }),
    });
  }
}

export async function snoozeInventorySku(storeId: string, sku: string): Promise<void> {
  if (!DEMO_MODE) {
    await apiFetch<void>("/api/inventory/alerts/snooze", {
      method: "POST",
      body: JSON.stringify({ storeId, sku }),
    });
  }
}

/** Loads the selected stores' finance balance and buyer-question summaries. */
export async function fetchStoreOperations(storeId: string, platform: StorePlatform | "all" = "all"): Promise<StoreOperationsSnapshot> {
  if (DEMO_MODE) {
    return createDemoStoreOperations(storeId);
  }
  const params = new URLSearchParams();
  if (storeId !== "all") {
    params.set("storeIds", storeId);
  }
  if (platform !== "all") {
    params.set("platform", platform);
  }
  const query = params.toString();
  return apiFetch(`/api/store-operations/overview${query ? `?${query}` : ""}`);
}

export async function fetchWallboardBalances(storeId: string, platform: StorePlatform | "all" = "all"): Promise<WallboardBalanceSnapshot> {
  if (DEMO_MODE) {
    const snapshot = createDemoStoreOperations(storeId);
    return {
      generatedAt: snapshot.generatedAt,
      rubPerCny: snapshot.rubPerCny,
      stores: snapshot.stores
        .filter((store) => platform === "all" || store.platform === platform)
        .map(({ storeId: id, storeName, storeColor, platform: storePlatform, balance }) => ({
          storeId: id,
          storeName,
          storeColor,
          platform: storePlatform,
          balance,
        })),
    };
  }
  const params = new URLSearchParams();
  if (storeId !== "all") params.set("storeIds", storeId);
  if (platform !== "all") params.set("platform", platform);
  const query = params.toString();
  return apiFetch(`/api/wallboard/store-balances/overview${query ? `?${query}` : ""}`);
}

/** Loads one read-only buyer-question detail for the authenticated admin dashboard. */
export async function fetchQuestionDetail(storeId: string, questionId: string): Promise<BuyerQuestionView> {
  if (DEMO_MODE) {
    return createDemoQuestionDetail(storeId, questionId);
  }
  return apiFetch(`/api/store-operations/questions/${encodeURIComponent(storeId)}/${encodeURIComponent(questionId)}`);
}

/** Loads the selected month's order payout aggregates for Ozon stores. */
export async function fetchFinanceOverview(month: string, storeId = "all"): Promise<FinanceOverview> {
  if (DEMO_MODE) return createDemoFinanceOverview(month, storeId);
  const params = new URLSearchParams({ month });
  if (storeId !== "all") params.set("storeIds", storeId);
  return apiFetch(`/api/finance/overview?${params.toString()}`);
}

/** Loads the selected month's finance accrual coverage through today. */
export async function fetchFinanceCoverage(month: string, storeId = "all"): Promise<FinanceCoverageView> {
  if (DEMO_MODE) {
    return { month, from: `${month}-01`, to: new Date().toISOString().slice(0, 10), totalDays: 0, completedDays: 0, failedDays: 0, missingDates: [], complete: true, future: false, stores: [] };
  }
  const params = new URLSearchParams({ month });
  if (storeId !== "all") params.set("storeIds", storeId);
  return apiFetch(`/api/finance/coverage?${params.toString()}`);
}

export interface FinanceOrderFilters {
  month: string;
  storeId: string;
  sku?: string;
  status?: FinanceOrderStatus;
  page?: number;
  pageSize?: number;
}

/** Loads shipment-month orders with their accrued direct costs. */
export async function fetchFinanceOrders(filters: FinanceOrderFilters): Promise<{ items: FinanceOrderSummary[]; page: number; pageSize: number; total: number }> {
  if (DEMO_MODE) {
    return createDemoFinanceOrderPage(filters.month, filters.storeId, filters.sku, filters.status, filters.page ?? 1, filters.pageSize ?? 20);
  }
  const params = new URLSearchParams({ month: filters.month, page: String(filters.page ?? 1), pageSize: String(filters.pageSize ?? 20) });
  if (filters.storeId !== "all") params.set("storeIds", filters.storeId);
  if (filters.sku) params.set("sku", filters.sku);
  if (filters.status) params.set("status", filters.status);
  return apiFetch(`/api/finance/orders?${params.toString()}`);
}

/** Loads one order's full accrual timeline for the detail drawer. */
export async function fetchFinanceOrderDetail(postingId: string, month?: string): Promise<FinanceOrderDetail> {
  if (DEMO_MODE) return createDemoFinanceOrderDetail(postingId, month);
  return apiFetch(`/api/finance/orders/${encodeURIComponent(postingId)}`);
}

/** Loads shipment-date and reconciliation exceptions for the selected month. */
export async function fetchFinanceExceptions(month: string, storeId = "all"): Promise<FinanceExceptionView[]> {
  if (DEMO_MODE) return createDemoFinanceExceptions(month, storeId);
  const params = new URLSearchParams({ month });
  if (storeId !== "all") params.set("storeIds", storeId);
  return apiFetch(`/api/finance/exceptions?${params.toString()}`);
}

/** Starts a non-blocking monthly finance reconciliation run. */
export async function startFinanceSync(month: string, storeId = "all", mode: "ensure" | "rebuild" = "rebuild"): Promise<FinanceSyncView> {
  if (DEMO_MODE) return createDemoFinanceSync(month);
  return apiFetch("/api/finance/sync", {
    method: "POST",
    body: JSON.stringify({ month, mode, ...(storeId !== "all" ? { storeIds: storeId } : {}) }),
  });
}

/** Reads the progress of a background finance reconciliation run. */
export async function fetchFinanceSync(runId: string): Promise<FinanceSyncView> {
  if (DEMO_MODE) return createDemoFinanceSync(new Date().toISOString().slice(0, 7), runId);
  return apiFetch(`/api/finance/sync/${encodeURIComponent(runId)}`);
}

/** Reads the cached CNY/RUB quote used by browser-side calculation tools. */
export async function fetchExchangeRate(): Promise<ExchangeRateSnapshot> {
  if (DEMO_MODE) return createDemoExchangeRate();
  return apiFetch("/api/tools/exchange-rate");
}

/** Refreshes the CNY/RUB quote without changing any calculation draft. */
export async function refreshExchangeRate(): Promise<ExchangeRateSnapshot> {
  if (DEMO_MODE) return createDemoExchangeRate();
  return apiFetch("/api/tools/exchange-rate/refresh", { method: "POST" });
}

/** Reads manually saved pricing snapshots from the local SQLite store. */
export async function fetchPricingScenarios(query = ""): Promise<PricingScenarioView[]> {
  if (DEMO_MODE) return [];
  const params = query ? `?q=${encodeURIComponent(query)}` : "";
  return apiFetch(`/api/tools/pricing/scenarios${params}`);
}

/** Reads one immutable pricing snapshot. */
export async function fetchPricingScenario(id: string): Promise<PricingScenarioView> {
  if (DEMO_MODE) throw new Error("Demo 模式没有独立历史方案");
  return apiFetch(`/api/tools/pricing/scenarios/${encodeURIComponent(id)}`);
}

/** Saves a manually named pricing snapshot. */
export async function createPricingScenario(input: PricingScenarioCreateInput): Promise<PricingScenarioView> {
  if (DEMO_MODE) {
    return { ...input, id: `demo-scenario-${Date.now()}`, sku: input.sku ?? null, exchangeSource: input.exchangeSource ?? null, exchangeEffectiveDate: input.exchangeEffectiveDate ?? null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  }
  return apiFetch("/api/tools/pricing/scenarios", { method: "POST", body: JSON.stringify(input) });
}

/** Removes one manually saved pricing snapshot. */
export async function deletePricingScenario(id: string): Promise<void> {
  if (!DEMO_MODE) await apiFetch(`/api/tools/pricing/scenarios/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function createStore(input: StoreCreateInput): Promise<StoreCreateResult> {
  if (DEMO_MODE) {
    const store: StoreView = {
      id: crypto.randomUUID(),
      name: input.name,
      platform: input.platform ?? "ozon",
      externalStoreId: null,
      capabilities: {
        orders: true, sales: true, balance: true, notifications: true, inventory: true, writeOperations: true,
      },
      clientId: "clientId" in input ? input.clientId : "",
      color: input.color,
      enabled: true,
      inventoryMonitorEnabled: true,
      fulfillmentModes: "fulfillmentModes" in input ? input.fulfillmentModes : [],
      apiKeyExpiresAt: null,
      lastSyncStartedAt: new Date().toISOString(),
      lastSyncFinishedAt: new Date().toISOString(),
      lastSyncError: null,
      syncHealth: "healthy",
    };
    return {
      store,
      backfillDays: 90,
      pollIntervalSeconds: 60,
    };
  }
  return apiFetch("/api/stores", { method: "POST", body: JSON.stringify(input) });
}

export async function updateStore(id: string, input: StoreUpdateInput): Promise<StoreView> {
  if (DEMO_MODE) {
    const current = demoStores.find((store) => store.id === id);
    if (!current) {
      throw new Error("店铺不存在");
    }
    return { ...current, ...input };
  }
  return apiFetch(`/api/stores/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export async function testStore(id: string): Promise<void> {
  if (!DEMO_MODE) {
    await apiFetch(`/api/stores/${id}/test`, { method: "POST" });
  }
}

/** Starts a background store synchronization for the selected recent-day range. */
export async function syncStore(id: string, days: number): Promise<void> {
  if (!DEMO_MODE) {
    await apiFetch(`/api/stores/${id}/sync`, {
      method: "POST",
      body: JSON.stringify({ days }),
    });
  }
}

export async function fetchNetworkSettings(): Promise<NetworkSettingsView> {
  return apiFetch("/api/settings/network");
}

export async function updateNetworkSettings(mode: ProxyMode, manualProxy?: string): Promise<NetworkSettingsView> {
  return apiFetch("/api/settings/network", {
    method: "PUT",
    body: JSON.stringify({ mode, ...(manualProxy ? { manualProxy } : {}) }),
  });
}

export async function testNetworkSettings(): Promise<ProxyTestResult> {
  return apiFetch("/api/settings/network/test", { method: "POST" });
}

export async function fetchAiRelaySettings(): Promise<AiRelaySettingsView> {
  return apiFetch("/api/settings/ai-relay");
}

export async function updateAiRelaySettings(input: { baseUrl: string; apiKey?: string; modelAlias: string; timeoutMs: number }): Promise<AiRelaySettingsView> {
  return apiFetch("/api/settings/ai-relay", { method: "PUT", body: JSON.stringify(input) });
}

export async function testAiRelaySettings(): Promise<AiRelayTestResult> {
  return apiFetch("/api/settings/ai-relay/test", { method: "POST" });
}

export async function fetchOrderNotificationSettings(): Promise<OrderNotificationSettings> {
  if (DEMO_MODE) {
    return { supported: true, enabled: true, agentConnected: true, lastDeliveredAt: null, lastError: null };
  }
  return apiFetch("/api/settings/notifications");
}

export async function updateOrderNotificationSettings(enabled: boolean): Promise<OrderNotificationSettings> {
  return apiFetch("/api/settings/notifications", { method: "PUT", body: JSON.stringify({ enabled }) });
}

export async function testOrderNotification(): Promise<void> {
  await apiFetch("/api/settings/notifications/test", { method: "POST" });
}

export async function fetchUpdateStatus(): Promise<UpdateView> {
  if (DEMO_MODE) {
    return {
      supported: false,
      currentVersion: "1.4.0",
      latestVersion: null,
      state: "unsupported",
      notes: null,
      publishedAt: null,
      downloadedBytes: 0,
      totalBytes: 0,
      lastCheckedAt: null,
      error: null,
    };
  }
  return apiFetch("/api/settings/update");
}

export async function checkSoftwareUpdate(): Promise<UpdateView> {
  return apiFetch("/api/settings/update/check", { method: "POST" });
}

export async function installSoftwareUpdate(): Promise<UpdateView> {
  return apiFetch("/api/settings/update/install", { method: "POST" });
}

export async function createWallboardPairing(): Promise<WallboardPairingView> {
  return apiFetch("/api/wallboard/pairings", { method: "POST" });
}

export async function revokeWallboardSessions(): Promise<void> {
  await apiFetch("/api/wallboard/revoke", { method: "POST" });
}

export interface SelectionKeywordFilters {
  page: number;
  pageSize: number;
  sort: SelectionKeywordSort;
  search?: string | undefined;
  minimumPrice?: number | undefined;
  maximumPrice?: number | undefined;
}

export async function fetchSelectionOverview(): Promise<SelectionOverview> {
  if (DEMO_MODE) {
    return demoSelectionOverview;
  }
  return apiFetch("/api/selection/overview");
}

export async function fetchSelectionKeywords(filters: SelectionKeywordFilters): Promise<SelectionKeywordPage> {
  if (DEMO_MODE) {
    const search = filters.search?.toLocaleLowerCase("ru-RU") ?? "";
    const items = demoSelectionKeywords.filter((item) => item.phrase.toLocaleLowerCase("ru-RU").includes(search));
    return { items, page: 1, pageSize: filters.pageSize, total: items.length };
  }
  const params = new URLSearchParams({
    page: String(filters.page),
    pageSize: String(filters.pageSize),
    sort: filters.sort,
  });
  if (filters.search) {
    params.set("search", filters.search);
  }
  if (filters.minimumPrice !== undefined) {
    params.set("minimumPrice", String(filters.minimumPrice));
  }
  if (filters.maximumPrice !== undefined) {
    params.set("maximumPrice", String(filters.maximumPrice));
  }
  return apiFetch(`/api/selection/keywords?${params.toString()}`);
}

export async function fetchSelectionKeyword(id: string): Promise<SelectionKeywordDetail> {
  if (DEMO_MODE) {
    const keyword = demoSelectionKeywordDetails.find((item) => item.id === id);
    if (!keyword) {
      throw new Error("关键词不存在");
    }
    return keyword;
  }
  return apiFetch(`/api/selection/keywords/${encodeURIComponent(id)}`);
}

export async function fetchSelectionImports(): Promise<SelectionImportView[]> {
  return DEMO_MODE ? demoSelectionImports : apiFetch("/api/selection/imports");
}

export async function previewSelectionImport(file: File, sheetName?: string): Promise<SelectionImportPreview> {
  if (DEMO_MODE) {
    const isProductReport = file.name.startsWith("analytics_report_");
    return {
      kind: isProductReport ? "market_product" : "keyword",
      fileName: file.name,
      fileType: file.name.endsWith(".xlsx") ? "xlsx" : "csv",
      sheets: [sheetName ?? "CSV"],
      selectedSheet: sheetName ?? "CSV",
      detectedSnapshotDate: isProductReport ? "2026-08-11" : null,
      reportPeriodDays: isProductReport ? 28 : null,
      headers: isProductReport
        ? ["Название товара", "Ссылка на товар", "Заказано на сумму, ₽", "Заказано, штуки", "Средняя цена, ₽"]
        : ["搜索词", "搜索次数", "加购转化率", "下单转化率", "买家平均价格"],
      sampleRows: isProductReport
        ? [["VOIS Hair Shampoo, 2000 ml", "https://www.ozon.ru/product/1710550744", "82753618", "79193", "1045"]]
        : [["органайзер для кухни", "12400", "18.6%", "7.2%", "1699"]],
      totalDataRows: isProductReport ? 1000 : 120,
    };
  }
  const body = new FormData();
  body.append("file", file);
  if (sheetName) {
    body.append("sheetName", sheetName);
  }
  return apiFetch("/api/selection/imports/preview", { method: "POST", body });
}

export async function commitSelectionImport(input: {
  file: File;
  sheetName?: string | undefined;
  snapshotDate: string;
  kind: SelectionImportPreview["kind"];
  mapping?: SelectionImportMapping | undefined;
}): Promise<SelectionImportResult> {
  if (DEMO_MODE) {
    return { id: crypto.randomUUID(), kind: input.kind, validRows: input.kind === "market_product" ? 1000 : 120, skippedRows: 0, errors: [] };
  }
  const body = new FormData();
  body.append("file", input.file);
  body.append("snapshotDate", input.snapshotDate);
  if (input.mapping) {
    body.append("mapping", JSON.stringify(input.mapping));
  }
  if (input.sheetName) {
    body.append("sheetName", input.sheetName);
  }
  return apiFetch("/api/selection/imports", { method: "POST", body });
}

export async function deleteSelectionImport(id: string): Promise<void> {
  if (!DEMO_MODE) {
    await apiFetch(`/api/selection/imports/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
}

export async function previewMyDataImport(files: File[], folderName: string): Promise<MyDataImportPreview> {
  if (DEMO_MODE) {
    return { folderName, totalFiles: files.length, newFiles: files.length, duplicateFiles: 0, validRows: 0, invalidRows: 0, duplicateRows: 0, captureDays: [], files: [], canCommit: false };
  }
  const body = new FormData();
  body.append("folderName", folderName);
  files.forEach((file) => body.append("files", file, file.name));
  return apiFetch("/api/selection/my/imports/preview", { method: "POST", body });
}

export async function commitMyDataImport(files: File[], folderName: string): Promise<MyDataImportResult> {
  if (DEMO_MODE) {
    return { batchId: crypto.randomUUID(), totalFiles: files.length, importedFiles: files.length, duplicateFiles: 0, validRows: 0, invalidRows: 0, duplicateRows: 0, captureDays: [], errors: [] };
  }
  const body = new FormData();
  body.append("folderName", folderName);
  files.forEach((file) => body.append("files", file, file.name));
  return apiFetch("/api/selection/my/imports", { method: "POST", body });
}

export async function fetchMyDataOverview(captureDay?: string): Promise<MyDataOverview> {
  if (DEMO_MODE) {
    return { productCount: 0, monthlyUnits: 0, monthlySales: { amount: "0", currency: "RUB" }, averageOrderValue: null, latestCaptureDay: null, captureDays: [], keywordCount: 0, importCount: 0 };
  }
  const params = captureDay ? `?captureDay=${encodeURIComponent(captureDay)}` : "";
  return apiFetch(`/api/selection/my/overview${params}`);
}

export async function fetchMyDataProducts(filters: {
  page: number;
  pageSize: number;
  sort: MyDataSort;
  captureDay?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  allDates?: boolean | undefined;
  search?: string | undefined;
  keyword?: string | undefined;
  category?: string | undefined;
  fulfillmentMode?: MyDataFulfillmentMode | undefined;
  minMonthlyUnits?: number | undefined;
  maxMonthlyUnits?: number | undefined;
  minAov?: number | undefined;
  maxAov?: number | undefined;
  minRating?: number | undefined;
  maxRating?: number | undefined;
  minReviewCount?: number | undefined;
  maxReviewCount?: number | undefined;
}): Promise<MyDataProductPage> {
  if (DEMO_MODE) {
    return { items: [], page: filters.page, pageSize: filters.pageSize, total: 0, latestCaptureDay: null, captureDays: [], keywords: [], facets: { categories: [], fulfillmentModes: [] } };
  }
  const params = new URLSearchParams({ page: String(filters.page), pageSize: String(filters.pageSize), sort: filters.sort });
  Object.entries(filters).forEach(([key, value]) => {
    if (!["page", "pageSize", "sort"].includes(key) && value !== undefined && value !== "") {
      params.set(key, String(value));
    }
  });
  return apiFetch(`/api/selection/my/products?${params.toString()}`);
}

export async function fetchMyDataImports(): Promise<MyDataImportView[]> {
  if (DEMO_MODE) {
    return [];
  }
  return apiFetch("/api/selection/my/imports");
}

export async function clearMyData(): Promise<void> {
  if (DEMO_MODE) {
    return;
  }
  await apiFetch("/api/selection/my/data", { method: "DELETE" });
}

export async function fetchResellSource(sku: string): Promise<ResellSourceView> {
  return apiFetch(`/api/selection/resell/source/${encodeURIComponent(sku)}`);
}

export async function preflightResell(input: ResellPreflightInput): Promise<ResellPreflightView> {
  return apiFetch("/api/selection/resell/preflight", { method: "POST", body: JSON.stringify(input) });
}

export async function createResellTask(input: ResellPreflightInput): Promise<ResellTaskView> {
  return apiFetch("/api/selection/resell/tasks", { method: "POST", body: JSON.stringify(input) });
}

export async function fetchResellTask(id: string): Promise<ResellTaskDetailView> {
  return apiFetch(`/api/selection/resell/tasks/${encodeURIComponent(id)}`);
}

export async function fetchResellTasks(filters: {
  page: number;
  pageSize: number;
  storeId?: string;
  status?: string;
  from?: string;
  to?: string;
  sourceSku?: string;
  sourceType?: string;
}): Promise<ResellTaskListPage> {
  if (DEMO_MODE) {
    return { items: [], page: filters.page, pageSize: filters.pageSize, total: 0 };
  }
  const params = new URLSearchParams({ page: String(filters.page), pageSize: String(filters.pageSize) });
  if (filters.storeId) params.set("storeId", filters.storeId);
  if (filters.status) params.set("status", filters.status);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.sourceSku?.trim()) params.set("sourceSku", filters.sourceSku.trim());
  if (filters.sourceType) params.set("sourceType", filters.sourceType);
  return apiFetch(`/api/selection/publish/tasks?${params.toString()}`);
}

export interface OnlineProductPage {
  storeId: string;
  visibility: "ALL" | "VISIBLE" | "INVISIBLE" | "ARCHIVED";
  items: Array<{ productId: string; offerId: string; productName: string | null; sales30d: number; imageUrl: string | null; sku: string | null; status: string | null; archived: boolean | null; price: string | null; oldPrice: string | null; minimumPrice: string | null; currencyCode: string | null; vat: string | null; sourceUrl: string | null; volumeWeight: number | null; createdAt: string | null; statusFailed: string | null; validationStatus: string | null; hasFboStocks: boolean | null; hasFbsStocks: boolean | null }>;
  count: number;
  readAt: string;
}

/** Reads current product identifiers and stock-channel flags from one Ozon store. */
export async function fetchOnlineProducts(storeId: string, visibility: OnlineProductPage["visibility"] = "ALL", productIds?: string[], forceRefresh = false): Promise<OnlineProductPage> {
  const params = new URLSearchParams({ storeId, visibility });
  if (productIds?.length) params.set("productIds", productIds.join(","));
  if (forceRefresh) params.set("refresh", "true");
  return apiFetch(`/api/selection/publish/online-products?${params.toString()}`);
}

export type StorefrontPriceJobStatus = "queued" | "running" | "paused" | "completed" | "cancelled";
export type StorefrontPriceItemStatus = "queued" | "running" | "success" | "failed" | "no_data" | "cancelled";
export interface StorefrontPriceItem {
  id: string;
  productId: string;
  sku: string | null;
  offerId: string;
  productName: string | null;
  imageUrl: string | null;
  backendPrice: string | null;
  currencyCode: string | null;
  status: StorefrontPriceItemStatus;
  greenPrice: string | null;
  blackPrice: string | null;
  frontCurrencyCode: string | null;
  error: string | null;
  capturedAt: string | null;
}
export interface StorefrontPriceJob {
  id: string;
  storeId: string;
  storeName: string;
  status: StorefrontPriceJobStatus;
  totalCount: number;
  completedCount: number;
  successCount: number;
  failedCount: number;
  noDataCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  itemPage: number;
  itemPageSize: number;
  itemTotal: number;
  items: StorefrontPriceItem[];
}
export type StorefrontPriceJobSummary = Omit<StorefrontPriceJob, "items" | "itemPage" | "itemPageSize" | "itemTotal">;
export interface StorefrontPriceSnapshot extends Omit<StorefrontPriceItem, "status" | "error"> {
  greenPrice: string | null;
  blackPrice: string | null;
  discountRate: number | null;
  capturedAt: string;
}

export interface StorefrontPriceQueueItem { id: string; sku: string }
export interface StorefrontPriceCreateProduct {
  productId: string;
  sku: string | null;
  offerId: string;
  productName: string | null;
  imageUrl: string | null;
  backendPrice: string | null;
  currencyCode: string | null;
}

export interface StorefrontPriceBrowserStatus {
  ready: boolean;
  cliAvailable: boolean;
  cliVersion: string;
  daemonRunning: boolean;
  extensionConnected: boolean;
  extensionVersion: string | null;
  connectedProfiles: number;
  message: string;
}

export interface PerformanceAdsConfig {
  storeId: string;
  storeName: string;
  configured: boolean;
  clientIdMasked: string | null;
  status: "idle" | "syncing" | "success" | "failed";
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastError: string | null;
  initialBackfillDone: boolean;
}

export type PerformanceAdsData = PerformanceAdsDataView;

/** Reads the per-store Performance API credential state without returning secrets. */
export function fetchPerformanceAdsConfig(storeId: string): Promise<PerformanceAdsConfig> {
  return apiFetch(`/api/operations/ads/${encodeURIComponent(storeId)}/config`);
}

/** Saves encrypted Performance API credentials for one selected Ozon store. */
export function savePerformanceAdsConfig(storeId: string, input: { clientId?: string; clientSecret?: string }): Promise<PerformanceAdsConfig> {
  return apiFetch(`/api/operations/ads/${encodeURIComponent(storeId)}/config`, { method: "PUT", body: JSON.stringify(input) });
}

/** Validates credentials against the selected store's Performance API account. */
export function testPerformanceAdsConfig(storeId: string): Promise<{ ok: true; message: string }> {
  return apiFetch(`/api/operations/ads/${encodeURIComponent(storeId)}/test`, { method: "POST" });
}

/** Starts the first 30-day report backfill in the background after credentials are verified. */
export function startPerformanceAdsBackfill(storeId: string): Promise<{ accepted: boolean; message: string }> {
  return apiFetch(`/api/operations/ads/${encodeURIComponent(storeId)}/backfill`, { method: "POST" });
}

/** Starts a persisted, idempotent campaign and recent SKU report synchronization. */
export function syncPerformanceAds(storeId: string, from: string, to: string): Promise<Record<string, unknown>> {
  return apiFetch(`/api/operations/ads/${encodeURIComponent(storeId)}/sync`, { method: "POST", body: JSON.stringify({ from, to }) });
}

/** Loads campaign and SKU report rows attributed by Ozon for the selected report dates. */
export function fetchPerformanceAdsData(storeId: string, from: string, to: string, state = "", campaignId = ""): Promise<PerformanceAdsData> {
  const params = new URLSearchParams({ from, to, state, campaignId });
  return apiFetch(`/api/operations/ads/${encodeURIComponent(storeId)}/data?${params}`);
}

/** Checks the bundled OpenCLI and the Browser Bridge connection in Chrome or Edge. */
export async function fetchStorefrontPriceBrowserStatus(): Promise<StorefrontPriceBrowserStatus> {
  return apiFetch("/api/operations/storefront-prices/browser-status");
}

/** Loads recent background collection summaries for the monitor page. */
export async function fetchStorefrontPriceJobs(): Promise<StorefrontPriceJobSummary[]> {
  return (await apiFetch<{ items: StorefrontPriceJobSummary[] }>("/api/operations/storefront-prices/jobs")).items;
}

/** Loads one persisted collection and its per-product results. */
export async function fetchStorefrontPriceJob(id: string, page = 1, pageSize = 50): Promise<StorefrontPriceJob> {
  return apiFetch(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}?page=${page}&pageSize=${pageSize}`);
}

/** Persists products already loaded by the page without requesting the Seller product list again. */
export async function createStorefrontPriceJob(input: { storeId: string; products: StorefrontPriceCreateProduct[] }): Promise<StorefrontPriceJob> {
  return apiFetch("/api/operations/storefront-prices/jobs", { method: "POST", body: JSON.stringify(input) });
}

/** Creates a collection job from every currently online product in the selected store. */
export async function createStorefrontPriceJobForStore(storeId: string): Promise<StorefrontPriceJob> {
  return apiFetch("/api/operations/storefront-prices/jobs/all", { method: "POST", body: JSON.stringify({ storeId }) });
}

/** Returns pending SKUs that the collector extension should process. */
export async function fetchStorefrontPriceJobQueue(id: string): Promise<StorefrontPriceQueueItem[]> {
  return (await apiFetch<{ items: StorefrontPriceQueueItem[] }>(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}/queue`)).items;
}

/** Marks a job running after the browser extension accepts its queue. */
export async function activateStorefrontPriceJob(id: string): Promise<StorefrontPriceJob> {
  return apiFetch(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}/activate`, { method: "POST" });
}

/** Saves one result collected by the Ozon-authorized browser extension. */
export async function recordStorefrontPriceResult(id: string, itemId: string, result: { payload?: unknown; error: string | null }): Promise<{ ok: boolean; recorded: boolean }> {
  return apiFetch(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/result`, { method: "POST", body: JSON.stringify(result) });
}

/** Requeues a failed or empty-price item for another browser collection attempt. */
export async function retryStorefrontPriceItem(id: string, itemId: string): Promise<{ job: StorefrontPriceJob; item: StorefrontPriceQueueItem }> {
  return apiFetch(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/retry`, { method: "POST" });
}

/** Requeues every retryable failed or empty-price item in a collection job. */
export async function retryFailedStorefrontPriceItems(id: string): Promise<{ job: StorefrontPriceJob; retriedCount: number }> {
  return apiFetch(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}/retry-failed`, { method: "POST" });
}

/** Deletes only a failed or no-price item from a persisted collection job. */
export async function deleteStorefrontPriceItem(id: string, itemId: string): Promise<StorefrontPriceJob> {
  return apiFetch(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`, { method: "DELETE" });
}

/** Pauses, resumes, or cancels a persisted storefront price job. */
export async function updateStorefrontPriceJob(id: string, action: "pause" | "resume" | "cancel"): Promise<StorefrontPriceJob> {
  return apiFetch(`/api/operations/storefront-prices/jobs/${encodeURIComponent(id)}/${action}`, { method: "POST" });
}

/** Reads the newest saved front-end price snapshot for each product. */
export async function fetchLatestStorefrontPrices(input: {
  storeId: string;
  search?: string;
  page?: number;
  pageSize?: number;
  frontPrice?: "all" | "available" | "missing";
  difference?: "all" | "higher" | "lower" | "equal" | "unavailable";
  sort?: "latest" | "differenceDesc" | "differenceAsc" | "discountDesc" | "discountAsc" | "greenDesc" | "greenAsc" | "backendDesc" | "backendAsc";
}): Promise<{ items: StorefrontPriceSnapshot[]; total: number }> {
  const params = new URLSearchParams({
    storeId: input.storeId,
    search: input.search ?? "",
    page: String(input.page ?? 1),
    pageSize: String(input.pageSize ?? 100),
    frontPrice: input.frontPrice ?? "all",
    difference: input.difference ?? "all",
    sort: input.sort ?? "latest",
  });
  return apiFetch(`/api/operations/storefront-prices/latest?${params.toString()}`);
}

/** Reads saved price snapshots for one Seller product. */
export async function fetchStorefrontPriceHistory(input: { storeId: string; productId: string }): Promise<StorefrontPriceSnapshot[]> {
  const params = new URLSearchParams(input);
  return (await apiFetch<{ items: StorefrontPriceSnapshot[] }>(`/api/operations/storefront-prices/history?${params.toString()}`)).items;
}

export interface OnlineProductUpdateResult { updated?: string[]; archived?: string[]; skipped: Array<{ productId: string; reason: string }> }

/** Reads the warehouses available to the selected Ozon account. */
export async function fetchOnlineProductWarehouses(storeId: string): Promise<Array<{ id: string; name: string }>> {
  const params = new URLSearchParams({ storeId });
  const result = await apiFetch<{ items: Array<{ id: string; name: string }> }>(`/api/selection/publish/online-products/warehouses?${params.toString()}`);
  return result.items;
}

/** Updates selected Ozon card prices after the user confirms the item list. */
export async function updateOnlineProductPrices(input: { storeId: string; edits: Array<{ productId: string; price: string; oldPrice?: string; minimumPrice?: string }> }): Promise<OnlineProductUpdateResult> {
  return apiFetch("/api/selection/publish/online-products/prices", { method: "POST", body: JSON.stringify(input) });
}

/** Updates selected Ozon warehouse stock after the user confirms the target. */
export async function updateOnlineProductStocks(input: { storeId: string; warehouseId: string; items: Array<{ productId: string; stock: number }> }): Promise<OnlineProductUpdateResult> {
  return apiFetch("/api/selection/publish/online-products/stocks", { method: "POST", body: JSON.stringify(input) });
}

/** Archives selected online products after a separate confirmation. */
export async function archiveOnlineProducts(input: { storeId: string; productIds: string[] }): Promise<OnlineProductUpdateResult> {
  return apiFetch("/api/selection/publish/online-products/archive", { method: "POST", body: JSON.stringify(input) });
}

/** Saves source-product navigation links inside GMV only. */
export async function updateOnlineProductSourceLinks(input: { storeId: string; edits: Array<{ productId: string; sourceUrl: string }> }): Promise<{ updated: string[] }> {
  return apiFetch("/api/selection/publish/online-products/source-links", { method: "POST", body: JSON.stringify(input) });
}

export interface PublishProductModels {
  textModel: string;
  imageModel: string;
}

export interface PublishDistributionResult {
  submitted: Array<{ sourceTaskId: string; targetStoreId: string; taskId: string; status: string }>;
  skipped: Array<{ sourceTaskId: string; targetStoreId: string; reason: string }>;
}

/** Creates separately tracked target-store tasks after the distribution confirmation dialog. */
export async function submitPublishDistribution(sourceTaskIds: string[], targetStoreIds: string[]): Promise<PublishDistributionResult> {
  return apiFetch("/api/selection/publish/distribution/submit", { method: "POST", body: JSON.stringify({ sourceTaskIds, targetStoreIds }) });
}

export async function fetchPublishProductModels(): Promise<PublishProductModels> {
  return apiFetch("/api/selection/publish/models");
}

export async function updatePublishProductModels(models: PublishProductModels): Promise<PublishProductModels> {
  return apiFetch("/api/selection/publish/models", { method: "PUT", body: JSON.stringify(models) });
}

export async function fetchResellTaskDetail(id: string): Promise<ResellTaskDetailView> {
  return apiFetch(`/api/selection/publish/tasks/${encodeURIComponent(id)}`);
}

export async function retryResellTask(id: string): Promise<ResellTaskView> {
  return apiFetch(`/api/selection/publish/tasks/${encodeURIComponent(id)}/retry`, { method: "POST" });
}

/** Applies inventory to an already-created FBS/rFBS product without re-importing it. */
export async function setResellTaskStock(id: string): Promise<ResellTaskView> {
  return apiFetch(`/api/selection/publish/tasks/${encodeURIComponent(id)}/stock`, { method: "POST" });
}

/** Removes a terminal failed publish task and its cascaded local history. */
export async function deleteResellTask(id: string): Promise<void> {
  await apiFetch(`/api/selection/publish/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function previewPublishPackage(files: File[]): Promise<{
  productCount: number;
  imageCount: number;
  products: Array<{ sku: string; title: string; imageCount: number; missingFields: string[] }>;
  errors: string[];
}> {
  const body = new FormData();
  files.forEach((file) => body.append("files", file, file.webkitRelativePath || file.name));
  return apiFetch("/api/selection/publish/sources/preview", { method: "POST", body });
}

export async function createPublishDraft(input: {
  sourceType: PublishSourceType;
  sourceSku: string;
  title?: string | null;
  sourceSnapshot: ResellSourceView;
  fieldOverrides?: Record<string, unknown>;
  variants?: PublishVariantDraft[];
  workflowStage?: PublishDraftStage;
}): Promise<PublishDraftView> {
  return apiFetch("/api/selection/publish/sources/import", { method: "POST", body: JSON.stringify(input) });
}

export async function fetchPublishDrafts(stage?: PublishDraftStage): Promise<PublishDraftView[]> {
  const query = stage ? `?stage=${encodeURIComponent(stage)}` : "";
  return apiFetch(`/api/selection/publish/sources${query}`);
}

export async function fetchPublishDraft(id: string): Promise<PublishDraftView> {
  return apiFetch(`/api/selection/publish/sources/${encodeURIComponent(id)}`);
}

export async function enrichPublishSource(input: {
  storeId: string;
  sourceType: PublishSourceType;
  sourceSku: string;
  sourceSnapshot: ResellSourceView;
}): Promise<ResellSourceView> {
  return apiFetch("/api/selection/publish/sources/enrich", { method: "POST", body: JSON.stringify(input) });
}

export async function updatePublishDraft(id: string, input: Partial<Parameters<typeof createPublishDraft>[0]>): Promise<PublishDraftView> {
  return apiFetch(`/api/selection/publish/drafts/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) });
}

export async function deletePublishDraft(id: string): Promise<void> {
  await apiFetch(`/api/selection/publish/drafts/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface PublishBatchSubmitResult {
  submitted: Array<{ draftId: string; title: string | null; tasks: Array<{ variantId: string; taskId: string; status: string }> }>;
  skipped: Array<{ draftId: string; title: string | null; reason: string }>;
}

/** Submits selected, fully preflighted product groups for human-confirmed listing. */
export async function submitPublishDraftsBatch(draftIds: string[]): Promise<PublishBatchSubmitResult> {
  return apiFetch("/api/selection/publish/drafts/batch-submit", { method: "POST", body: JSON.stringify({ draftIds }) });
}

export async function preflightPublish(input: ResellPreflightInput): Promise<ResellPreflightView> {
  return apiFetch("/api/selection/publish/preflight", { method: "POST", body: JSON.stringify(input) });
}

export async function createPublishTask(input: ResellPreflightInput): Promise<ResellTaskView> {
  return apiFetch("/api/selection/publish/tasks", { method: "POST", body: JSON.stringify(input) });
}

export async function fetchImageStorageSettings(): Promise<ImageStorageView> {
  return apiFetch("/api/settings/image-storage");
}

export async function updateImageStorageSettings(accessKeyId: string, accessKeySecret: string): Promise<ImageStorageView> {
  return apiFetch("/api/settings/image-storage", { method: "PUT", body: JSON.stringify({ accessKeyId, accessKeySecret }) });
}

export async function testImageStorageSettings(): Promise<{ ok: boolean; message: string }> {
  return apiFetch("/api/settings/image-storage/test", { method: "POST" });
}

export async function uploadResellImage(file: File): Promise<ResellImageUploadView> {
  const form = new FormData();
  form.append("file", file, file.name);
  return apiFetch("/api/selection/resell/images/upload", { method: "POST", body: form });
}

export async function deleteResellImage(id: string): Promise<void> {
  await apiFetch(`/api/selection/resell/images/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function fetchSelectionMarketProducts(filters: {
  page: number;
  pageSize: number;
  sort: SelectionMarketProductSort;
  search?: string | undefined;
  categoryLevel1?: string | undefined;
  categoryLevel3?: string | undefined;
  productFlag?: string | undefined;
  minimumPrice?: number | undefined;
  maximumPrice?: number | undefined;
}): Promise<SelectionMarketProductPage> {
  if (DEMO_MODE) {
    return { items: demoSelectionMarketProducts, facets: demoSelectionMarketFacets, page: 1, pageSize: filters.pageSize, total: demoSelectionMarketProducts.length };
  }
  const params = new URLSearchParams({ page: String(filters.page), pageSize: String(filters.pageSize), sort: filters.sort });
  for (const [key, value] of Object.entries(filters)) {
    if (key !== "page" && key !== "pageSize" && key !== "sort" && value !== undefined && value !== "") {
      params.set(key, String(value));
    }
  }
  return apiFetch(`/api/selection/products?${params.toString()}`);
}

export async function fetchSelectionMarketProduct(id: string): Promise<SelectionMarketProductDetail> {
  if (DEMO_MODE) {
    const product = demoSelectionMarketProductDetails.find((item) => item.id === id);
    if (!product) {
      throw new Error("热销商品不存在");
    }
    return product;
  }
  return apiFetch(`/api/selection/products/${encodeURIComponent(id)}`);
}

export async function fetchSelectionCandidates(filters: {
  status?: SelectionCandidateStatus | undefined;
  search?: string | undefined;
} = {}): Promise<SelectionCandidate[]> {
  if (DEMO_MODE) {
    return demoSelectionCandidates.filter((candidate) => !filters.status || candidate.status === filters.status);
  }
  const params = new URLSearchParams();
  if (filters.status) {
    params.set("status", filters.status);
  }
  if (filters.search) {
    params.set("search", filters.search);
  }
  const query = params.size > 0 ? `?${params.toString()}` : "";
  return apiFetch(`/api/selection/candidates${query}`);
}

export async function createSelectionCandidate(input: SelectionCandidateCreateInput): Promise<SelectionCandidate> {
  if (DEMO_MODE) {
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(), name: input.name, ozonUrl: input.ozonUrl ?? null,
      category: input.category ?? null,
      targetPrice: input.targetPrice ? { amount: input.targetPrice, currency: "RUB" } : null,
      status: "watching", decisionReason: null, note: input.note ?? null, keyword: null, marketProduct: null,
      createdAt: now, updatedAt: now,
    };
  }
  return apiFetch("/api/selection/candidates", { method: "POST", body: JSON.stringify(input) });
}

export async function updateSelectionCandidate(
  id: string,
  input: SelectionCandidateUpdateInput,
): Promise<SelectionCandidate> {
  if (DEMO_MODE) {
    const current = demoSelectionCandidates.find((candidate) => candidate.id === id);
    if (!current) {
      throw new Error("候选商品不存在");
    }
    return { ...current, ...input, updatedAt: new Date().toISOString() } as SelectionCandidate;
  }
  return apiFetch(`/api/selection/candidates/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export async function fetchWordstatSettings(): Promise<WordstatSettingsView> {
  return DEMO_MODE
    ? { configured: true, folderId: "demo-folder", hasApiKey: true }
    : apiFetch("/api/selection/sources/wordstat");
}

export async function updateWordstatSettings(folderId: string, apiKey?: string): Promise<WordstatSettingsView> {
  return apiFetch("/api/selection/sources/wordstat", {
    method: "PUT",
    body: JSON.stringify({ folderId, ...(apiKey ? { apiKey } : {}) }),
  });
}

export async function testWordstatSettings(): Promise<void> {
  if (!DEMO_MODE) {
    await apiFetch("/api/selection/sources/wordstat/test", { method: "POST" });
  }
}

export async function fetchWordstatJobs(): Promise<WordstatJobView[]> {
  return DEMO_MODE ? [] : apiFetch("/api/selection/wordstat/jobs");
}

export async function createWordstatJob(keywordIds: string[], force = false): Promise<WordstatJobView> {
  return apiFetch("/api/selection/wordstat/jobs", {
    method: "POST",
    body: JSON.stringify({ keywordIds, force }),
  });
}

export interface SelectionCategoryFilters {
  page: number;
  pageSize: number;
  periodDays: SelectionCategoryPeriod;
  sort: SelectionCategorySort;
  search?: string | undefined;
  categoryLevel1Id?: string | undefined;
  minimumPrice?: number | undefined;
  maximumPrice?: number | undefined;
  minimumGmv?: number | undefined;
  maximumGmv?: number | undefined;
  minimumGrowth?: number | undefined;
  maximumGrowth?: number | undefined;
  maximumSellerCount?: number | undefined;
  minimumBuyoutRate?: number | undefined;
  maximumLeaderShare?: number | undefined;
}

export async function fetchSelectionCategories(filters: SelectionCategoryFilters): Promise<SelectionCategoryPage> {
  if (DEMO_MODE) {
    return demoSelectionCategoryPage(filters.periodDays);
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") {
      params.set(key, String(value));
    }
  }
  return apiFetch(`/api/selection/categories?${params.toString()}`);
}

export async function fetchSelectionCategoryOverview(
  periodDays: SelectionCategoryPeriod,
): Promise<SelectionCategoryOverview> {
  if (DEMO_MODE) {
    const page = demoSelectionCategoryPage(periodDays);
    return {
      snapshotId: page.snapshotId,
      collectedAt: page.collectedAt,
      source: "cloud",
      periodDays,
      categoryCount: page.total,
      totalGmv: { amount: String(page.items.reduce((sum, item) => sum + Number(item.gmv.amount), 0)), currency: "RUB" },
      totalOrderedUnits: page.items.reduce((sum, item) => sum + item.orderedUnits, 0),
      summaries: page.facets.categoryLevel1.map((facet) => ({
        ...facet,
        categoryCount: page.items.filter((item) => item.categoryLevel1Id === facet.id).length,
        gmv: { amount: String(page.items.filter((item) => item.categoryLevel1Id === facet.id).reduce((sum, item) => sum + Number(item.gmv.amount), 0)), currency: "RUB" },
        orderedUnits: page.items.filter((item) => item.categoryLevel1Id === facet.id).reduce((sum, item) => sum + item.orderedUnits, 0),
      })),
    };
  }
  return apiFetch(`/api/selection/categories/overview?periodDays=${periodDays}`);
}

export async function fetchSelectionCategorySync(): Promise<SelectionCategorySyncView> {
  if (DEMO_MODE) {
    return { id: null, status: "idle", totalSteps: 62, completedSteps: 62, currentCategory: null, error: null, cloudPublished: true, startedAt: null, finishedAt: null };
  }
  return apiFetch("/api/selection/categories/sync");
}

export async function startSelectionCategorySync(): Promise<SelectionCategorySyncView> {
  return apiFetch("/api/selection/categories/sync", { method: "POST" });
}

export async function refreshSelectionCategoriesFromCloud(): Promise<SelectionCategorySyncView> {
  return apiFetch("/api/selection/categories/cloud-refresh", { method: "POST" });
}

export async function fetchSelectionCategorySettings(): Promise<SelectionCategorySourceSettingsView> {
  if (DEMO_MODE) {
    return { collectorEnabled: false, opencliPath: "/usr/local/bin/opencli", cloudBaseUrl: "https://categories.example.com", hasUploadToken: false };
  }
  return apiFetch("/api/selection/sources/categories");
}

export async function updateSelectionCategorySettings(
  input: SelectionCategorySourceSettingsInput,
): Promise<SelectionCategorySourceSettingsView> {
  return apiFetch("/api/selection/sources/categories", { method: "PUT", body: JSON.stringify(input) });
}

export interface SelectionProductRankingFilters {
  page: number;
  pageSize: number;
  periodDays: SelectionCategoryPeriod;
  sort: SelectionMarketRankingSort;
  search?: string | undefined;
  categoryId?: string | undefined;
  minimumPrice?: number | undefined;
  maximumPrice?: number | undefined;
}

export async function fetchSelectionProductRankings(
  filters: SelectionProductRankingFilters,
): Promise<SelectionMarketProductRankingPage> {
  if (DEMO_MODE) {
    const items = demoSelectionProductRankings.filter((item) => (
      (!filters.search || `${item.name} ${item.brand} ${item.seller} ${item.categoryLevel1} ${item.categoryLevel3}`.toLocaleLowerCase("ru-RU").includes(filters.search.toLocaleLowerCase("ru-RU")))
      && (!filters.categoryId || item.scopeCategoryId === filters.categoryId)
    ));
    return {
      items, facets: demoSelectionMarketFacets, page: 1, pageSize: filters.pageSize, total: items.length,
      periodDays: filters.periodDays, scope: filters.categoryId ? "category" : "global",
      categoryId: filters.categoryId ?? null, snapshotId: "demo-discovery-snapshot", collectedAt: "2026-08-12T00:00:00.000Z",
    };
  }
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== "") params.set(key, String(value));
  });
  return apiFetch(`/api/selection/rankings/products?${params.toString()}`);
}

export async function fetchSelectionProductRanking(id: string): Promise<SelectionMarketProductRankingDetail> {
  if (DEMO_MODE) {
    const product = demoSelectionProductRankingDetails.find((item) => item.id === id);
    if (!product) throw new Error("热销商品不存在");
    return product;
  }
  return apiFetch(`/api/selection/rankings/products/${encodeURIComponent(id)}`);
}

export interface SelectionMarketQueryFilters {
  page: number;
  pageSize: number;
  sort: SelectionMarketQuerySort;
  search?: string | undefined;
  groupName?: string | undefined;
  categoryId?: string | undefined;
  minimumSearchCount?: number | undefined;
  minimumCartRate?: number | undefined;
  minimumOrderRate?: number | undefined;
  maximumCompetition?: number | undefined;
}

export async function fetchSelectionMarketQueries(
  filters: SelectionMarketQueryFilters,
): Promise<SelectionMarketQueryPage> {
  if (DEMO_MODE) {
    const items = demoSelectionMarketQueries.filter((item) => (
      (!filters.search || item.phrase.toLocaleLowerCase("ru-RU").includes(filters.search.toLocaleLowerCase("ru-RU")))
      && (!filters.groupName || item.groupName === filters.groupName)
    ));
    return {
      items, groups: ["Красота и здоровье"], page: 1, pageSize: filters.pageSize, total: items.length,
      periodDays: 7, scope: filters.categoryId || filters.groupName ? "group" : "global",
      categoryId: filters.categoryId ?? null,
      categoryLink: filters.categoryId ? demoSelectionCategoryLink : null,
      snapshotId: "demo-discovery-snapshot", collectedAt: "2026-08-12T00:00:00.000Z",
    };
  }
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== "") params.set(key, String(value));
  });
  return apiFetch(`/api/selection/rankings/queries?${params.toString()}`);
}

export async function fetchSelectionMarketQuery(id: string): Promise<SelectionMarketQueryDetail> {
  if (DEMO_MODE) {
    const query = demoSelectionMarketQueries.find((item) => item.id === id);
    if (!query) throw new Error("热搜词不存在");
    return { ...query, wordstat: null };
  }
  return apiFetch(`/api/selection/rankings/queries/${encodeURIComponent(id)}`);
}

export async function fetchSelectionDiscoverySync(): Promise<SelectionDiscoverySyncJob> {
  if (DEMO_MODE) return demoSelectionDiscoverySync;
  return apiFetch("/api/selection/discovery/sync");
}

export async function startSelectionDiscoverySync(): Promise<SelectionDiscoverySyncJob> {
  if (DEMO_MODE) return demoSelectionDiscoverySync;
  return apiFetch("/api/selection/discovery/sync", { method: "POST" });
}

export async function refreshSelectionDiscoveryFromCloud(): Promise<SelectionDiscoverySyncJob> {
  if (DEMO_MODE) return demoSelectionDiscoverySync;
  return apiFetch("/api/selection/discovery/cloud-refresh", { method: "POST" });
}

export async function fetchSelectionDiscoverySettings(): Promise<SelectionDiscoverySourceSettings> {
  if (DEMO_MODE) {
    return { collectorEnabled: false, opencliPath: "/usr/local/bin/opencli", cloudBaseUrl: "https://categories.example.com", hasUploadToken: false, estimatedDurationMinutes: [8, 15] };
  }
  return apiFetch("/api/selection/sources/discovery");
}

export async function updateSelectionDiscoverySettings(
  input: SelectionDiscoverySourceSettingsInput,
): Promise<SelectionDiscoverySourceSettings> {
  return apiFetch("/api/selection/sources/discovery", { method: "PUT", body: JSON.stringify(input) });
}

function demoSelectionCategoryPage(periodDays: SelectionCategoryPeriod): SelectionCategoryPage {
  const categories = [
    ["93055", "裤子", "15621031", "服装", 5_229_481_281, 0.23, 1_776_836, 2943, 15_262, 0.807, 0.076],
    ["91248", "运动鞋", "15621032", "鞋类", 4_638_292_467, 0.16, 1_181_016, 3927, 11_042, 0.793, 0.258],
    ["17028764", "果汁、水、饮料", "17027496", "食品", 2_252_953_076, 0.0298, 3_512_371, 641, 8171, 0.9659, 0.3332],
    ["95139", "智能手机", "15621042", "电子产品", 2_731_878_671, -0.32, 97_320, 28_071, 1148, 0.85, 0.346],
  ] as const;
  const items = categories.map(([id, name, categoryLevel1Id, categoryLevel1Name, gmv, growth, units, price, sellers, buyout, leader]) => ({
    id, name, categoryLevel1Id, categoryLevel1Name, periodDays,
    gmv: { amount: String(periodDays === 7 ? gmv : gmv * 3.7), currency: "RUB" },
    gmvGrowth: growth, orderedUnits: periodDays === 7 ? units : Math.round(units * 3.7),
    averagePrice: { amount: String(price), currency: "RUB" }, averagePriceGrowth: -0.01,
    sellerCount: sellers, brandCount: Math.round(sellers * 0.3), clusterCount: 0,
    buyoutRate: buyout, topFiveSellerShare: leader, categoryShare: 0.01,
    rating: 4.7, maximumRating: 5,
  }));
  const facets = [...new Map(items.map((item) => [item.categoryLevel1Id, { id: item.categoryLevel1Id, name: item.categoryLevel1Name }])).values()];
  return { items, facets: { categoryLevel1: facets }, page: 1, pageSize: 50, total: items.length, snapshotId: "demo-category-snapshot", collectedAt: "2026-08-12T00:00:00.000Z" };
}

const demoSelectionKeywords: SelectionKeywordPage["items"] = [
  { id: "demo-keyword-1", phrase: "органайзер для кухни", snapshotDate: "2026-08-10", searchCount: 12400, cartRate: 0.186, orderRate: 0.072, averagePrice: { amount: "1699.00", currency: "RUB" }, demandScore: 92, wordstatStatus: "ready" },
  { id: "demo-keyword-2", phrase: "полка для ванной", snapshotDate: "2026-08-10", searchCount: 8600, cartRate: 0.151, orderRate: 0.058, averagePrice: { amount: "1290.00", currency: "RUB" }, demandScore: 78, wordstatStatus: "missing" },
];
const demoSelectionKeywordDetails: SelectionKeywordDetail[] = demoSelectionKeywords.map((keyword, index) => ({
  ...keyword,
  wordstat: index === 0 ? {
    fetchedAt: new Date().toISOString(), totalCount30d: 38600, growth3m: 0.24, growth12m: 0.41, trend: "rising",
    topRequests: [{ phrase: keyword.phrase, count: 38600 }],
    associations: [{ phrase: "хранение на кухне", count: 9200 }],
    dynamics: Array.from({ length: 12 }, (_, point) => ({
      date: new Date(Date.UTC(2025, 8 + point, 1)).toISOString(),
      count: 1200 + point * 140,
      share: 0.01,
    })),
  } : null,
}));
const demoSelectionCandidates: SelectionCandidate[] = [];
const demoSelectionMarketProducts: SelectionMarketProductPage["items"] = [{
  id: "demo-product-1", ozonProductId: "1710550744", name: "VOIS Hair Shampoo, 2000 ml",
  ozonUrl: "https://www.ozon.ru/product/1710550744", seller: "VOIS", brand: "VOIS",
  categoryLevel1: "Beauty & Hygiene", categoryLevel3: "洗发水", productFlags: ["Лидер по продажам"],
  snapshotDate: "2026-08-11", reportPeriodDays: 28,
  orderedAmount: { amount: "82753618.00", currency: "RUB" }, turnoverGrowth: 0.33,
  orderedUnits: 79193, averagePrice: { amount: "1045.00", currency: "RUB" },
  impressionToOrderRate: 0.042, missedSales: 0, outOfStockDays: 4,
}];
const demoSelectionMarketFacets: SelectionMarketProductPage["facets"] = {
  categoryLevel1: ["Beauty & Hygiene"], categoryLevel3: ["洗发水"], productFlags: ["Лидер по продажам"],
};
const demoSelectionMarketProductDetails: SelectionMarketProductDetail[] = demoSelectionMarketProducts.map((product) => {
  const snapshot = {
    ...product, minimumPrice: { amount: "999.00", currency: "RUB" as const }, purchaseRate: 0.911,
    dailySalesAmount: { amount: "2357414.00", currency: "RUB" as const }, dailySalesUnits: 2269,
    endingInventoryUnits: 179251, fulfillmentScheme: "FBO", volumeLiters: 6.5, impressions: 4820000,
    searchCatalogViews: 1200000, cardViews: 840000, searchCatalogCartRate: 0.132, cardCartRate: 0.168,
    promotionDiscountRate: 0.12, promotedOrderShare: 0.64, promotionDays: 24, advertisedDays: 27,
    advertisingCostShare: 0.083, productCardCreatedDate: "2024-09-10",
  };
  return { ...snapshot, history: [snapshot] };
});
const demoSelectionProductRankings: SelectionMarketProductRankingPage["items"] = demoSelectionMarketProducts.map((product) => ({
  ...product, photoUrl: null, rank: 1, scope: "global", scopeCategoryId: null, stock: 179251,
}));
const demoSelectionProductRankingDetails: SelectionMarketProductRankingDetail[] = demoSelectionProductRankings.map((product) => ({
  ...product, minimumPrice: { amount: "999.00", currency: "RUB" }, purchaseRate: 0.911,
  stock: 179251, fboStock: 170000, fbsStock: 9251, fulfillmentScheme: "FBO", volumeLiters: 6.5,
  impressions: 4820000, searchViews: 1200000, cardViews: 840000, searchToCartRate: 0.132,
  cardToCartRate: 0.168, promotionDiscountRate: 0.12, promotedOrderShare: 0.64,
  promotionDays: 24, advertisedDays: 27, advertisingCostShare: 0.083, productCardCreatedDate: "2024-09-10",
}));
const demoSelectionMarketQueries: SelectionMarketQueryPage["items"] = [{
  id: "demo-keyword-1", phrase: "органайзер для кухни", rank: 1, scope: "global", groupName: null,
  searchCount: 12400, searchesWithCart: 2306, cartRate: 0.186, orderedUnits: 893, orderRate: 0.072,
  orderedAmount: { amount: "1517187.00", currency: "RUB" }, averagePrice: { amount: "1699.00", currency: "RUB" },
  productViews: 41600, competingSellers: 318, noInteractionCount: 2108, noInteractionRate: 0.17,
  noResultCount: 62, noResultRate: 0.005, averageProductCount: 186, wordstatStatus: "ready",
}];
const demoSelectionCategoryLink = {
  categoryId: "93950", categoryName: "洗发水", categoryLevel1Id: "17027489", categoryLevel1Name: "美容和卫生",
  productTypeIds: ["93950"], queryGroups: ["Красота и здоровье"], queryScope: "category_level_1" as const,
};
const demoSelectionDiscoverySync: SelectionDiscoverySyncJob = {
  id: "demo-discovery-job", source: "collector", status: "completed", stage: "publishing", totalSteps: 320, completedSteps: 320,
  currentItem: null, stageProgress: {
    categories: { completed: 62, total: 62 }, products: { completed: 57, total: 57 }, queries: { completed: 201, total: 201 },
  },
  error: null, cloudPublished: true, resumable: false,
  startedAt: "2026-08-12T00:00:00.000Z", finishedAt: "2026-08-12T00:31:00.000Z",
};
const demoSelectionImports: SelectionImportView[] = [{
  id: "demo-import-1", kind: "keyword", fileName: "ozon-popular-queries.xlsx", snapshotDate: "2026-08-10",
  sheetName: "热门查询", reportPeriodDays: null, validRows: 120, skippedRows: 2, createdAt: new Date().toISOString(),
}];
const demoSelectionOverview: SelectionOverview = {
  keywordCount: 120,
  scoredKeywordCount: 118,
  marketProductCount: 1,
  latestMarketProductSnapshotDate: "2026-08-11",
  wordstatReadyCount: 36,
  candidateCounts: { watching: 5, recommended: 2, rejected: 3 },
  lastImportAt: new Date().toISOString(),
};

const demoAiApplications: AiApplicationView[] = [
  { id: "general-chat", name: "日常聊天", description: "不依赖商品资料的通用 AI 对话。", status: "enabled" },
  { id: "product-image-prompt", name: "商品生图提示词", description: "根据商品资料生成多套结构化生图提示词。", status: "enabled" },
  { id: "product-image-generate", name: "商品图片生成", description: "基于商品资料生成并编辑商品图片。", status: "coming_soon" },
  { id: "product-copy", name: "商品文案生成", description: "生成适合目标市场的商品标题、卖点和描述。", status: "coming_soon" },
  { id: "product-listing", name: "商品自动上架", description: "校验并准备商品草稿，提交前保留人工审批。", status: "coming_soon" },
];
const demoAiConversations: AiConversationView[] = [];

export async function fetchAiApplications(): Promise<{ applications: AiApplicationView[] }> {
  return DEMO_MODE ? { applications: demoAiApplications } : apiFetch("/api/ai/apps");
}

export async function fetchAiRelayStatus(): Promise<AiRelayStatusView> {
  return DEMO_MODE ? { available: true, modelAlias: "text.quality" } : apiFetch("/api/ai/status");
}

export async function fetchAiSources(): Promise<{ sources: AiProductSourceView[] }> {
  return DEMO_MODE ? { sources: [] } : apiFetch("/api/ai/sources");
}

export async function fetchAiConversations(): Promise<AiConversationView[]> {
  return DEMO_MODE ? demoAiConversations : apiFetch("/api/ai/conversations");
}

export async function fetchAiConversation(id: string): Promise<AiConversationView> {
  if (DEMO_MODE) {
    const conversation = demoAiConversations.find((item) => item.id === id);
    if (!conversation) throw new Error("对话不存在");
    return conversation;
  }
  return apiFetch(`/api/ai/conversations/${encodeURIComponent(id)}`);
}

export async function createAiConversation(input: { applicationId: string; productContext: AiProductContext }): Promise<AiConversationView> {
  if (DEMO_MODE) {
    const now = Date.now();
    const conversation: AiConversationView = { id: crypto.randomUUID(), applicationId: input.applicationId, title: input.productContext.name || (input.applicationId === "general-chat" ? "日常聊天" : "商品生图提示词"), productContext: input.productContext, createdBy: "demo", createdAtMs: now, updatedAtMs: now, messages: [] };
    demoAiConversations.unshift(conversation);
    return conversation;
  }
  return apiFetch("/api/ai/conversations", { method: "POST", body: JSON.stringify(input) });
}

export interface AiConversationStreamHandlers {
  onEvent: (event: AiConversationStreamEvent) => void;
  signal?: AbortSignal;
}

/** Streams one AI conversation response and forwards typed server events to the workbench. */
export async function streamAiConversationMessage(id: string, content: string, handlers: AiConversationStreamHandlers): Promise<void> {
  if (DEMO_MODE) {
    const conversation = demoAiConversations.find((item) => item.id === id);
    if (!conversation) throw new Error("对话不存在");
    const now = Date.now();
    const userMessage = { id: crypto.randomUUID(), conversationId: id, role: "user" as const, content: { text: content }, runId: null, createdAtMs: now };
    conversation.messages.push(userMessage);
    handlers.onEvent({ type: "run_started", data: { runId: crypto.randomUUID() } });
    handlers.onEvent({ type: "user_message", data: { message: userMessage } });
    handlers.onEvent({ type: "status", data: { status: "thinking", label: "正在思考…" } });
    const assistantContent = conversation.applicationId === "general-chat"
      ? { text: "你好，我可以陪你进行日常聊天。" as const }
      : { candidates: [1, 2, 3].map((index) => ({ prompt: `Commercial e-commerce photo of ${conversation.productContext.name}, lifestyle scene ${index}, ${conversation.productContext.style}, ${conversation.productContext.aspectRatio}`, negativePrompt: "distorted product, changed shape, changed color, text, watermark", subjectProtection: ["保持商品原始颜色", "不得改变商品结构"], composition: "Product-centered balanced composition", lighting: "Soft natural studio lighting", background: "Clean lifestyle background suitable for the target market", style: conversation.productContext.style, aspectRatio: conversation.productContext.aspectRatio, intendedUse: conversation.productContext.imagePurpose, warnings: [] })) };
    if ("text" in assistantContent) {
      for (const character of assistantContent.text) {
        await waitForDemoChunk(handlers.signal);
        handlers.onEvent({ type: "delta", data: { text: character } });
      }
    }
    conversation.messages.push({ id: crypto.randomUUID(), conversationId: id, role: "assistant", content: assistantContent, runId: null, createdAtMs: Date.now() });
    conversation.updatedAtMs = now;
    handlers.onEvent({ type: "completed", data: { conversation } });
    return;
  }

  const response = await fetch(`/api/ai/conversations/${encodeURIComponent(id)}/messages`, {
    method: "POST",
    headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
    ...(handlers.signal ? { signal: handlers.signal } : {}),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string; [key: string]: unknown } | null;
    throw new ApiRequestError(body?.message ?? `请求失败（${response.status}）`, response.status, body);
  }
  if (!response.body) throw new Error("AI Relay 没有返回流式内容");
  await consumeAiEventStream(response.body, handlers.onEvent);
}

async function consumeAiEventStream(body: ReadableStream<Uint8Array>, onEvent: (event: AiConversationStreamEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType = "message";
  let eventData = "";
  const dispatch = (): void => {
    if (!eventData) return;
    const parsed = JSON.parse(eventData) as unknown;
    onEvent({ type: eventType, data: parsed } as AiConversationStreamEvent);
    eventType = "message";
    eventData = "";
  };
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line) dispatch();
        else if (line.startsWith("event:")) eventType = line.slice(6).trim();
        else if (line.startsWith("data:")) eventData += `${line.slice(5).trim()}\n`;
      }
    }
    buffer += decoder.decode();
    if (buffer) {
      if (buffer.startsWith("data:")) eventData += buffer.slice(5).trim();
      dispatch();
    }
  } finally {
    reader.releaseLock();
  }
}

async function waitForDemoChunk(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException("The request was aborted", "AbortError");
  await new Promise((resolve) => window.setTimeout(resolve, 18));
}

export const buyerMessages = {
  list: () => apiFetch<BuyerMessageTask[]>("/api/buyer-messages"),
  detail: (id: string, page: number, filter: string) =>
    apiFetch<BuyerMessageDetail>(`/api/buyer-messages/${id}?page=${page}&filter=${filter}`),
  create: (body: FormData) => apiFetch<{ id: string }>("/api/buyer-messages", { method: "POST", body }),
  edit: (id: string, revision: number, body: FormData) =>
    apiFetch<{ id: string }>(`/api/buyer-messages/${id}?revision=${revision}`, { method: "PATCH", body }),
  remove: (id: string, revision: number) =>
    apiFetch<void>(`/api/buyer-messages/${id}?revision=${revision}`, { method: "DELETE" }),
  skip: (id: string, revision: number, row: number) =>
    apiFetch<{ ok: true }>(`/api/buyer-messages/${id}/skip?revision=${revision}`, { method: "POST", body: JSON.stringify({ row }) }),
  control: (id: string, revision: number, action: BuyerMessageAction) =>
    apiFetch<{ ok: true }>(`/api/buyer-messages/${id}?revision=${revision}`, { method: "POST", body: JSON.stringify({ action }) }),
};
