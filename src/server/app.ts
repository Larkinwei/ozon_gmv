import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";

import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";

import type { AppConfig } from "./config";
import { AiConversationModule } from "./ai/conversation-module";
import { HttpAiGatewayClient, type AiGatewayClient } from "./ai/gateway-client";
import { AdminRepository } from "./db/admin-repository";
import type { PricingScenariosRepository } from "./db/pricing-scenarios-repository";
import { FinanceRepository } from "./db/finance-repository";
import { DashboardRepository } from "./db/dashboard-repository";
import { PostingsRepository } from "./db/postings-repository";
import { ProductImagesRepository } from "./db/product-images-repository";
import type { AppDatabase } from "./db/database";
import { SettingsRepository } from "./db/settings-repository";
import { StoresRepository } from "./db/stores-repository";
import { WallboardPairingsRepository } from "./db/wallboard-pairings-repository";
import type { DashboardEventBus } from "./realtime/event-bus";
import { BuyerMessageService } from "./services/buyer-message-service";
import { registerBuyerMessageRoutes } from "./routes/buyer-messages";
import { registerAuthRoutes } from "./routes/auth";
import { registerAiRoutes } from "./routes/ai";
import { registerAgentPricingRoutes } from "./routes/agent-pricing";
import { registerDashboardRoutes } from "./routes/dashboard";
import { registerFinanceRoutes } from "./routes/finance";
import { registerNotificationRoutes } from "./routes/notifications";
import { registerInventoryRoutes } from "./routes/inventory";
import { registerOrderSearchRoutes } from "./routes/order-search";
import { registerSettingsRoutes } from "./routes/settings";
import { registerSelectionRoutes } from "./routes/selection";
import { registerPublishModelRoutes } from "./routes/publish-models";
import { registerSelectionCategoryRoutes } from "./routes/selection-categories";
import { registerSelectionDiscoveryRoutes } from "./routes/selection-discovery";
import { registerSetupRoutes } from "./routes/setup";
import { registerStoreRoutes } from "./routes/stores";
import { registerStoreOperationsRoutes } from "./routes/store-operations";
import { registerStorefrontPriceRoutes } from "./routes/storefront-prices";
import { registerStockPrepRoutes } from "./routes/stock-prep";
import { registerPerformanceAdsRoutes } from "./routes/performance-ads";
import { registerToolsRoutes } from "./routes/tools";
import { registerWallboardManagementRoutes, registerWallboardPairingRoutes } from "./routes/wallboard";
import { registerWallboardReadonlyRoutes } from "./routes/wallboard-readonly";
import { wallboardAuthorization } from "./security/wallboard-session";
import { SelectionModule } from "./selection/selection-module";
import { WordstatClient } from "./selection/wordstat-client";
import { OrderNotificationService } from "./services/order-notification-service";
import { StorefrontPriceMonitorService } from "./services/storefront-price-monitor";
import { PerformanceAdsService } from "./services/performance-ads-service";
import type { ProxySettingsService } from "./services/proxy-settings-service";
import type { SyncService } from "./services/sync-service";
import type { InventoryMonitorService } from "./services/inventory-monitor-service";
import type { UpdateService } from "./services/update-service";
import type { ExchangeRateService } from "./services/exchange-rate-service";
import { StoreOperationsService, type StoreOperationsReader, type WallboardBalanceReader } from "./services/store-operations-service";
import { FinanceAnalysisService, type FinanceReader } from "./finance/finance-service";
import { CategoryAnalysisModule } from "./selection/category-analysis-module";
import { DiscoveryModule } from "./selection/discovery-module";
import { MyDataModule } from "./selection/my-data-module";
import { ResellModule } from "./selection/resell-module";
import { ResellImageService } from "./selection/resell-image-service";
import { PublishDraftsModule } from "./selection/publish-drafts";
import { OssImageStorageService } from "./services/oss-image-storage-service";
import { AiRelaySettingsService } from "./services/ai-relay-settings-service";
import { StockPrepService } from "./services/stock-prep-service";
import { WildberriesApiError } from "./wildberries/client";
import type { AiProductContext, AiProductSourceView } from "../shared/contracts";

export interface AppDependencies {
  config: AppConfig;
  database: AppDatabase;
  events: DashboardEventBus;
  syncService: SyncService;
  inventory?: InventoryMonitorService;
  proxySettings: ProxySettingsService;
  updates: UpdateService;
  selection?: SelectionModule;
  categories?: CategoryAnalysisModule;
  discovery?: DiscoveryModule;
  myData?: MyDataModule;
  resell?: ResellModule;
  imageStorage?: OssImageStorageService;
  resellImages?: ResellImageService;
  publishDrafts?: PublishDraftsModule;
  storeOperations?: StoreOperationsReader;
  finance?: FinanceReader;
  aiGateway?: AiGatewayClient;
  aiConversations?: AiConversationModule;
  exchangeRate?: ExchangeRateService;
  pricingScenarios?: PricingScenariosRepository;
}

interface SqliteError extends Error {
  code?: string;
}

async function createBaseApp(config: AppConfig): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.LOG_LEVEL === "silent" ? false : { level: config.LOG_LEVEL },
    bodyLimit: 120 * 1024 * 1024,
    trustProxy: false,
  });
  await app.register(cookie, { secret: config.COOKIE_SECRET, hook: "onRequest" });
  await app.register(rateLimit, { global: false });
  return app;
}

function registerHealthRoutes(app: FastifyInstance, database: AppDatabase): void {
  app.get("/healthz", async () => ({ status: "ok", time: new Date().toISOString() }));
  app.get("/readyz", async (_request, reply) => {
    try {
      // 数据库打开时已执行完整 quick_check；运行期只确认连接仍可读，避免大库扫描阻塞请求。
      database.prepare("SELECT 1").get();
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not-ready" });
    }
  });
}

async function registerWebAssets(app: FastifyInstance): Promise<void> {
  const webRoot = resolve(process.cwd(), "dist/web");
  if (!existsSync(webRoot)) {
    return;
  }
  app.get("/", async (_request, reply) => reply.header("Cache-Control", "no-store").type("text/html; charset=utf-8").send(readFileSync(resolve(webRoot, "index.html"))));
  await app.register(fastifyStatic, {
    root: webRoot,
    wildcard: true,
    index: false,
    maxAge: "1y",
    immutable: true,
  });
  app.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ error: "NOT_FOUND", message: "接口不存在" });
    }
    const pathname = new URL(request.url, "http://localhost").pathname;
    const isPageRequest = (request.method === "GET" || request.method === "HEAD")
      && !pathname.startsWith("/assets/")
      && extname(pathname) === "";
    if (!isPageRequest) {
      return reply.code(404).send({ error: "ASSET_NOT_FOUND", message: "静态资源不存在" });
    }
    return reply.header("Cache-Control", "no-store").sendFile("index.html", { cacheControl: false });
  });
}

function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: SqliteError, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "请求参数不正确",
        issues: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }
    if (error.code?.startsWith("SQLITE_CONSTRAINT")) {
      return reply.code(409).send({ error: "CONFLICT", message: "数据已存在或不符合唯一性约束" });
    }
    if (error instanceof WildberriesApiError) {
      const statusCode = error.status >= 400 && error.status < 600 ? error.status : 502;
      return reply.code(statusCode).send({
        error: "WILDBERRIES_API_ERROR",
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      });
    }
    app.log.error(error);
    return reply.code(500).send({ error: "INTERNAL_ERROR", message: "服务暂时不可用" });
  });
}

/** Builds the loopback-only management application. */
export async function buildAdminApp(dependencies: AppDependencies): Promise<FastifyInstance> {
  const { config, database, events, syncService, inventory, proxySettings, updates } = dependencies;
  const app = await createBaseApp(config);
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 200, parts: 220, fields: 10 } });
  const administrators = new AdminRepository(database);
  const stores = new StoresRepository(database);
  const settings = new SettingsRepository(database);
  const imageStorage = dependencies.imageStorage ?? new OssImageStorageService(config, database, proxySettings.createFetch());
  const aiRelaySettings = new AiRelaySettingsService(config, database);
  const resellImages = dependencies.resellImages ?? new ResellImageService(database, imageStorage);
  const pairings = new WallboardPairingsRepository(database);
  const notifications = new OrderNotificationService(
    settings,
    events,
    process.platform,
    new ProductImagesRepository(database),
  );
  const selection = dependencies.selection ?? new SelectionModule(config, database, {
    wordstatFactory: (folderId, apiKey) => new WordstatClient({
      folderId,
      apiKey,
      fetchImplementation: proxySettings.createFetch(),
    }),
  });
  const categories = dependencies.categories ?? new CategoryAnalysisModule(config, database, {
    fetchImplementation: proxySettings.createFetch(),
  });
  const discovery = dependencies.discovery ?? new DiscoveryModule(config, database, {
    fetchImplementation: proxySettings.createFetch(),
  });
  const myData = dependencies.myData ?? new MyDataModule(database);
  const resell = dependencies.resell ?? new ResellModule(config, database, stores, myData, resellImages, {
    fetchImplementation: proxySettings.createFetch(),
  });
  const publishDrafts = dependencies.publishDrafts ?? new PublishDraftsModule(database);
  const storeOperations = dependencies.storeOperations ?? new StoreOperationsService(config, stores, proxySettings, { exchangeRate: dependencies.exchangeRate });
  const finance = dependencies.finance ?? new FinanceAnalysisService(config, stores, new FinanceRepository(database), new PostingsRepository(database), proxySettings);
  const storefrontPrices = new StorefrontPriceMonitorService(database, () => settings.get("selection.categories.opencli_path"));
  const performanceAds = new PerformanceAdsService(config, database, stores, proxySettings, settings);
  const exchangeRate = dependencies.exchangeRate;
  const pricingScenarios = dependencies.pricingScenarios;
  const aiGateway = dependencies.aiGateway ?? new HttpAiGatewayClient(config, fetch, aiRelaySettings);
  const aiConversations = dependencies.aiConversations ?? new AiConversationModule(database, aiGateway);
  const listAiSources = (): AiProductSourceView[] => [
    ...publishDrafts.list().map((draft) => {
      const source = draft.sourceSnapshot;
      const productContext: AiProductContext = { name: source.productName, category: source.category ?? "", attributes: source.attributes ?? {}, material: "", color: "", targetMarket: "俄罗斯", imagePurpose: "场景图", style: "真实电商摄影", aspectRatio: "1:1" };
      return { id: draft.id, kind: "draft" as const, name: source.productName || draft.title || draft.sourceSku, sku: draft.sourceSku, category: productContext.category, productContext };
    }),
    ...myData.listProducts({ page: 1, pageSize: 100, sort: "monthlyUnits" }).items.map((product) => ({ id: product.id, kind: "product" as const, name: product.productName, sku: product.sku, category: product.category, productContext: { name: product.productName, category: product.category, attributes: {}, material: "", color: "", targetMarket: "俄罗斯", imagePurpose: "场景图", style: "真实电商摄影", aspectRatio: "1:1" } })),
  ];
  resell.start();
  storefrontPrices.start();
  performanceAds.start();

  registerSetupRoutes(app, config, administrators);
  registerAuthRoutes(app, config, administrators);
  registerAiRoutes(app, aiConversations, () => aiGateway.checkHealth(), () => aiRelaySettings.view().modelAlias, listAiSources);
  registerStoreRoutes(app, config, stores, syncService);
  registerStoreOperationsRoutes(app, storeOperations);
  registerStorefrontPriceRoutes(app, storefrontPrices, stores, resell, exchangeRate);
  const stockPrep = new StockPrepService(database, settings, config);
  registerStockPrepRoutes(app, stockPrep, stores, syncService);
  const buyerMessages = new BuyerMessageService(database);
  registerBuyerMessageRoutes(app, buyerMessages, stores, config.APP_VERSION);
  app.addHook("onClose", async () => buyerMessages.stop());
  registerPerformanceAdsRoutes(app, performanceAds);
  registerFinanceRoutes(app, finance);
  if (exchangeRate) registerAgentPricingRoutes(app, exchangeRate);
  if (exchangeRate && pricingScenarios) registerToolsRoutes(app, exchangeRate, pricingScenarios);
  const dashboardRepository = new DashboardRepository(database);
  registerOrderSearchRoutes(app, dashboardRepository);
  registerDashboardRoutes(app, dashboardRepository, events);
  registerSelectionRoutes(app, selection, myData, resell, resellImages, publishDrafts);
  registerPublishModelRoutes(app, settings);
  registerSelectionCategoryRoutes(app, categories);
  registerSelectionDiscoveryRoutes(app, discovery);
  registerSettingsRoutes(app, proxySettings, updates, imageStorage, aiRelaySettings);
  registerNotificationRoutes(app, notifications);
  if (inventory) {
    registerInventoryRoutes(app, inventory);
  }
  registerWallboardManagementRoutes(app, config, pairings);
  app.get("/api/runtime", async () => ({ role: "admin" as const }));
  registerHealthRoutes(app, database);
  app.addHook("onClose", async () => {
    await storefrontPrices.stop();
    performanceAds.stop();
    resell.stop();
    notifications.close();
  });
  await registerWebAssets(app);
  registerErrorHandler(app);
  return app;
}

/** Builds a separate LAN listener containing only pairing and read-only wallboard APIs. */
export async function buildWallboardApp(dependencies: AppDependencies): Promise<FastifyInstance> {
  const { config, database, events } = dependencies;
  const app = await createBaseApp(config);
  const pairings = new WallboardPairingsRepository(database);
  const stores = new StoresRepository(database);
  const storeOperations = dependencies.storeOperations && "getBalanceOverview" in dependencies.storeOperations
    ? dependencies.storeOperations as StoreOperationsReader & WallboardBalanceReader
    : new StoreOperationsService(config, stores, dependencies.proxySettings, { exchangeRate: dependencies.exchangeRate });
  const authorization = wallboardAuthorization(pairings);

  registerWallboardPairingRoutes(app, pairings);
  app.get("/api/runtime", async () => ({ role: "wallboard" as const }));
  registerWallboardReadonlyRoutes(app, stores, storeOperations, authorization);
  registerOrderSearchRoutes(app, new DashboardRepository(database), {
    path: "/api/wallboard/orders/search",
    authorization,
  });
  registerDashboardRoutes(
    app,
    new DashboardRepository(database),
    events,
    authorization,
    "/api/wallboard",
  );
  registerHealthRoutes(app, database);
  await registerWebAssets(app);
  registerErrorHandler(app);
  return app;
}
