export const fulfillmentModes = ["FBO", "FBS", "RFBS"] as const;
export type FulfillmentMode = (typeof fulfillmentModes)[number];

export const storePlatforms = ["ozon", "wildberries"] as const;
export type StorePlatform = (typeof storePlatforms)[number];

export type WildberriesFulfillmentMode = "FBW" | "FBS" | "DBW" | "DBS" | "EDBS" | "C&C";

export interface StoreCapabilities {
  orders: boolean;
  sales: boolean;
  balance: boolean;
  notifications: boolean;
  inventory: boolean;
  writeOperations: boolean;
}

export const dashboardRanges = ["today", "yesterday", "7d", "30d", "custom"] as const;
export type DashboardRange = (typeof dashboardRanges)[number];

export type SyncHealth = "healthy" | "delayed" | "error" | "never";

export interface Money {
  amount: string;
  currency: string;
}

export interface StoreView {
  id: string;
  name: string;
  platform: StorePlatform;
  externalStoreId: string | null;
  credentialExpiresAt?: string | null;
  capabilities: StoreCapabilities;
  clientId: string;
  color: string;
  enabled: boolean;
  inventoryMonitorEnabled: boolean;
  fulfillmentModes: FulfillmentMode[];
  apiKeyExpiresAt: string | null;
  lastSyncStartedAt: string | null;
  lastSyncFinishedAt: string | null;
  lastSyncError: string | null;
  syncHealth: SyncHealth;
}

/** Safe store fields used by the read-only wallboard filters. */
export interface WallboardStoreOption {
  id: string;
  name: string;
  platform: StorePlatform;
  color: string;
}

export interface DashboardKpis {
  orders: number;
  gmv: Money[];
  averageOrderValue: Money[];
  cancelledOrders: number;
  cancelledGmv: Money[];
}

export interface DashboardComparison {
  label: string;
  previousOrders: number;
  previousGmv: Money[];
}

export interface DashboardStatusRange {
  from: string;
  to: string;
  label: string;
}

export type DashboardOrderStatus = "awaiting_shipment" | "in_transit" | "delivered" | "cancelled" | "other";

export interface DashboardOrderStatusCount {
  status: DashboardOrderStatus;
  count: number;
}

export interface DashboardHourlyOrders {
  hour: number;
  orders: number;
}

export interface DashboardDailyOrders {
  day: string;
  orders: number;
}

export interface DashboardTopProduct {
  sku: string;
  name: string;
  imageUrl: string | null;
  offerIds: string[];
  quantity: number;
  gmv: Money[];
}

export interface TimeSeriesPoint {
  bucket: string;
  label: string;
  orders: number;
  gmv: Money[];
  stores: StoreTimeSeriesValue[];
}

export interface StoreTimeSeriesValue {
  storeId: string;
  storeName: string;
  color: string;
  orders: number;
  gmv: Money[];
}

export interface StoreBreakdown {
  storeId: string;
  storeName: string;
  color: string;
  platform: StorePlatform;
  orders: number;
  gmv: Money[];
  orderSharePercent: number;
  gmvChangePercent: number | null;
}

export interface PlatformBreakdown {
  platform: StorePlatform;
  orders: number;
  gmv: Money[];
}

export interface RecentOrder {
  id: string;
  platform: StorePlatform;
  externalOrderId: string;
  postingNumber: string;
  storeId: string;
  storeName: string;
  storeColor: string;
  orderAt: string;
  amount: Money;
  itemCount: number;
  productNames: string[];
  imageUrl: string | null;
  fulfillment: string;
  status: string;
  cancelled: boolean;
}

export interface OrderSearchItem {
  id: string;
  platform: "ozon";
  externalOrderId: string;
  postingNumber: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  storeColor: string;
  orderAt: string;
  amount: Money;
  imageUrl: string | null;
  itemCount: number;
  productNames: string[];
  skus: string[];
  offerIds: string[];
  fulfillment: string;
  status: string;
  cancelled: boolean;
}

export interface OrderSearchPage {
  items: OrderSearchItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface OrderDetailItem {
  id: string;
  sku: string;
  offerId: string;
  name: string;
  imageUrl: string | null;
  quantity: number;
  unitPrice: Money;
  subtotal: Money;
}

export interface OrderDetail {
  id: string;
  platform: StorePlatform;
  externalOrderId: string;
  postingNumber: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  storeColor: string;
  orderAt: string;
  fulfillment: string;
  status: string;
  substatus: string | null;
  cancelled: boolean;
  cancelledAt: string | null;
  amount: Money;
  items: OrderDetailItem[];
}

export interface DashboardSnapshot {
  generatedAt: string;
  timezone: "Asia/Shanghai";
  range: DashboardRange;
  from: string;
  to: string;
  granularity: "30m" | "hour" | "day";
  kpis: DashboardKpis;
  comparison: DashboardComparison;
  statusRange: DashboardStatusRange;
  orderStatuses: DashboardOrderStatusCount[];
  hourlyOrders: DashboardHourlyOrders[];
  dailyOrders: DashboardDailyOrders[];
  timeDistributionMode: "hourly" | "daily";
  topProducts: DashboardTopProduct[];
  platforms: PlatformBreakdown[];
  timeSeries: TimeSeriesPoint[];
  previousTimeSeries: TimeSeriesPoint[];
  stores: StoreBreakdown[];
  recentOrders: RecentOrder[];
  sync: StoreView[];
}

export type StoreOperationsState = "ok" | "stale" | "permission_denied" | "unsupported" | "error";

export interface StoreOperationsStatus {
  state: StoreOperationsState;
  message: string | null;
  updatedAt: string | null;
}

export interface StoreBalanceView {
  status: StoreOperationsStatus;
  primary: Money | null;
  primaryLabel: "可用余额" | "期末余额";
  openingBalance: Money | null;
  closingBalance: Money | null;
  accrued: Money | null;
  payments: Money[];
}

export interface QuestionCountView {
  all: number;
  new: number;
  processed: number;
  unprocessed: number;
  viewed: number;
}

export interface BuyerQuestionView {
  id: string;
  storeId: string;
  storeName: string;
  storeColor: string;
  text: string;
  status: string;
  sku: string | null;
  productName: string | null;
  productUrl: string | null;
  questionLink: string | null;
  publishedAt: string | null;
  answersCount: number;
}

export interface StoreQuestionsView {
  status: StoreOperationsStatus;
  counts: QuestionCountView | null;
  latest: BuyerQuestionView[];
}

export interface StoreOperationsStoreView {
  storeId: string;
  storeName: string;
  storeColor: string;
  platform: StorePlatform;
  balance: StoreBalanceView;
  questions: StoreQuestionsView;
}

export interface WallboardBalanceStoreView {
  storeId: string;
  storeName: string;
  storeColor: string;
  platform: StorePlatform;
  balance: StoreBalanceView;
}

export interface WallboardBalanceSnapshot {
  generatedAt: string;
  rubPerCny: string | null;
  stores: WallboardBalanceStoreView[];
}

export interface StoreOperationsSnapshot {
  generatedAt: string;
  rubPerCny: string | null;
  stores: StoreOperationsStoreView[];
}

export const financeCategories = [
  "revenue",
  "commission",
  "logistics",
  "promotion",
  "returns",
  "other_direct",
  "shared",
  "unknown",
] as const;
export type FinanceCategory = (typeof financeCategories)[number];

export const financeOrderStatuses = [
  "awaiting_revenue",
  "direct_receivable",
  "pending_adjustments",
  "stable",
  "review",
] as const;
export type FinanceOrderStatus = (typeof financeOrderStatuses)[number];

export const financeCancellationStates = ["none", "no_revenue", "with_revenue"] as const;
export type FinanceCancellationState = (typeof financeCancellationStates)[number];

export interface FinanceMoneyBreakdown {
  sales: Money;
  commission: Money;
  logistics: Money;
  promotion: Money;
  returns: Money;
  otherDirect: Money;
  unknown: Money;
  directCosts: Money;
  directReceivable: Money;
  sharedCosts: Money;
  unknownAmount: Money;
}

export interface FinanceStoreSummary {
  storeId: string;
  storeName: string;
  storeColor: string;
  settlementCurrency: string | null;
  orderCurrency: string | null;
  orderCount: number;
  salesQuantity: number;
  skuCount: number;
  breakdown: FinanceMoneyBreakdown;
  awaitingRevenueOrderCount: number;
  directReceivableOrderCount: number;
  pendingOrderCount: number;
  stableOrderCount: number;
  reviewOrderCount: number;
  cancelledOrderCount: number;
  cancelledNoRevenueOrderCount: number;
  cancelledWithRevenueOrderCount: number;
  lastAccrualAt: string | null;
}

export interface FinanceSkuSummary {
  storeId: string;
  storeName: string;
  storeColor: string;
  sku: string;
  settlementCurrency: string | null;
  orderCurrency: string | null;
  orderCount: number;
  quantity: number;
  breakdown: FinanceMoneyBreakdown;
  statusCounts: Record<FinanceOrderStatus, number>;
}

export interface FinanceOrderItem {
  sku: string;
  offerId: string;
  name: string;
  quantity: number;
  currency: string;
}

export interface FinanceOrderSummary {
  postingId: string;
  storeId: string;
  storeName: string;
  storeColor: string;
  postingNumber: string;
  orderNumber: string;
  shipmentMonth: string | null;
  shipmentAt: string | null;
  shipmentTimeSource: string;
  orderCurrency: string;
  settlementCurrency: string | null;
  items: FinanceOrderItem[];
  breakdown: FinanceMoneyBreakdown;
  status: FinanceOrderStatus;
  cancelled: boolean;
  cancellationState: FinanceCancellationState;
  exceptionReasons: string[];
  lastAccrualAt: string | null;
}

export interface FinanceLineView {
  id: string;
  accrualDate: string;
  category: FinanceCategory;
  categoryLabel: string;
  typeId: string | null;
  typeName: string | null;
  postingNumber: string | null;
  sku: string | null;
  amount: Money;
  quantity: number | null;
  sellerPrice: Money | null;
}

export interface FinanceOrderDetail extends FinanceOrderSummary {
  lines: FinanceLineView[];
}

export interface FinanceExceptionView {
  id: string;
  storeId: string;
  storeName: string;
  postingNumber: string | null;
  sku: string | null;
  category: FinanceCategory;
  amount: Money;
  reason: string;
  accrualDate: string;
}

export type FinanceSyncState = "queued" | "running" | "completed" | "failed";

export interface FinanceSyncView {
  id: string | null;
  state: FinanceSyncState | "idle";
  from: string | null;
  to: string | null;
  totalDays: number;
  completedDays: number;
  failedDays: number;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface FinanceCoverageStoreView {
  storeId: string;
  totalDays: number;
  completedDays: number;
  failedDays: number;
  missingDates: string[];
  lastSyncedAt: string | null;
  complete: boolean;
}

export interface FinanceCoverageView {
  month: string;
  from: string | null;
  to: string | null;
  totalDays: number;
  completedDays: number;
  failedDays: number;
  missingDates: string[];
  complete: boolean;
  future: boolean;
  stores: FinanceCoverageStoreView[];
}

export interface FinanceUnassignedFeeView {
  storeId: string;
  storeName: string;
  storeColor: string;
  currency: string;
  amount: Money;
  lineCount: number;
  typeId: string | null;
  typeName: string | null;
  sourceDateFrom: string;
  sourceDateTo: string;
}

export interface FinanceOverview {
  generatedAt: string;
  month: string;
  stores: FinanceStoreSummary[];
  skuSummaries: FinanceSkuSummary[];
  totalsByCurrency: FinanceMoneyBreakdown[];
  unassignedFees: FinanceUnassignedFeeView[];
  sync: FinanceSyncView;
}

export interface ExchangeRateSnapshot {
  available: boolean;
  rate: string | null;
  fromCurrency: "CNY";
  toCurrency: "RUB";
  source: string | null;
  effectiveDate: string | null;
  checkedAt: string | null;
  fetchedAt: string | null;
  error: string | null;
}

export type PricingScenarioMode = "target-price" | "existing-price";

export interface PricingScenarioView {
  id: string;
  name: string;
  sku: string | null;
  mode: PricingScenarioMode;
  inputs: unknown;
  feeRates: unknown;
  exchangeRate: string;
  exchangeSource: string | null;
  exchangeEffectiveDate: string | null;
  ruleVersion: string;
  result: unknown;
  risk: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface PricingScenarioCreateInput {
  name: string;
  sku?: string | null;
  mode: PricingScenarioMode;
  inputs: unknown;
  feeRates: unknown;
  exchangeRate: string;
  exchangeSource?: string | null;
  exchangeEffectiveDate?: string | null;
  ruleVersion: string;
  result: unknown;
  risk: unknown;
}

export interface PricingScenarioComparison {
  leftId: string;
  rightId: string;
  fields: Array<{ key: string; label: string; left: string; right: string; difference: string }>;
}

export type DashboardEventType = "posting.created" | "posting.updated" | "sync.status" | "inventory.low";

export interface InventoryLowStockAlert {
  id: string;
  storeId: string;
  storeName: string;
  storeColor: string;
  sku: string;
  offerId: string;
  fulfillment: FulfillmentMode;
  productName: string;
  imageUrl: string | null;
  availableStock: number;
  reservedStock: number;
  threshold: number;
  firstLowAt: string;
  lastCheckedAt: string;
}

export interface DashboardEvent<T = unknown> {
  id: string;
  type: DashboardEventType;
  occurredAt: string;
  data: T;
}

export interface SessionView {
  authenticated: boolean;
  username?: string;
  setupRequired?: boolean;
}

export type ProxyMode = "auto" | "manual" | "direct";

export interface NetworkSettingsView {
  mode: ProxyMode;
  manualProxy: string | null;
  detectedProxy: string | null;
  hasManualCredentials: boolean;
}

export interface AiRelaySettingsView {
  baseUrl: string;
  apiKeyConfigured: boolean;
  apiKeyMasked: string | null;
  modelAlias: string;
  timeoutMs: number;
}

export interface AiRelayTestResult {
  ok: boolean;
  message: string;
}

export interface ProxyTestResult {
  ok: boolean;
  mode: ProxyMode;
  proxy: string | null;
  latencyMs: number;
  message: string;
}

export type WallboardPairingNetwork = "tailscale" | "lan";

export interface WallboardPairingLink {
  url: string;
  network: WallboardPairingNetwork;
}

export interface WallboardPairingView {
  expiresAt: string | null;
  links: WallboardPairingLink[];
  qrCodeDataUrl: string;
}

export interface RuntimeView {
  role: "admin" | "wallboard";
}

export interface UpdateManifest {
  schemaVersion: 1;
  version: string;
  publishedAt: string;
  notes: string;
  size: number;
  sha256: string;
  urls: [ossUrl: string, githubUrl: string];
}

export type UpdateState =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "failed"
  | "unsupported";

export interface UpdateView {
  supported: boolean;
  currentVersion: string;
  latestVersion: string | null;
  state: UpdateState;
  notes: string | null;
  publishedAt: string | null;
  downloadedBytes: number;
  totalBytes: number;
  lastCheckedAt: string | null;
  error: string | null;
}

export interface ImageStorageView {
  configured: boolean;
  bucket: string;
  region: string;
  prefix: string;
  publicBaseUrl: string;
  accessKeyIdMasked: string | null;
  accessKeySecretMasked: string | null;
}

export interface ResellImageUploadView {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
}

export interface OrderNotificationSettings {
  supported: boolean;
  enabled: boolean;
  agentConnected: boolean;
  lastDeliveredAt: string | null;
  lastError: string | null;
}

export interface OrderNotificationEvent {
  id: string;
  kind: "order" | "test";
  occurredAt: string;
  platform: StorePlatform;
  orderId: string | null;
  externalOrderId: string | null;
  storeName: string;
  storeColor: string;
  amount: Money;
  orderAt: string;
  fulfillment: string;
  productName: string;
  imageUrl: string | null;
  itemCount: number;
}

export interface OzonStoreCreateInput {
  platform?: "ozon";
  name: string;
  clientId: string;
  apiKey: string;
  color: string;
  fulfillmentModes: FulfillmentMode[];
}

export interface WildberriesStoreCreateInput {
  platform: "wildberries";
  name: string;
  apiToken: string;
  color: string;
}

export type StoreCreateInput = OzonStoreCreateInput | WildberriesStoreCreateInput;

export interface StoreCreateResult {
  store: StoreView;
  backfillDays: number;
  pollIntervalSeconds: number;
}

export const selectionImportKinds = ["keyword", "market_product"] as const;
export type SelectionImportKind = (typeof selectionImportKinds)[number];

export interface SelectionImportPreview {
  kind: SelectionImportKind;
  fileName: string;
  fileType: "csv" | "xlsx";
  sheets: string[];
  selectedSheet: string;
  detectedSnapshotDate: string | null;
  reportPeriodDays: number | null;
  headers: string[];
  sampleRows: string[][];
  totalDataRows: number;
}

export type SelectionRateUnit = "percent" | "fraction";

export interface SelectionImportMapping {
  phrase: string;
  searchCount: string;
  cartRate: string;
  cartRateUnit: SelectionRateUnit;
  orderRate: string;
  orderRateUnit: SelectionRateUnit;
  averagePrice?: string | undefined;
}

export interface SelectionImportError {
  row: number;
  message: string;
}

export interface SelectionImportResult {
  id: string;
  kind: SelectionImportKind;
  validRows: number;
  skippedRows: number;
  errors: SelectionImportError[];
}

export const selectionKeywordSorts = ["demandScore", "searchCount", "cartRate", "orderRate", "averagePrice"] as const;
export type SelectionKeywordSort = (typeof selectionKeywordSorts)[number];

export interface SelectionKeywordListItem {
  id: string;
  phrase: string;
  snapshotDate: string;
  searchCount: number;
  cartRate: number;
  orderRate: number;
  averagePrice: Money | null;
  demandScore: number | null;
  wordstatStatus: "missing" | "ready" | "failed" | "queued";
}

export interface SelectionKeywordPage {
  items: SelectionKeywordListItem[];
  page: number;
  pageSize: number;
  total: number;
}

export type WordstatTrend = "rising" | "stable" | "falling";

export interface WordstatPhraseCount {
  phrase: string;
  count: number;
}

export interface WordstatDynamicsPoint {
  date: string;
  count: number;
  share: number;
}

export interface SelectionWordstatView {
  fetchedAt: string;
  totalCount30d: number;
  growth3m: number | null;
  growth12m: number | null;
  trend: WordstatTrend;
  topRequests: WordstatPhraseCount[];
  associations: WordstatPhraseCount[];
  dynamics: WordstatDynamicsPoint[];
}

export interface SelectionKeywordDetail extends SelectionKeywordListItem {
  wordstat: SelectionWordstatView | null;
}

export const selectionMarketProductSorts = [
  "orderedAmount",
  "orderedUnits",
  "turnoverGrowth",
  "missedSales",
  "conversionRate",
  "averagePrice",
] as const;
export type SelectionMarketProductSort = (typeof selectionMarketProductSorts)[number];

export interface SelectionMarketProductListItem {
  id: string;
  ozonProductId: string;
  name: string;
  ozonUrl: string;
  seller: string;
  brand: string;
  categoryLevel1: string;
  categoryLevel3: string;
  productFlags: string[];
  snapshotDate: string;
  reportPeriodDays: number;
  orderedAmount: Money;
  turnoverGrowth: number | null;
  orderedUnits: number;
  averagePrice: Money;
  impressionToOrderRate: number;
  missedSales: number;
  outOfStockDays: number | null;
}

export interface SelectionMarketProductFacets {
  categoryLevel1: string[];
  categoryLevel3: string[];
  productFlags: string[];
}

export interface SelectionMarketProductPage {
  items: SelectionMarketProductListItem[];
  facets: SelectionMarketProductFacets;
  page: number;
  pageSize: number;
  total: number;
}

export interface SelectionMarketProductSnapshot extends SelectionMarketProductListItem {
  minimumPrice: Money;
  purchaseRate: number | null;
  dailySalesAmount: Money;
  dailySalesUnits: number;
  endingInventoryUnits: number;
  fulfillmentScheme: string;
  volumeLiters: number;
  impressions: number;
  searchCatalogViews: number;
  cardViews: number;
  searchCatalogCartRate: number;
  cardCartRate: number;
  promotionDiscountRate: number;
  promotedOrderShare: number;
  promotionDays: number;
  advertisedDays: number;
  advertisingCostShare: number;
  productCardCreatedDate: string | null;
}

export interface SelectionMarketProductDetail extends SelectionMarketProductSnapshot {
  history: SelectionMarketProductSnapshot[];
}

export interface WordstatSettingsView {
  configured: boolean;
  folderId: string | null;
  hasApiKey: boolean;
}

export type WordstatJobStatus = "queued" | "running" | "completed" | "partial" | "failed";

export interface WordstatJobView {
  id: string;
  status: WordstatJobStatus;
  total: number;
  completed: number;
  failed: number;
  createdAt: string;
  finishedAt: string | null;
}

export const selectionCandidateStatuses = ["watching", "recommended", "rejected"] as const;
export type SelectionCandidateStatus = (typeof selectionCandidateStatuses)[number];

export interface SelectionCandidateKeyword {
  id: string;
  phrase: string;
  demandScore: number | null;
}

export interface SelectionCandidate {
  id: string;
  name: string;
  ozonUrl: string | null;
  category: string | null;
  targetPrice: Money | null;
  status: SelectionCandidateStatus;
  decisionReason: string | null;
  note: string | null;
  keyword: SelectionCandidateKeyword | null;
  marketProduct: SelectionMarketProductListItem | null;
  createdAt: string;
  updatedAt: string;
}

export interface SelectionCandidateCreateInput {
  keywordId?: string | undefined;
  marketProductId?: string | undefined;
  name: string;
  ozonUrl?: string | undefined;
  category?: string | undefined;
  targetPrice?: string | undefined;
  note?: string | undefined;
}

export interface SelectionCandidateUpdateInput {
  keywordId?: string | null | undefined;
  marketProductId?: string | null | undefined;
  name?: string | undefined;
  ozonUrl?: string | null | undefined;
  category?: string | null | undefined;
  targetPrice?: string | null | undefined;
  status?: SelectionCandidateStatus | undefined;
  decisionReason?: string | null | undefined;
  note?: string | null | undefined;
}

export interface SelectionImportView {
  id: string;
  kind: SelectionImportKind;
  fileName: string;
  snapshotDate: string;
  sheetName: string;
  reportPeriodDays: number | null;
  validRows: number;
  skippedRows: number;
  createdAt: string;
}

export interface SelectionOverview {
  keywordCount: number;
  scoredKeywordCount: number;
  marketProductCount: number;
  latestMarketProductSnapshotDate: string | null;
  wordstatReadyCount: number;
  candidateCounts: Record<SelectionCandidateStatus, number>;
  lastImportAt: string | null;
}

export interface MyDataImportFilePreview {
  fileName: string;
  fileSize: number;
  fileHash: string;
  isDuplicateFile: boolean;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  captureDays: string[];
  errors: SelectionImportError[];
}

export interface MyDataImportPreview {
  folderName: string;
  totalFiles: number;
  newFiles: number;
  duplicateFiles: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  captureDays: string[];
  files: MyDataImportFilePreview[];
  canCommit: boolean;
}

export interface MyDataImportResult {
  batchId: string;
  totalFiles: number;
  importedFiles: number;
  duplicateFiles: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  captureDays: string[];
  errors: SelectionImportError[];
}

export interface MyDataImportView {
  id: string;
  folderName: string;
  fileCount: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  createdAt: string;
  status: "completed" | "partial" | "failed";
}

export interface MyDataProductView {
  id: string;
  sku: string;
  productName: string;
  currentPrice: Money;
  rating: number | null;
  reviewCount: number | null;
  monthlyUnits: number;
  monthlySales: Money;
  averageOrderValue: Money | null;
  impressions: number;
  conversionRate: number;
  discountRate: number;
  keyword: string;
  productUrl: string;
  imageUrl: string | null;
  status: string;
  category: string;
  /** Explicit fulfillment value exported by MY, or unknown when the source has no reliable field. */
  fulfillmentMode: MyDataFulfillmentMode;
  capturedAt: string;
  captureDay: string;
}

export const myDataFulfillmentModes = ["FBO", "FBS", "RFBS", "unknown"] as const;
export type MyDataFulfillmentMode = (typeof myDataFulfillmentModes)[number];

export const myDataSorts = ["monthlyUnits", "monthlySales", "averageOrderValue", "conversionRate", "impressions"] as const;
export type MyDataSort = (typeof myDataSorts)[number];

export interface MyDataProductPage {
  items: MyDataProductView[];
  page: number;
  pageSize: number;
  total: number;
  latestCaptureDay: string | null;
  captureDays: string[];
  keywords: string[];
  facets: {
    categories: string[];
    fulfillmentModes: MyDataFulfillmentMode[];
  };
}

export interface MyDataOverview {
  productCount: number;
  monthlyUnits: number;
  monthlySales: Money;
  averageOrderValue: Money | null;
  latestCaptureDay: string | null;
  captureDays: string[];
  keywordCount: number;
  importCount: number;
}

export const resellModes = ["quick", "edit"] as const;
export type ResellMode = (typeof resellModes)[number];

export const publishSourceTypes = ["follow_sell", "normal_publish", "json_import", "seller_bridge", "public_page", "1688_collector"] as const;
export type PublishSourceType = (typeof publishSourceTypes)[number];

export const publishDraftStages = ["collected", "processing", "ready", "submitted"] as const;
export type PublishDraftStage = (typeof publishDraftStages)[number];

/** One supplier SKU inside a publishable Ozon product group. */
export interface PublishVariantDraft {
  id: string;
  sourceSkuId: string;
  label: string;
  imageUrl: string;
  richContent: string;
  videoUrl: string;
  offerId: string;
  purchasePrice: string;
  price: string;
  oldPrice: string;
  currency: string;
  stock: number | null;
  packageDimensions: ResellPackageDimensions;
  attributes: Record<string, unknown>;
  task?: {
    id: string;
    status: ResellStatus;
    productId: string | null;
    lastError: string | null;
  } | null;
}

export const resellStatuses = [
  "draft",
  "preflight_failed",
  "creating",
  "pending",
  "created",
  "setting_images",
  "setting_price",
  "setting_stock",
  "stock_pending",
  "moderating",
  "sellable",
  "needs_input",
  "failed",
] as const;
export type ResellStatus = (typeof resellStatuses)[number];

export interface ResellImageView {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  source: "source" | "uploaded";
}

export interface ResellImageInput {
  assetId?: string | undefined;
  sourceUrl?: string | undefined;
  position: number;
}

export interface ResellSourceView {
  sku: string;
  productName: string;
  description?: string;
  brand?: string;
  category?: string;
  /** Seller's readable leaf product type name, used to resolve the target-store type_id. */
  typeName?: string;
  attributes?: Record<string, unknown>;
  packageDimensions?: ResellPackageDimensions;
  barcode?: string;
  fieldSources?: Record<string, PublishSourceType | "manual" | "ozon_category_tree">;
  missingFields?: string[];
  /** Capture diagnostics explain which source fields were unavailable to the collector. */
  sourceDiagnostics?: { extractor: string; collectedAt: string; warnings: string[] };
  descriptionImages?: string[];
  sourceVideos?: string[];
  sourceType?: PublishSourceType;
  /** Ozon leaf product type required by product import APIs. */
  typeId: number | null;
  /** Optional description category associated with the Ozon product type. */
  descriptionCategoryId: number | null;
  currentPrice: Money;
  productUrl: string;
  imageUrl: string | null;
  images: ResellImageView[];
  monthlyUnits: number;
  monthlySales: Money;
  captureDay: string;
  /** Last seller-warehouse stock readback, when the fulfillment mode supports it. */
  stockVerification?: ResellStockVerification;
}

export interface ResellStockVerification {
  requested: number;
  actual: number | null;
  warehouseId: string;
  checkedAt: string;
}

export interface ResellPackageDimensions {
  depth: string;
  width: string;
  height: string;
  dimensionUnit: string;
  weight: string;
  weightUnit: string;
}

export interface ResellRequiredAttribute {
  id: number;
  name: string;
  required: boolean;
  dictionaryId: number | null;
  isCollection: boolean;
  value: unknown;
  dictionaryValues?: Array<{ id: string; name: string }>;
}

export interface ResellWarehouseView {
  id: string;
  name: string;
  status: string;
}

export interface ResellExistingOfferView {
  offerId: string;
  productId: string | null;
  stock: number | null;
}

export interface ResellPreflightInput {
  sourceSku: string;
  sourceType?: PublishSourceType;
  sourceSnapshot?: ResellSourceView;
  idempotencyKey?: string;
  storeId: string;
  mode: ResellMode;
  offerId: string;
  price: string;
  oldPrice?: string | undefined;
  currency: string;
  vat: string;
  stock: number;
  fulfillmentMode: FulfillmentMode;
  warehouseId: string;
  title?: string | undefined;
  description?: string | undefined;
  attributes?: Record<string, unknown> | undefined;
  packageDimensions?: ResellPackageDimensions | undefined;
  barcode?: string | undefined;
  images: ResellImageInput[];
}

export interface ResellStoreOption {
  id: string;
  name: string;
  color: string;
  fulfillmentModes: FulfillmentMode[];
}

export interface ResellPreflightView {
  valid: boolean;
  source: ResellSourceView;
  store: ResellStoreOption;
  warehouses: ResellWarehouseView[];
  existingOffer: ResellExistingOfferView | null;
  limits: { dailyCreateRemaining: number | null; totalProductLimit: number | null };
  contractCurrency: string | null;
  warnings: string[];
  errors: string[];
  requiredAttributes: ResellRequiredAttribute[];
  missingRequiredFields: string[];
  packageDimensions: ResellPackageDimensions | null;
  quickCreateAllowed: boolean;
  mustUseEdit: boolean;
}

export interface ResellTaskView {
  id: string;
  publishDraftId?: string | null;
  publishVariantId?: string | null;
  sourceType: PublishSourceType;
  sourceSku: string;
  storeId: string;
  storeName: string;
  targetOfferId: string;
  mode: ResellMode;
  price: Money;
  oldPrice: Money | null;
  vat: string;
  stock: number;
  imageCount: number;
  fulfillmentMode: FulfillmentMode;
  warehouseId: string;
  status: ResellStatus;
  ozonTaskId: string | null;
  productId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Actual Ozon warehouse stock confirmed after the update request. */
  actualStock?: number | null;
  stockCheckedAt?: string | null;
}

export interface ResellTaskListItem extends ResellTaskView {
  productTitle: string | null;
  imageUrl: string | null;
}

export interface ResellTaskEventView {
  status: ResellStatus;
  message: string | null;
  createdAt: string;
}

export interface ResellTaskDetailView extends ResellTaskView {
  productTitle: string | null;
  sourceUrl: string | null;
  events: ResellTaskEventView[];
}

export interface PublishDraftView {
  id: string;
  sourceType: PublishSourceType;
  workflowStage: PublishDraftStage;
  sourceSku: string;
  title: string | null;
  sourceSnapshot: ResellSourceView;
  fieldOverrides: Record<string, unknown>;
  variants: PublishVariantDraft[];
  createdAt: string;
  updatedAt: string;
}

export interface ResellTaskListPage {
  items: ResellTaskListItem[];
  page: number;
  pageSize: number;
  total: number;
}

export const selectionCategoryPeriods = [7, 28] as const;
export type SelectionCategoryPeriod = (typeof selectionCategoryPeriods)[number];

export const selectionCategorySorts = [
  "gmv",
  "growth",
  "averagePrice",
  "competition",
  "concentration",
] as const;
export type SelectionCategorySort = (typeof selectionCategorySorts)[number];

export interface SelectionCategoryMetric {
  id: string;
  name: string;
  categoryLevel1Id: string;
  categoryLevel1Name: string;
  periodDays: SelectionCategoryPeriod;
  gmv: Money;
  gmvGrowth: number | null;
  orderedUnits: number;
  averagePrice: Money;
  averagePriceGrowth: number | null;
  sellerCount: number | null;
  brandCount: number | null;
  clusterCount: number | null;
  buyoutRate: number | null;
  topFiveSellerShare: number | null;
  categoryShare: number | null;
  rating: number | null;
  maximumRating: number | null;
}

export interface SelectionCategoryFacets {
  categoryLevel1: Array<{ id: string; name: string }>;
}

export interface SelectionCategoryPage {
  items: SelectionCategoryMetric[];
  facets: SelectionCategoryFacets;
  page: number;
  pageSize: number;
  total: number;
  snapshotId: string | null;
  collectedAt: string | null;
}

export interface SelectionCategoryLevel1Summary {
  id: string;
  name: string;
  categoryCount: number;
  gmv: Money;
  orderedUnits: number;
}

export interface SelectionCategoryOverview {
  snapshotId: string | null;
  collectedAt: string | null;
  source: "collector" | "cloud" | null;
  periodDays: SelectionCategoryPeriod;
  categoryCount: number;
  totalGmv: Money;
  totalOrderedUnits: number;
  summaries: SelectionCategoryLevel1Summary[];
}

export type SelectionCategorySyncStatus = "idle" | "running" | "completed" | "failed";

export interface SelectionCategorySyncView {
  id: string | null;
  status: SelectionCategorySyncStatus;
  totalSteps: number;
  completedSteps: number;
  currentCategory: string | null;
  error: string | null;
  cloudPublished: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SelectionCategorySourceSettingsView {
  collectorEnabled: boolean;
  opencliPath: string;
  cloudBaseUrl: string | null;
  hasUploadToken: boolean;
}

export interface SelectionCategorySourceSettingsInput {
  collectorEnabled: boolean;
  opencliPath: string;
  cloudBaseUrl?: string | null | undefined;
  uploadToken?: string | undefined;
}

export interface SelectionCategoryCloudMetric {
  id: string;
  name: string;
  categoryLevel1Id: string;
  categoryLevel1Name: string;
  periodDays: SelectionCategoryPeriod;
  gmvMinor: string;
  gmvGrowth: number | null;
  orderedUnits: number;
  averagePriceMinor: string;
  averagePriceGrowth: number | null;
  sellerCount: number | null;
  brandCount: number | null;
  clusterCount: number | null;
  buyoutRate: number | null;
  topFiveSellerShare: number | null;
  categoryShare: number | null;
  rating: number | null;
  maximumRating: number | null;
}

export interface SelectionCategoryCloudSnapshot {
  schemaVersion: 1;
  snapshotId: string;
  collectedAt: string;
  periods: [7, 28];
  rowCount: number;
  metrics: SelectionCategoryCloudMetric[];
  products?: SelectionDiscoveryProductRanking[];
  queries?: SelectionDiscoveryQueryRanking[];
  categoryLinks?: SelectionCategoryLink[];
  discoveryCounts?: SelectionDiscoverySnapshot["counts"];
}

export interface SelectionCategoryCloudManifest {
  schemaVersion: 1;
  snapshotId: string;
  collectedAt: string;
  rowCount: number;
  sha256: string;
  downloadUrl: string;
  expiresAt: string;
}

export type SelectionDiscoveryStage = "categories" | "products" | "queries" | "publishing";

export interface SelectionDiscoverySyncJob {
  id: string | null;
  source: "collector" | "cloud" | null;
  status: SelectionCategorySyncStatus;
  stage: SelectionDiscoveryStage | null;
  totalSteps: number;
  completedSteps: number;
  currentItem: string | null;
  stageProgress: Record<"categories" | "products" | "queries", { completed: number; total: number }>;
  error: string | null;
  cloudPublished: boolean;
  resumable: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SelectionDiscoverySourceSettings extends SelectionCategorySourceSettingsView {
  estimatedDurationMinutes: [number, number];
}

export interface SelectionDiscoverySourceSettingsInput extends SelectionCategorySourceSettingsInput {}

export interface SelectionCategoryLink {
  categoryId: string;
  categoryName: string;
  categoryLevel1Id: string;
  categoryLevel1Name: string;
  productTypeIds: string[];
  queryGroups: string[];
  queryScope: "category_level_1" | "unavailable";
}

/** Normalized Ozon bestseller row stored in an immutable discovery snapshot. */
export interface SelectionDiscoveryProductRanking {
  ozonProductId: string;
  name: string;
  ozonUrl: string;
  photoUrl: string | null;
  seller: string;
  sellerId: string | null;
  brand: string;
  brandId: string | null;
  categoryLevel1Id: string;
  categoryLevel1: string;
  categoryLevel3Id: string;
  categoryLevel3: string;
  scope: "global" | "category";
  scopeCategoryId: string | null;
  periodDays: SelectionCategoryPeriod;
  rank: number;
  orderedAmountMinor: string;
  orderedUnits: number;
  turnoverGrowth: number | null;
  averagePriceMinor: string;
  minimumPriceMinor: string;
  purchaseRate: number | null;
  missedSalesMinor: string;
  outOfStockDays: number | null;
  stock: number | null;
  fboStock: number | null;
  fbsStock: number | null;
  fulfillmentScheme: string;
  volumeLiters: number | null;
  impressions: number;
  searchViews: number;
  cardViews: number;
  impressionToOrderRate: number;
  searchToCartRate: number;
  cardToCartRate: number;
  promotionDiscountRate: number;
  promotedOrderShare: number;
  promotionDays: number;
  advertisedDays: number;
  advertisingCostShare: number;
  productCardCreatedDate: string | null;
}

/** Normalized Ozon market-query row. Query metrics are currently limited to seven days. */
export interface SelectionDiscoveryQueryRanking {
  phrase: string;
  normalizedPhrase: string;
  scope: "global" | "group";
  groupName: string | null;
  periodDays: 7;
  rank: number;
  searchCount: number;
  searchesWithCart: number;
  cartRate: number;
  orderedUnits: number;
  orderRate: number;
  orderedAmountMinor: string;
  averagePriceMinor: string;
  productViews: number;
  competingSellers: number;
  noInteractionCount: number;
  noInteractionRate: number;
  noResultCount: number;
  noResultRate: number;
  averageProductCount: number;
}

export interface SelectionDiscoverySnapshot {
  snapshotId: string;
  collectedAt: string;
  source: "collector" | "cloud";
  counts: {
    categoryMetrics: number;
    productRankings: number;
    queryRankings: number;
    categoryLinks: number;
  };
}

export const selectionMarketRankingSorts = [
  "orderedAmount",
  "orderedUnits",
  "turnoverGrowth",
  "missedSales",
  "conversionRate",
  "averagePrice",
] as const;
export type SelectionMarketRankingSort = (typeof selectionMarketRankingSorts)[number];

export interface SelectionMarketProductRankingListItem extends SelectionMarketProductListItem {
  photoUrl: string | null;
  rank: number;
  scope: "global" | "category";
  scopeCategoryId: string | null;
  stock: number | null;
}

export interface SelectionMarketProductRankingPage {
  items: SelectionMarketProductRankingListItem[];
  facets: SelectionMarketProductFacets;
  page: number;
  pageSize: number;
  total: number;
  periodDays: SelectionCategoryPeriod;
  scope: "global" | "category";
  categoryId: string | null;
  snapshotId: string | null;
  collectedAt: string | null;
}

export interface SelectionMarketProductRankingDetail extends SelectionMarketProductRankingListItem {
  minimumPrice: Money;
  purchaseRate: number | null;
  stock: number | null;
  fboStock: number | null;
  fbsStock: number | null;
  fulfillmentScheme: string;
  volumeLiters: number | null;
  impressions: number;
  searchViews: number;
  cardViews: number;
  searchToCartRate: number;
  cardToCartRate: number;
  promotionDiscountRate: number;
  promotedOrderShare: number;
  promotionDays: number;
  advertisedDays: number;
  advertisingCostShare: number;
  productCardCreatedDate: string | null;
}

export const selectionMarketQuerySorts = [
  "searchCount",
  "cartRate",
  "orderedUnits",
  "orderRate",
  "orderedAmount",
  "competition",
] as const;
export type SelectionMarketQuerySort = (typeof selectionMarketQuerySorts)[number];

export interface SelectionMarketQueryListItem {
  id: string;
  phrase: string;
  rank: number;
  scope: "global" | "group";
  groupName: string | null;
  searchCount: number;
  searchesWithCart: number;
  cartRate: number;
  orderedUnits: number;
  orderRate: number;
  orderedAmount: Money;
  averagePrice: Money;
  productViews: number;
  competingSellers: number;
  noInteractionCount: number;
  noInteractionRate: number;
  noResultCount: number;
  noResultRate: number;
  averageProductCount: number;
  wordstatStatus: SelectionKeywordListItem["wordstatStatus"];
}

export interface SelectionMarketQueryPage {
  items: SelectionMarketQueryListItem[];
  groups: string[];
  page: number;
  pageSize: number;
  total: number;
  periodDays: 7;
  scope: "global" | "group";
  categoryId: string | null;
  categoryLink: SelectionCategoryLink | null;
  snapshotId: string | null;
  collectedAt: string | null;
}

export interface SelectionMarketQueryDetail extends SelectionMarketQueryListItem {
  wordstat: SelectionWordstatView | null;
}

export type AiApplicationStatus = "enabled" | "coming_soon";

export interface AiApplicationView {
  id: string;
  name: string;
  description: string;
  status: AiApplicationStatus;
}

export interface AiProductContext {
  name: string;
  category: string;
  attributes: Record<string, unknown>;
  material: string;
  color: string;
  targetMarket: string;
  imagePurpose: string;
  style: string;
  aspectRatio: string;
}

export interface AiProductSourceView {
  id: string;
  kind: "draft" | "product";
  name: string;
  sku: string;
  category: string;
  productContext: AiProductContext;
}

export interface AiPromptCandidate {
  prompt: string;
  negativePrompt: string;
  subjectProtection: string[];
  composition: string;
  lighting: string;
  background: string;
  style: string;
  aspectRatio: string;
  intendedUse: string;
  warnings: string[];
}

export interface AiMessageView {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: { text: string } | { candidates: AiPromptCandidate[] };
  runId: string | null;
  createdAtMs: number;
}

export type AiConversationRunStatus = "idle" | "submitted" | "streaming" | "completed" | "error" | "aborted";

export type AiConversationStreamEvent =
  | { type: "run_started"; data: { runId: string } }
  | { type: "user_message"; data: { message: AiMessageView } }
  | { type: "status"; data: { status: "thinking"; label: string } }
  | { type: "delta"; data: { text: string } }
  | { type: "completed"; data: { conversation: AiConversationView } }
  | { type: "aborted"; data: { conversation: AiConversationView } }
  | { type: "error"; data: { code: string; message: string } };

export interface AiConversationView {
  id: string;
  applicationId: string;
  title: string;
  productContext: AiProductContext;
  createdBy: string;
  createdAtMs: number;
  updatedAtMs: number;
  messages: AiMessageView[];
}

export interface AiRelayStatusView {
  available: boolean;
  modelAlias: string;
}

export interface PerformanceAdsMetric {
  impressions: number;
  clicks: number;
  orders: number;
  expense: string;
  sales: string;
  ctr: number;
  avgCpc: number;
  drr: number | null;
}

export interface PerformanceAdsCampaign extends PerformanceAdsMetric {
  campaignId: string;
  name: string;
  state: string;
  type: string;
}

export interface PerformanceAdsSkuProduct {
  ozonSku: string | null;
  offerId: string | null;
  name: string | null;
  imageUrl: string | null;
  productUrl: string | null;
}

export interface PerformanceAdsSku extends PerformanceAdsMetric {
  sku: string;
  campaignId: string;
  campaignName: string;
  product: PerformanceAdsSkuProduct;
}

export interface PerformanceAdsTrendPoint extends PerformanceAdsMetric {
  date: string;
}

export interface PerformanceAdsDiagnostic {
  id: string;
  severity: "warning" | "info";
  kind: "no_orders" | "high_drr" | "low_ctr" | "high_cpc" | "no_delivery";
  campaignId: string;
  campaignName: string;
  campaignState: string;
  title: string;
  detail: string;
  recommendation: string;
}

export interface PerformanceAdsDataView {
  campaigns: PerformanceAdsCampaign[];
  skus: PerformanceAdsSku[];
  totals: PerformanceAdsMetric;
  trend: PerformanceAdsTrendPoint[];
  diagnostics: PerformanceAdsDiagnostic[];
  from: string;
  to: string;
  skuHistoryLimited: boolean;
}
