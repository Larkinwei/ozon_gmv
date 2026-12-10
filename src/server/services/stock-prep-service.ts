import { createHash, createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import QRCode from "qrcode";

import type { AppDatabase } from "../db/database";
import type { SettingsRepository } from "../db/settings-repository";
import type { AppConfig } from "../config";
import type { StockPrepBatchProgress } from "../../shared/stock-prep-contracts";
import { decryptSecret, encryptSecret } from "../security/encryption";
import { runOpenCli, defaultOpenCliPath } from "./opencli-runtime";

export type StockPrepState = "pending" | "adding" | "added" | "failed" | "uncertain" | "unmatched";
export type BuyerRiskLevel = "none" | "review" | "blacklist";
export type StockPrepCompletionMethod = "automatic" | "manual_mapped" | "manual_unmapped";

export interface StockPrepOrderView {
  postingNumber: string; orderNumber: string; buyerPrefix: string | null; offerId: string; productName: string; imageUrl: string | null;
  quantity: number; orderQuantity: number; riskLevel: BuyerRiskLevel; blacklistStatus: string | null;
  currentOrderCount: number; currentOrderIndex: number | null; shipmentDeadlineAt: number | null; buyerHistory: BuyerHistorySummary;
  approved: boolean; state: StockPrepState; error: string | null; selectedByDefault: boolean;
  postingSkuCount: number; postingPieceCount: number; postingCanAdd: boolean; postingBlockReason: string | null;
  completionMethod: StockPrepCompletionMethod | null; completionNote: string | null;
}
export interface StockPrepGroupView { offerUrl: string | null; offerId: string; skuId: string | null; imageUrl: string | null; status: StockPrepState; quantity: number; orders: StockPrepOrderView[]; error: string | null }
export interface BuyerHistorySummary {
  syncState: "queued" | "running" | "complete" | "failed" | "not_started";
  syncError: string | null;
  ordersInYear: number; deliveredOrders: number; cancelledOrders: number; refusalOrders: number; returnCount: number; returnedPieces: number;
  latestOutcome: string | null; latestAt: number | null;
  orderSequenceByPostingNumber: Record<string, number>;
  recentOrders: Array<{ postingNumber: string; status: string; orderAt: number; cancellationInitiator: string | null; cancellationType: string | null; returns: Array<{ type: string; reason: string | null; status: string | null; quantity: number }> }>;
}
export interface StockPrepScanView { storeId: string; groups: StockPrepGroupView[]; buyerHistorySync: Record<string, unknown> | null; lastOrderSyncAt: number | null }

interface OrderRow {
  store_id: string;
  store_name: string;
  posting_number: string;
  order_number: string;
  order_at_ms: number;
  shipment_deadline_at_ms: number | null;
  offer_id: string;
  name: string;
  quantity: number;
  image_url: string | null;
  state: StockPrepState | null;
  error: string | null;
  completion_method: StockPrepCompletionMethod | null;
  completion_note: string | null;
}

interface Mapping {
  offerId: string;
  url: string;
  skuId: string;
}

interface StockPrepBatchItemRow {
  id: string;
  offer_url: string;
  offer_id: string;
  sku_id: string;
  quantity: number;
  order_keys_json: string;
  supplier_name?: string | null;
  cart_mode?: "wholesale" | "dropship" | null;
}

interface ResolvedSkuTarget extends StockPrepBatchItemRow {
  productId: string;
  attributes: string[];
  cartKey: string;
  supplierName: string;
  dropship: boolean;
  availableQuantity: number | null;
}

interface CartSkuTarget extends StockPrepBatchItemRow {
  productId: string;
  cartKey: string;
}

interface TargetFailure {
  item: StockPrepBatchItemRow;
  error: string;
}

interface PreparedSkuGroup {
  attempted: ResolvedSkuTarget[];
  failures: TargetFailure[];
  clickStarted: boolean;
}

const CART_MODES = ["wholesale", "dropship"] as const;
type CartMode = (typeof CART_MODES)[number];
type CartQuantities = Record<string, number | null>;
type CartSnapshots = Record<CartMode, CartQuantities | null>;

interface CartReaderResult {
  state: "not_ready" | "incomplete" | "has_more" | "complete";
  pageNo: number | null;
  totalSkuCount: number | null;
  rowCount: number;
  quantities: CartQuantities;
}

interface BrowserFrame {
  index: number;
  url: string;
  name: string;
}

interface StockPrepStoreRow {
  source_url: string;
  base_token: string;
  table_id: string;
}

interface StockPrepRuntime {
  platform?: NodeJS.Platform;
  feishu?: (args: string[], profile: string | null, stdinSecret?: string) => Promise<string>;
  openCli?: (session: string, args: string[]) => Promise<string>;
  browserHealth?: () => Promise<{ ready: boolean; message: string }>;
  sleep?: (milliseconds: number) => Promise<void>;
}

interface CliEnvelope<T> {
  ok?: boolean;
  data?: T;
  error?: { message?: string; hint?: string };
}

interface CartReaderTarget {
  key: string;
  productId: string;
  skuId: string;
}

const APP_ID_KEY = "stock-prep.feishu.app_id";
const APP_SECRET_KEY = "stock-prep.feishu.app_secret";
const PROFILE_KEY = "stock-prep.feishu.profile";
const DROPSHIP_SUPPLIERS_KEY = "stock-prep.dropship-suppliers";
const ORDER_SYNC_CACHE_KEY_PREFIX = "stock-prep.order-sync-at.";
const ORDER_SYNC_CACHE_TTL_MS = 60 * 60 * 1000;
const DIAGNOSTIC_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const DIAGNOSTIC_MAX_BYTES = 2 * 1024 * 1024;
const CART_READ_TIMEOUT_MS = 30_000;
const CART_READ_STALLED_POLLS = 4;
const REQUEST_NEXT_CART_PAGE = `(() => {
  const root = document.documentElement;
  window.scrollTo({ top: root.scrollHeight, behavior: "instant" });
  window.dispatchEvent(new Event("scroll"));
  return true;
})()`;
const require = createRequire(import.meta.url);

function buyerPrefixFromPostingNumber(postingNumber: string): string | null {
  const match = postingNumber.match(/^(\d+)-[^-]+-\d+$/u);
  return match?.[1] ?? null;
}

function buyerPrefixHash(storeId: string, buyerPrefix: string, encryptionKey: string): string {
  return createHmac("sha256", encryptionKey).update(`${storeId}\u0000${buyerPrefix}`).digest("hex");
}

function buyerSnapshotHash(database: AppDatabase, storeId: string, buyerPrefix: string): string | null {
  const items = database.prepare(`SELECT p.posting_number,pi.offer_id,pi.quantity FROM postings p
    JOIN posting_items pi ON pi.posting_id=p.id WHERE p.store_id=? AND p.posting_number LIKE ? AND p.status='awaiting_packaging'
    AND p.cancelled_at_ms IS NULL ORDER BY p.posting_number,pi.offer_id`).all(storeId, `${buyerPrefix}-%`);
  return items.length ? createHash("sha256").update(JSON.stringify(items)).digest("hex") : null;
}

/** Returns a stable empty history object when a posting number has no buyer prefix. */
function emptyBuyerHistory(): BuyerHistorySummary {
  return { syncState: "not_started", syncError: null, ordersInYear: 0, deliveredOrders: 0, cancelledOrders: 0, refusalOrders: 0, returnCount: 0, returnedPieces: 0, latestOutcome: null, latestAt: null, orderSequenceByPostingNumber: {}, recentOrders: [] };
}

function parseCli<T>(output: string): T {
  const unwrap = (parsed: CliEnvelope<T> | T): T => {
    const envelope = parsed as CliEnvelope<T>;
    if (envelope.ok === false) throw new Error(envelope.error?.message ?? envelope.error?.hint ?? "飞书请求失败");
    return envelope.ok === true ? envelope.data as T : parsed as T;
  };
  try { return unwrap(JSON.parse(output) as CliEnvelope<T> | T); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  const lines = output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try { return unwrap(JSON.parse(lines[index]!) as CliEnvelope<T> | T); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  throw new Error("飞书 CLI 未返回可解析结果");
}

function valid1688Url(value: string): boolean {
  try {
    const url = new URL(value);
    return url.hostname === "detail.1688.com" && /^\/offer\/\d+\.html$/u.test(url.pathname);
  } catch {
    return false;
  }
}

function normalizeMappingUrl(value: unknown): string {
  const text = String(value ?? "").trim();
  return text.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/u)?.[2] ?? text;
}

function extractOfferId(value: string): string | null {
  try { return new URL(value).pathname.match(/^\/offer\/(\d+)\.html$/u)?.[1] ?? null; } catch { return null; }
}

/** Builds the read-only product and seller probe executed by OpenCLI. */
export function buildStockPrepOfferReaderScript(productId: string, skuIds: string[]): string {
  return String.raw`(() => {
    const desiredSkuIds=${JSON.stringify(skuIds)};
    const decode=(value)=>{const node=document.createElement('textarea');node.innerHTML=String(value??'');return node.value.trim()};
    const scripts=[...document.scripts].map((node)=>node.textContent||'').join('\n');
    const matches=scripts.match(/\{[^{}]*"skuId"\s*:\s*"?\d+"?[^{}]*\}/g)||[];
    const records=matches.map((text)=>{try{return JSON.parse(text)}catch{return null}}).filter(Boolean);
    const skus=desiredSkuIds.flatMap((desiredSkuId)=>{
      const sku=records.find((value)=>String(value.skuId)===desiredSkuId);
      if(!sku)return [];
      const explicit=[sku.sku1,sku.sku2].map(decode).filter(Boolean);
      const specAttrs=decode(sku.specAttrs).split(/\s*>\s*/u).map((value)=>value.trim()).filter(Boolean);
      const available=sku.canBookCount;
      const availableQuantity=available==null||available===''||!Number.isFinite(Number(available))?null:Number(available);
      return [{skuId:String(sku.skuId),attributes:explicit.length>=2?explicit:specAttrs,availableQuantity}];
    });
    // Only use the seller identity explicitly attached to this offer's page data.
    const context=window.context?.result;
    const offer=context?.data?.Root?.fields?.dataJson;
    const base=offer?.offerBaseInfo;
    const result={url:location.href,supplierNames:[],supplierConflict:false,skus};
    if(String(base?.offerId)!==${JSON.stringify(productId)})return result;

    const id=(value)=>typeof value==='string'?value.trim():Number.isSafeInteger(value)&&value>0?String(value):'';
    const name=(value)=>typeof value==='string'?value.trim():'';
    const bound={userId:id(base.sellerUserId),memberId:id(base.sellerMemberId)};
    if(!bound.userId&&!bound.memberId)return result;

    const seller=context.global?.globalData?.model?.sellerModel;
    const quoted=offer.tempModel;
    const candidates=[{userId:id(seller?.userId),memberId:id(seller?.memberId),name:name(seller?.companyName)}];
    if(String(quoted?.offerId)===${JSON.stringify(productId)}){
      candidates.push({userId:id(quoted.sellerUserId),memberId:id(quoted.sellerMemberId),name:name(quoted.companyName)});
    }
    const ids=['userId','memberId'];
    if(ids.some(key=>new Set([bound,...candidates].map(source=>source[key]).filter(Boolean)).size>1)){
      return {...result,supplierConflict:true};
    }
    const names=new Set(candidates.filter(source=>source.name&&ids.some(key=>bound[key]&&bound[key]===source[key])).map(source=>source.name));
    const shop=context.data?.productTitle?.fields?.shopInfo;
    const displayName=name(shop?.companyName);
    // A display alias is usable only when the same shop card declares a verified legal name.
    if(displayName&&names.has(name(shop?.authCompanyName)))names.add(displayName);
    return {...result,supplierNames:[...names]};
  })()`;
}

/** Reads one authoritative cart snapshot; missing SKUs are zero only in a complete list. */
export function buildCartQuantityReaderScript(targets: CartReaderTarget[], dropship: boolean): string {
  return String.raw`(() => {
    const targets=${JSON.stringify(targets)};
    const expectedPath=${JSON.stringify(dropship ? "/daixiao_cart.htm" : "/cart.htm")};
    const expectedPurchaseType=${JSON.stringify(dropship ? "consign_purchase_type" : "main_purchase_type")};
    const notReady={state:'not_ready',pageNo:null,totalSkuCount:null,rowCount:0,quantities:{}};
    if(location.hostname!=='cart.1688.com'||location.pathname!==expectedPath)return notReady;
    // Both layouts expose the same cart model, through different React ancestors.
    const anchor=document.querySelector('[data-cart-v2-main-panel]')
      ??document.querySelector('[class*=cart--container] [class*=header-bar--container]');
    const fiberKey=anchor&&Object.keys(anchor).find((key)=>key.startsWith('__reactFiber$'));
    let fiber=fiberKey?anchor[fiberKey]:null;
    let rootModel=null;
    for(let depth=0;fiber&&depth<16;depth+=1,fiber=fiber.return){
      const props=fiber.memoizedProps;
      if(props?.type==='root'&&props.fields){rootModel=props;break;}
    }
    const fields=rootModel?.fields;
    if(rootModel?.status!=='normal'||fields.purchaseType!==expectedPurchaseType)return notReady;

    const valid=fields.validSkuCargos;
    const invalid=fields.invalidSkuCargos;
    const arraysReady=Array.isArray(valid)&&Array.isArray(invalid);
    const rowCount=arraysReady?valid.length+invalid.length:0;
    const page=fields.pageMeta;
    const pageNo=Number.isSafeInteger(page?.pageNo)&&page.pageNo>=1?page.pageNo:null;
    // Loaded rows accumulate across pages, but ordinary counts describe only the latest page.
    const unpaginatedEmpty=page==null&&(fields.cartPageOption==null||fields.cartPageOption.endPage===true)
      &&fields.totalSkuCount===0&&fields.cartSkuData?.totalSkuCount===0&&fields.cartSkuData.validSkuCount===0;
    const total=unpaginatedEmpty?0:page?.cartTotalSkuCount;
    const totalSkuCount=Number.isSafeInteger(total)&&total>=0?total:null;
    const incomplete={state:'incomplete',pageNo,totalSkuCount,rowCount,quantities:{}};
    if(!arraysReady||totalSkuCount===null)return incomplete;
    if(!unpaginatedEmpty&&(pageNo===null||typeof page.isEndPage!=='boolean'))return incomplete;
    if(page?.isEndPage===false&&rowCount<totalSkuCount)return {...incomplete,state:'has_more'};
    if((!unpaginatedEmpty&&page.isEndPage!==true)||rowCount!==totalSkuCount)return incomplete;

    const sumBySku=new Map();
    const cartIds=new Set();
    const invalidSkuKeys=new Set();
    const isId=(value)=>typeof value==='string'?/^\d+$/u.test(value):Number.isSafeInteger(value)&&value>0;
    const registerRow=(row)=>{
      const cartId=row?.cartId;
      if(!isId(row?.offerId)||!isId(row?.skuId)||!isId(cartId)||cartIds.has(String(cartId)))return null;
      cartIds.add(String(cartId));
      return String(row.offerId)+'\u0000'+String(row.skuId);
    };
    for(const row of valid){
      const key=registerRow(row);
      if(key===null||!isId(row.quantity))return incomplete;
      const quantity=Number(row.quantity);
      if(!Number.isSafeInteger(quantity)||quantity<=0)return incomplete;
      const sum=(sumBySku.get(key)??0)+quantity;
      if(!Number.isSafeInteger(sum))return incomplete;
      sumBySku.set(key,sum);
    }
    for(const row of invalid){
      const key=registerRow(row);
      if(key===null)return incomplete;
      invalidSkuKeys.add(key);
    }
    const quantities=Object.fromEntries(targets.map((target)=>{
      const key=target.productId+'\u0000'+target.skuId;
      return [target.key,invalidSkuKeys.has(key)?null:sumBySku.get(key)??0];
    }));
    return {state:'complete',pageNo,totalSkuCount,rowCount,quantities};
  })()`;
}

function parseRecords(output: string): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const line of output.split(/\r?\n/u)) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const fields = parsed.fields;
      if (fields && typeof fields === "object" && !Array.isArray(fields)) rows.push(fields as Record<string, unknown>);
    } catch { /* CLI diagnostics and artifact summaries are not record rows. */ }
  }
  if (rows.length) return rows;
  try {
    const envelope = JSON.parse(output) as CliEnvelope<{ data?: unknown[][]; fields?: string[]; record_id_list?: string[] }>;
    const result = envelope.data && !Array.isArray(envelope.data) ? envelope.data as { data?: unknown[][]; fields?: string[]; record_id_list?: string[] } : envelope as unknown as { data?: unknown[][]; fields?: string[]; record_id_list?: string[] };
    if (Array.isArray(result.data) && Array.isArray(result.fields)) {
      return result.data.map((cells, index) => ({ ...Object.fromEntries(result.fields!.map((field, cellIndex) => [field, cells[cellIndex]])), record_id: result.record_id_list?.[index] }));
    }
  } catch { /* Fall through to the human-readable table parser. */ }
  const tableRows = output.split(/\r?\n/u).filter((line) => line.startsWith("|"));
  if (tableRows.length < 3) return rows;
  const headers = tableRows[0]!.split("|").slice(1, -1).map((cell) => cell.trim());
  for (const line of tableRows.slice(2)) {
    const values = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (values.length === headers.length) rows.push(Object.fromEntries(headers.map((header, index) => [header, values[index]])));
  }
  return rows;
}

/** Reads a configured Feishu Base and correlates awaiting FBS/realFBS postings by offer_id. */
export class StockPrepService {
  private batchRunning = false;
  private activeProgress: { batchId: string; phase: StockPrepBatchProgress["phase"]; detail: string; submitted: Set<string>; currentItem: StockPrepBatchProgress["currentItem"] } | null = null;
  private authorization: { state: "pending" | "complete" | "failed"; message?: string; url?: string; qrCode?: string } | null = null;

  public constructor(private readonly database: AppDatabase, private readonly settings: SettingsRepository, private readonly config: AppConfig, private readonly runtime: StockPrepRuntime = {}) {
    const now = Date.now();
    this.database.prepare("UPDATE stock_prep_order_states SET state='uncertain',error='服务重启时加购结果尚未确认',updated_at_ms=? WHERE state='adding'").run(now);
    this.database.prepare("UPDATE stock_prep_batch_items SET status='uncertain',error='服务重启时加购结果尚未确认',updated_at_ms=? WHERE status IN ('queued','running')").run(now);
    this.database.prepare("UPDATE stock_prep_batches SET status='completed_with_errors',completed_count=(SELECT COUNT(*) FROM stock_prep_batch_items WHERE batch_id=stock_prep_batches.id),finished_at_ms=? WHERE status IN ('queued','running')").run(now);
  }

  /** Reports verified Feishu OAuth and Browser Bridge health without exposing credentials. */
  public async getConnectionState(): Promise<Record<string, unknown>> {
    let profile = this.getFeishuProfile();
    if ((this.runtime.platform ?? process.platform) === "win32") {
      profile = await this.resolveWindowsFeishuProfile() ?? profile;
    }
    let feishu: Record<string, unknown> = { connected: false, profile, userName: null, message: "尚未完成飞书授权" };
    if (profile) {
      try {
        const status = parseCli<Record<string, unknown>>(await this.feishu(["auth", "status", "--json", "--verify"], profile));
        const identities = status.identities as { user?: { status?: string; userName?: string; tokenStatus?: string } } | undefined;
        const connected = identities?.user?.status === "ready" && identities.user.tokenStatus === "valid";
        feishu = { connected, profile, userName: identities?.user?.userName ?? null, message: connected ? "飞书用户授权有效" : "飞书用户授权不可用" };
      } catch (error) { feishu = { connected: false, profile, userName: null, message: error instanceof Error ? error.message : "飞书连接失败" }; }
    }
    const sourceCount = this.database.prepare("SELECT COUNT(*) AS count FROM store_sku_sources").get() as { count: number };
    const bridge = this.runtime.browserHealth ? await this.runtime.browserHealth() : await (await import("./opencli-runtime")).diagnoseOpenCliBridge(defaultOpenCliPath());
    return {
      platform: process.platform,
      feishu: { ...feishu, appIdConfigured: Boolean(this.settings.get(APP_ID_KEY)), appSecretConfigured: Boolean(this.settings.get(APP_SECRET_KEY)), authorization: this.authorization },
      configuredStoreCount: sourceCount.count,
      browserBridge: bridge,
      dropshipSuppliers: this.getDropshipSuppliers(),
    };
  }

  /** Stores Feishu app credentials encrypted for a Windows service account. */
  public configureFeishuApp(appId: string, appSecret: string): void {
    const cleanAppId = appId.trim(); const cleanSecret = appSecret.trim();
    if (!/^cli_[A-Za-z0-9]+$/u.test(cleanAppId) || cleanSecret.length < 8) throw new Error("请检查飞书 App ID 和 App Secret");
    const profile = `ozon-stock-prep-${randomUUID().slice(0, 8)}`;
    this.settings.set(APP_ID_KEY, cleanAppId);
    this.settings.set(APP_SECRET_KEY, encryptSecret(cleanSecret, this.config.ENCRYPTION_KEY));
    this.settings.set(PROFILE_KEY, profile);
  }

  /** Starts Feishu's device authorization and continues polling in the server process. */
  public async beginFeishuAuthorization(): Promise<{ verificationUrl: string; qrCode: string }> {
    let profile = this.getFeishuProfile();
    if ((this.runtime.platform ?? process.platform) === "win32") profile = await this.resolveWindowsFeishuProfile(true);
    if (!profile) throw new Error("请先配置飞书 App ID 与 App Secret");
    const started = parseCli<{ verification_url: string; device_code: string }>(await this.feishu(["auth", "login", "--domain", "base", "--no-wait", "--json"], profile));
    if (!started.verification_url || !started.device_code) throw new Error("飞书没有返回设备授权链接");
    const qrCode = await QRCode.toDataURL(started.verification_url, { margin: 1, width: 220 });
    this.authorization = { state: "pending", url: started.verification_url, qrCode };
    void this.finishFeishuAuthorization(profile, started.device_code);
    return { verificationUrl: started.verification_url, qrCode };
  }

  private async finishFeishuAuthorization(profile: string, deviceCode: string): Promise<void> {
    try { await this.feishu(["auth", "login", "--device-code", deviceCode], profile); this.authorization = { state: "complete", message: "飞书用户授权完成" }; }
    catch (error) { this.authorization = { state: "failed", message: error instanceof Error ? error.message : "飞书授权失败" }; }
  }

  public getSource(storeId: string): { url: string } | null {
    const row = this.database.prepare("SELECT source_url FROM store_sku_sources WHERE store_id=?").get(storeId) as { source_url: string } | undefined;
    return row ? { url: row.source_url } : null;
  }

  /** Returns whether Ozon order data was synchronized for this store within the last hour. */
  public hasFreshOrderSyncCache(storeId: string, now = Date.now()): boolean {
    const refreshedAt = Number(this.settings.get(`${ORDER_SYNC_CACHE_KEY_PREFIX}${storeId}`));
    return Number.isSafeInteger(refreshedAt) && refreshedAt > 0 && refreshedAt <= now && now - refreshedAt < ORDER_SYNC_CACHE_TTL_MS;
  }

  /** Returns the last successful Ozon order-sync timestamp for the store. */
  public getLastOrderSyncAt(storeId: string): number | null {
    const refreshedAt = Number(this.settings.get(`${ORDER_SYNC_CACHE_KEY_PREFIX}${storeId}`));
    return Number.isSafeInteger(refreshedAt) && refreshedAt > 0 ? refreshedAt : null;
  }

  /** Persists the successful order synchronization time across page visits and service restarts. */
  public markOrderSyncCacheFresh(storeId: string, refreshedAt = Date.now()): void {
    this.settings.set(`${ORDER_SYNC_CACHE_KEY_PREFIX}${storeId}`, String(refreshedAt));
  }

  /** Returns buyer-prefix blacklist entries without exposing any Ozon customer identifier. */
  public listBuyerBlacklist(storeId: string): Record<string, unknown>[] {
    const rows = this.database.prepare("SELECT id,buyer_prefix_ciphertext,status,source,reason_code,summary,evidence_orders_json,rule_version,notes,created_at_ms,updated_at_ms FROM stock_prep_buyer_blacklist WHERE store_id=? ORDER BY updated_at_ms DESC")
      .all(storeId) as Array<Record<string, unknown> & { buyer_prefix_ciphertext: string | null }>;
    return rows.map(({ buyer_prefix_ciphertext, ...row }) => ({
      ...row,
      buyerPrefix: buyer_prefix_ciphertext ? decryptSecret(buyer_prefix_ciphertext, this.config.ENCRYPTION_KEY) : null,
      evidenceOrders: JSON.parse(String(row.evidence_orders_json ?? "[]")) as string[],
    }));
  }

  /** Adds or updates one buyer-prefix record while keeping Agent submissions as candidates. */
  public upsertBuyerBlacklist(storeId: string, input: { buyerPrefix: string; status: "candidate" | "active"; source: "manual" | "agent" | "order"; reasonCode: string; summary?: string; evidenceOrders?: string[]; ruleVersion?: string; notes?: string }): void {
    const now = Date.now();
    const buyerPrefix = input.buyerPrefix.trim();
    if (!/^\d{3,30}$/u.test(buyerPrefix)) throw new Error("买家编号必须是 posting_number 的第一段数字");
    const hash = buyerPrefixHash(storeId, buyerPrefix, this.config.ENCRYPTION_KEY);
    const existing = this.database.prepare("SELECT id,status FROM stock_prep_buyer_blacklist WHERE store_id=? AND buyer_key_hash=?").get(storeId, hash) as { id: string; status: string } | undefined;
    if (input.source === "agent" && existing && existing.status !== "candidate") {
      this.database.prepare("INSERT INTO stock_prep_buyer_blacklist_events (id,entry_id,actor,action,details_json,created_at_ms) VALUES (?,?,?,?,?,?)")
        .run(randomUUID(), existing.id, "agent", "candidate-submission-ignored", JSON.stringify({ reasonCode: input.reasonCode }), Date.now());
      return;
    }
    const id = existing?.id ?? randomUUID();
    const status = input.status;
    this.database.prepare(`INSERT INTO stock_prep_buyer_blacklist (id,store_id,buyer_key_hash,buyer_prefix_ciphertext,status,source,reason_code,summary,evidence_orders_json,rule_version,notes,created_at_ms,updated_at_ms)
      VALUES (?,?,?, ?,?,?,?,?,?,?,?,?,?) ON CONFLICT(store_id,buyer_key_hash) DO UPDATE SET buyer_prefix_ciphertext=excluded.buyer_prefix_ciphertext,status=excluded.status,source=excluded.source,reason_code=excluded.reason_code,summary=excluded.summary,evidence_orders_json=excluded.evidence_orders_json,rule_version=excluded.rule_version,notes=excluded.notes,updated_at_ms=excluded.updated_at_ms`)
      .run(id, storeId, hash, encryptSecret(buyerPrefix, this.config.ENCRYPTION_KEY), status, input.source, input.reasonCode, input.summary ?? null, JSON.stringify(input.evidenceOrders ?? []), input.ruleVersion ?? null, input.notes ?? null, now, now);
    this.database.prepare("INSERT INTO stock_prep_buyer_blacklist_events (id,entry_id,actor,action,details_json,created_at_ms) VALUES (?,?,?,?,?,?)")
      .run(randomUUID(), id, input.source, existing ? "updated" : "created", JSON.stringify({ reasonCode: input.reasonCode }), now);
  }

  /** Adds the buyer prefix parsed from a three-part posting number to the active blacklist. */
  public addOrderBuyerToBlacklist(storeId: string, postingNumber: string, reason: string): void {
    const buyerPrefix = buyerPrefixFromPostingNumber(postingNumber);
    if (!buyerPrefix) throw new Error("发货单号格式无效，无法读取买家编号");
    const hash = buyerPrefixHash(storeId, buyerPrefix, this.config.ENCRYPTION_KEY);
    const existing = this.database.prepare("SELECT id FROM stock_prep_buyer_blacklist WHERE store_id=? AND buyer_key_hash=?").get(storeId, hash) as { id: string } | undefined;
    const id = existing?.id ?? randomUUID();
    const now = Date.now();
    this.database.prepare(`INSERT INTO stock_prep_buyer_blacklist
      (id,store_id,buyer_key_hash,buyer_prefix_ciphertext,status,source,reason_code,summary,evidence_orders_json,created_at_ms,updated_at_ms)
      VALUES (?,?,?,?,'active','order','manual_order',?,?,?,?)
      ON CONFLICT(store_id,buyer_key_hash) DO UPDATE SET buyer_prefix_ciphertext=excluded.buyer_prefix_ciphertext,status='active',source='order',reason_code='manual_order',summary=excluded.summary,updated_at_ms=excluded.updated_at_ms`)
      .run(id, storeId, hash, encryptSecret(buyerPrefix, this.config.ENCRYPTION_KEY), reason.trim(), JSON.stringify([postingNumber]), now, now);
    this.database.prepare("INSERT INTO stock_prep_buyer_blacklist_events (id,entry_id,actor,action,details_json,created_at_ms) VALUES (?,?,?,?,?,?)")
      .run(randomUUID(), id, "manual", existing ? "activated" : "created", JSON.stringify({ postingNumber, buyerPrefix }), now);
  }

  /** Changes a candidate or active entry without allowing an Agent to perform this transition. */
  public updateBuyerBlacklist(storeId: string, id: string, status: "active" | "inactive", actor: string): void {
    const result = this.database.prepare("UPDATE stock_prep_buyer_blacklist SET status=?,updated_at_ms=? WHERE store_id=? AND id=?")
      .run(status, Date.now(), storeId, id);
    if (!result.changes) throw new Error("黑名单记录不存在");
    this.database.prepare("INSERT INTO stock_prep_buyer_blacklist_events (id,entry_id,actor,action,details_json,created_at_ms) VALUES (?,?,?,?,?,?)")
      .run(randomUUID(), id, actor, status, "{}", Date.now());
  }

  /** Returns the supplier names routed to the 1688 dropship cart. */
  public getDropshipSuppliers(): string[] {
    try {
      const value: unknown = JSON.parse(this.settings.get(DROPSHIP_SUPPLIERS_KEY) ?? "[]");
      return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))] : [];
    } catch { return []; }
  }

  /** Stores the local 1688 supplier-name allowlist. */
  public saveDropshipSupplierNames(names: string[]): string[] {
    const normalized = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
    if (normalized.length > 100 || normalized.some((name) => name.length > 120)) throw new Error("供应商名单最多 100 家，每个名称不超过 120 个字符");
    this.settings.set(DROPSHIP_SUPPLIERS_KEY, JSON.stringify(normalized));
    return normalized;
  }

  public async saveStoreSource(storeId: string, url: string): Promise<{ url: string; tableId: string }> {
    const profile = this.getFeishuProfile();
    if (!profile) throw new Error("尚未连接飞书 CLI，请先在本机完成飞书授权");
    const resolved = parseCli<Record<string, unknown>>(await this.feishu(["base", "+url-resolve", "--url", url, "--as", "user"]));
    if (resolved.resource_type !== "bitable" || typeof resolved.base_token !== "string") throw new Error("链接不是飞书多维表格");
    const blocks = parseCli<{ blocks?: Array<{ id: string; type: string; name: string }> }>(await this.feishu(["base", "+base-block-list", "--base-token", resolved.base_token, "--type", "table", "--format", "json", "--as", "user"]));
    const targetId = typeof resolved.table_id === "string" ? resolved.table_id : typeof resolved.block_id === "string" ? resolved.block_id : null;
    const table = blocks.blocks?.find((item) => item.id === targetId) ?? blocks.blocks?.find((item) => item.name === "SKU映射") ?? (blocks.blocks?.length === 1 ? blocks.blocks[0] : undefined);
    if (!table?.id) throw new Error("多维表格中未找到唯一的 SKU映射数据表");
    const fields = parseCli<{ fields?: Array<{ name: string; type: string }> }>(await this.feishu(["base", "+field-list", "--base-token", resolved.base_token, "--table-id", table.id, "--as", "user"]));
    for (const name of ["货号", "1688商品链接", "1688 SKU ID"]) {
      if (!fields.fields?.some((field) => field.name === name && field.type === "text")) throw new Error(`SKU映射表缺少文本字段：${name}`);
    }
    this.database.prepare(`INSERT INTO store_sku_sources (store_id, source_url, base_token, table_id, updated_at_ms)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(store_id) DO UPDATE SET source_url=excluded.source_url,
      base_token=excluded.base_token, table_id=excluded.table_id, updated_at_ms=excluded.updated_at_ms`)
      .run(storeId, url, resolved.base_token, table.id, Date.now());
    return { url, tableId: table.id };
  }

  public async scan(storeId: string): Promise<StockPrepScanView> {
    const source = this.database.prepare("SELECT source_url,base_token,table_id FROM store_sku_sources WHERE store_id=?").get(storeId) as StockPrepStoreRow | undefined;
    if (!source) throw new Error("请先为该店铺配置飞书 SKU 映射表");
    const rows = this.database.prepare(`SELECT p.store_id,s.name AS store_name,p.posting_number,p.order_number,p.order_at_ms,p.shipment_deadline_at_ms,pi.offer_id,pi.name,pi.quantity,
        image.primary_image_url AS image_url,states.state,states.error,states.completion_method,states.completion_note
      FROM postings p JOIN stores s ON s.id=p.store_id JOIN posting_items pi ON pi.posting_id=p.id
      LEFT JOIN product_images image ON image.store_id=p.store_id AND image.sku=pi.sku
      LEFT JOIN stock_prep_order_states states ON states.store_id=p.store_id AND states.posting_number=p.posting_number AND states.offer_id=pi.offer_id
      WHERE p.store_id=? AND s.platform='ozon' AND p.fulfillment_mode IN ('FBS','RFBS')
        AND p.status='awaiting_packaging' AND p.cancelled_at_ms IS NULL
      ORDER BY pi.offer_id,p.posting_number`).all(storeId) as OrderRow[];
    const mappings = await this.readMappings(source);
    const mappingCounts = new Map<string, number>();
    const skuCounts = new Map<string, number>();
    for (const mapping of mappings) {
      mappingCounts.set(mapping.offerId, (mappingCounts.get(mapping.offerId) ?? 0) + 1);
      if (mapping.skuId) skuCounts.set(mapping.skuId, (skuCounts.get(mapping.skuId) ?? 0) + 1);
    }
    const mappingByOffer = new Map(mappings.map((mapping) => [mapping.offerId, mapping]));
    const orderTotals = new Map<string, number>();
    for (const row of rows) orderTotals.set(row.order_number, (orderTotals.get(row.order_number) ?? 0) + row.quantity);
    const buyerOrders = new Map<string, Map<string, number>>();
    const currentOrdersByBuyer = new Map<string, OrderRow[]>();
    for (const row of rows) {
      const prefix = buyerPrefixFromPostingNumber(row.posting_number);
      if (!prefix) continue;
      const orders = buyerOrders.get(prefix) ?? new Map<string, number>();
      orders.set(row.order_number, Math.min(orders.get(row.order_number) ?? Number.MAX_SAFE_INTEGER, row.order_at_ms));
      buyerOrders.set(prefix, orders);
      const buyerRows = currentOrdersByBuyer.get(prefix) ?? [];
      buyerRows.push(row);
      currentOrdersByBuyer.set(prefix, buyerRows);
    }
    const currentOrderIndexes = new Map<string, number>();
    for (const [prefix, orderNumbers] of buyerOrders) {
      [...orderNumbers].sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0])).forEach(([orderNumber], index) => currentOrderIndexes.set(`${prefix}\u0000${orderNumber}`, index + 1));
    }
    const historyByBuyer = new Map<string, BuyerHistorySummary>();
    const riskByBuyerOrder = new Map<string, { level: BuyerRiskLevel; blacklistStatus: string | null; approved: boolean; currentOrderCount: number; currentOrderIndex: number | null }>();
    for (const row of rows) {
      const prefix = buyerPrefixFromPostingNumber(row.posting_number);
      const riskKey = prefix ? `${prefix}\u0000${row.order_number}` : `@${row.posting_number}`;
      const currentOrderCount = prefix ? buyerOrders.get(prefix)?.size ?? 1 : 1;
      const currentOrderIndex = prefix ? currentOrderIndexes.get(`${prefix}\u0000${row.order_number}`) ?? null : null;
      if (prefix && !historyByBuyer.has(prefix)) historyByBuyer.set(prefix, this.getBuyerHistorySummary(storeId, prefix, currentOrdersByBuyer.get(prefix) ?? []));
      const hash = prefix ? buyerSnapshotHash(this.database, storeId, prefix) : null;
      const approval = prefix ? this.database.prepare("SELECT snapshot_hash FROM stock_prep_risk_approvals WHERE store_id=? AND order_number=?").get(storeId, prefix) as { snapshot_hash: string } | undefined : undefined;
      const blacklistKey = prefix ? buyerPrefixHash(storeId, prefix, this.config.ENCRYPTION_KEY) : null;
      const blacklist = blacklistKey ? this.database.prepare("SELECT status FROM stock_prep_buyer_blacklist WHERE store_id=? AND buyer_key_hash=?").get(storeId, blacklistKey) as { status: string } | undefined : undefined;
      const previous = riskByBuyerOrder.get(riskKey);
      const active = previous?.level === "blacklist" || blacklist?.status === "active";
      let level: BuyerRiskLevel = "none";
      if (active) level = "blacklist";
      else if (orderTotals.get(row.order_number)! >= 2 || currentOrderCount > 1) level = "review";
      riskByBuyerOrder.set(riskKey, { level, blacklistStatus: active ? "active" : blacklist?.status ?? previous?.blacklistStatus ?? null, approved: Boolean(hash) && approval?.snapshot_hash === hash, currentOrderCount, currentOrderIndex });
    }
    const groups = new Map<string, StockPrepGroupView>();
    for (const row of rows) {
      const mapping = mappingByOffer.get(row.offer_id);
      // 飞书货号或 SKU 重复时整组拦截，避免错误映射被合并加购。
      let mappingError: string | null = null;
      if (!mapping) mappingError = "飞书未找到该货号";
      else if (mappingCounts.get(row.offer_id) !== 1) mappingError = "飞书货号重复";
      else if ((skuCounts.get(mapping.skuId) ?? 0) > 1) mappingError = "飞书 1688 SKU ID 重复";
      else if (!valid1688Url(mapping.url)) mappingError = "1688 商品链接无效";
      else if (!/^\d+$/u.test(mapping.skuId)) mappingError = "1688 SKU ID 无效";
      const validMapping = mapping && !mappingError ? mapping : null;
      const mapped = validMapping !== null;
      const orderState = row.state;
      const state: StockPrepState = mapped ? (orderState === "unmatched" ? "pending" : orderState ?? "pending") : orderState === "added" || orderState === "adding" || orderState === "failed" || orderState === "uncertain" ? orderState : "unmatched";
      if (!orderState) {
        this.database.prepare(`INSERT INTO stock_prep_order_states (store_id,posting_number,offer_id,state,error,updated_at_ms) VALUES (?,?,?,?,?,?)`)
          .run(storeId, row.posting_number, row.offer_id, state, mapped ? null : mappingError, Date.now());
      } else if (orderState === "pending" || orderState === "unmatched") {
        this.database.prepare("UPDATE stock_prep_order_states SET state=?,error=?,completion_method=NULL,completion_note=NULL,updated_at_ms=? WHERE store_id=? AND posting_number=? AND offer_id=?")
          .run(state, mapped ? null : mappingError, Date.now(), storeId, row.posting_number, row.offer_id);
      }
      const groupKey = validMapping ? `${validMapping.url}\u0000${validMapping.skuId}` : `unmatched:${row.offer_id}`;
      const currentError = mapped ? (state === "pending" ? null : row.error) : mappingError;
      const prefix = buyerPrefixFromPostingNumber(row.posting_number);
      const risk = riskByBuyerOrder.get(prefix ? `${prefix}\u0000${row.order_number}` : `@${row.posting_number}`)!;
      const risky = orderTotals.get(row.order_number)! >= 2;
      const group = groups.get(groupKey) ?? { offerUrl: validMapping?.url ?? null, offerId: row.offer_id, skuId: validMapping?.skuId ?? null, imageUrl: row.image_url, status: state, quantity: 0, orders: [], error: currentError };
      group.imageUrl ??= row.image_url;
      group.quantity += row.quantity;
      const completionMethod = row.completion_method ?? (state === "added" ? row.error?.includes("无飞书映射") ? "manual_unmapped" : row.error?.startsWith("人工确认") ? "manual_mapped" : "automatic" : null);
      group.orders.push({ postingNumber: row.posting_number, orderNumber: row.order_number, buyerPrefix: prefix, offerId: row.offer_id, productName: row.name, imageUrl: row.image_url, quantity: row.quantity, orderQuantity: orderTotals.get(row.order_number)!, riskLevel: risk.level, blacklistStatus: risk.blacklistStatus, currentOrderCount: risk.currentOrderCount, currentOrderIndex: risk.currentOrderIndex, shipmentDeadlineAt: row.shipment_deadline_at_ms, buyerHistory: prefix ? historyByBuyer.get(prefix)! : emptyBuyerHistory(), approved: risk.approved, state, error: currentError, selectedByDefault: state === "pending" && risk.level !== "blacklist" && (!risky && risk.currentOrderCount <= 1 || risk.approved), postingSkuCount: 0, postingPieceCount: 0, postingCanAdd: false, postingBlockReason: null, completionMethod, completionNote: row.completion_note });
      if (group.status !== state) group.status = group.status === "unmatched" || state === "unmatched" ? "unmatched" : "pending";
      groups.set(groupKey, group);
    }
    const entriesByPosting = new Map<string, Array<{ group: StockPrepGroupView; order: StockPrepOrderView }>>();
    for (const group of groups.values()) {
      for (const order of group.orders) {
        const entries = entriesByPosting.get(order.postingNumber) ?? [];
        entries.push({ group, order });
        entriesByPosting.set(order.postingNumber, entries);
      }
    }
    for (const entries of entriesByPosting.values()) {
      const skuCount = new Set(entries.map(({ order }) => order.offerId)).size;
      const pieceCount = entries.reduce((sum, { order }) => sum + order.quantity, 0);
      const blocked = entries.find(({ group, order }) => {
        if (order.riskLevel === "blacklist" || order.riskLevel === "review" && !order.approved) return true;
        if (order.state === "added") return false;
        if (!group.offerUrl || !group.skuId || order.state === "unmatched") return true;
        return !["pending", "failed"].includes(order.state);
      });
      const actionable = entries.some(({ group, order }) => Boolean(group.offerUrl && group.skuId) && ["pending", "failed"].includes(order.state));
      let blockReason: string | null = null;
      if (blocked) {
        const { group, order } = blocked;
        if (order.riskLevel === "blacklist") blockReason = `同一发货单中的货号 ${order.offerId} 命中买家黑名单`;
        else if (order.riskLevel === "review" && !order.approved) blockReason = `同一发货单中的货号 ${order.offerId} 尚未完成人工风险确认`;
        else if (!group.offerUrl || !group.skuId || order.state === "unmatched") blockReason = `同一发货单中的货号 ${order.offerId} ${order.error ?? group.error ?? "没有有效飞书映射"}`;
        else if (order.state === "uncertain") blockReason = `同一发货单中的货号 ${order.offerId} 加购结果待核实`;
        else if (order.state === "adding") blockReason = `同一发货单中的货号 ${order.offerId} 正在加购`;
        else blockReason = `同一发货单中的货号 ${order.offerId} 当前不能加购`;
      } else if (!actionable) blockReason = "该发货单所有商品均已标记已加购";
      const canAdd = blockReason === null;
      for (const { order } of entries) {
        order.postingSkuCount = skuCount;
        order.postingPieceCount = pieceCount;
        order.postingCanAdd = canAdd;
        order.postingBlockReason = blockReason;
        order.selectedByDefault = order.selectedByDefault && canAdd;
      }
    }
    const buyerHistorySync = this.database.prepare("SELECT state,from_at_ms,to_at_ms,processed_count,return_count,error,updated_at_ms FROM stock_prep_risk_sync WHERE store_id=?").get(storeId) as Record<string, unknown> | undefined;
    return { storeId, groups: [...groups.values()], buyerHistorySync: buyerHistorySync ?? null, lastOrderSyncAt: this.getLastOrderSyncAt(storeId) };
  }

  /** Builds a one-year buyer summary while excluding every order in the current awaiting-packaging set. */
  private getBuyerHistorySummary(storeId: string, buyerPrefix: string, currentOrders: OrderRow[]): BuyerHistorySummary {
    const since = Date.now() - 365 * 24 * 60 * 60 * 1000;
    const posts = this.database.prepare(`SELECT posting_number,order_number,status,order_at_ms,cancellation_initiator,cancellation_type
      FROM postings WHERE store_id=? AND posting_number LIKE ? AND fulfillment_mode IN ('FBS','RFBS') AND order_at_ms>=?
      ORDER BY order_at_ms DESC,posting_number DESC`).all(storeId, `${buyerPrefix}-%`, since) as Array<{ posting_number: string; order_number: string; status: string; order_at_ms: number; cancellation_initiator: string | null; cancellation_type: string | null }>;
    const currentPostingNumbers = new Set(currentOrders.map((order) => order.posting_number));
    const currentOrderNumbers = new Set(currentOrders.map((order) => order.order_number));
    const historicalPosts = posts.filter((post) => !currentPostingNumbers.has(post.posting_number) && !currentOrderNumbers.has(post.order_number));
    const orderMap = new Map<string, (typeof posts)[number]>();
    for (const post of historicalPosts) if (!orderMap.has(post.order_number)) orderMap.set(post.order_number, post);
    const returns = this.database.prepare(`SELECT r.return_id,r.posting_number,r.order_number,r.quantity,r.return_type,r.returned_at_ms,r.return_reason,r.visual_status
      FROM stock_prep_buyer_returns r JOIN postings p ON p.store_id=r.store_id AND (p.posting_number=r.posting_number OR (r.order_number IS NOT NULL AND p.order_number=r.order_number))
      WHERE r.store_id=? AND p.posting_number LIKE ? AND p.order_at_ms>=?`).all(storeId, `${buyerPrefix}-%`, since) as Array<{ return_id: string; posting_number: string; order_number: string | null; quantity: number; return_type: string; returned_at_ms: number | null; return_reason: string | null; visual_status: string | null }>;
    const historicalReturns = returns.filter((item) => !currentPostingNumbers.has(item.posting_number) && !(item.order_number && currentOrderNumbers.has(item.order_number)));
    const returnsByOrder = new Map<string, typeof returns>();
    const historicalOrderByPosting = new Map(historicalPosts.map((post) => [post.posting_number, post.order_number]));
    for (const item of historicalReturns) {
      const key = item.order_number ?? historicalOrderByPosting.get(item.posting_number) ?? item.posting_number;
      const list = returnsByOrder.get(key) ?? [];
      if (!list.some((existing) => existing.return_id === item.return_id)) list.push(item);
      returnsByOrder.set(key, list);
    }
    const recentOrders = [...orderMap.values()].slice(0, 3).map((post) => {
      const orderReturns = returnsByOrder.get(post.order_number) ?? [];
      return {
        postingNumber: post.posting_number,
        status: post.status,
        orderAt: post.order_at_ms,
        cancellationInitiator: post.cancellation_initiator,
        cancellationType: post.cancellation_type,
        returns: orderReturns.map((item) => ({ type: item.return_type, reason: item.return_reason, status: item.visual_status, quantity: item.quantity })),
      };
    });
    const cancelledOrders = [...orderMap.values()].filter((post) => /cancel/iu.test(post.status)).length;
    const deliveredOrders = [...orderMap.values()].filter((post) => /deliver/iu.test(post.status) && !/cancel/iu.test(post.status)).length;
    const refusalOrderNumbers = new Set(historicalReturns.filter((item) => item.return_type === "PartialReturn" || /отказ|refus/iu.test(item.return_reason ?? "")).map((item) => item.order_number ?? item.posting_number));
    const latest = recentOrders[0];
    const latestReturn = latest?.returns[0];
    const latestOutcome = latestReturn ? `退货：${latestReturn.reason ?? latestReturn.type}` : latest ? latest.status : null;
    const orderSequenceByPostingNumber = Object.fromEntries(historicalPosts.map((post) => [post.posting_number, [...orderMap.values()].filter((order) => order.order_at_ms < post.order_at_ms || (order.order_at_ms === post.order_at_ms && order.order_number.localeCompare(post.order_number) <= 0)).length]));
    const currentOrderDates = new Map<string, number>();
    for (const order of currentOrders) currentOrderDates.set(order.order_number, Math.min(currentOrderDates.get(order.order_number) ?? Number.MAX_SAFE_INTEGER, order.order_at_ms));
    const orderedCurrentOrders = [...currentOrderDates].sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]));
    for (const [index, [orderNumber, orderAt]] of orderedCurrentOrders.entries()) {
      const historyBeforeOrder = [...orderMap.values()].filter((order) => order.order_at_ms < orderAt || (order.order_at_ms === orderAt && order.order_number.localeCompare(orderNumber) < 0)).length;
      const sequence = historyBeforeOrder + index + 1;
      for (const order of currentOrders) if (order.order_number === orderNumber) orderSequenceByPostingNumber[order.posting_number] = sequence;
    }
    const syncRow = this.database.prepare("SELECT state,error FROM stock_prep_risk_sync WHERE store_id=?").get(storeId) as { state: BuyerHistorySummary["syncState"]; error: string | null } | undefined;
    return {
      syncState: syncRow?.state ?? "not_started", syncError: syncRow?.error ?? null, ordersInYear: orderMap.size, deliveredOrders, cancelledOrders,
      refusalOrders: refusalOrderNumbers.size, returnCount: new Set(historicalReturns.map((item) => item.return_id)).size,
      returnedPieces: historicalReturns.reduce((sum, item) => sum + item.quantity, 0), latestOutcome, latestAt: latest?.orderAt ?? null,
      orderSequenceByPostingNumber, recentOrders,
    };
  }

  public async createBatch(storeId: string, keys: Array<{ postingNumber: string; offerId: string }>): Promise<{ id: string; status: string }> {
    if (this.batchRunning) throw new Error("已有加购批次正在执行");
    this.batchRunning = true;
    try {
    const uniqueKeys = [...new Map(keys.map((key) => [`${key.postingNumber}\u0000${key.offerId}`, key])).values()];
    if (!uniqueKeys.length) throw new Error("请至少选择一笔待采购订单");
    const placeholders = uniqueKeys.map(() => "(?, ?)").join(",");
    const parameters = uniqueKeys.flatMap((key) => [key.postingNumber, key.offerId]);
    const selected = this.database.prepare(`SELECT p.store_id,p.posting_number,pi.offer_id,pi.quantity FROM postings p JOIN posting_items pi ON pi.posting_id=p.id
      WHERE p.store_id=? AND p.status='awaiting_packaging' AND p.cancelled_at_ms IS NULL AND p.fulfillment_mode IN ('FBS','RFBS')
        AND (p.posting_number,pi.offer_id) IN (${placeholders})`).all(storeId, ...parameters) as Array<{ posting_number: string; offer_id: string; quantity: number }>;
    if (selected.length !== uniqueKeys.length) throw new Error("部分订单已不符合待采购条件，请重新扫描");
    const scan = await this.scan(storeId);
    const orderMap = new Map<string, { group: { offerUrl: string | null; skuId: string | null; offerId: string }; order: StockPrepOrderView }>();
    for (const group of scan.groups) for (const order of group.orders) orderMap.set(`${order.postingNumber}\u0000${order.offerId}`, { group, order });
    const selectedIds = new Set(uniqueKeys.map((key) => `${key.postingNumber}\u0000${key.offerId}`));
    const selectedPostingNumbers = new Set(uniqueKeys.map((key) => key.postingNumber));
    for (const postingNumber of selectedPostingNumbers) {
      const postingEntries = [...orderMap.values()].filter(({ order }) => order.postingNumber === postingNumber);
      const reference = postingEntries[0]?.order;
      if (!reference?.postingCanAdd) throw new Error(`发货单 ${postingNumber} 暂停加购：${reference?.postingBlockReason ?? "整单条件不完整"}`);
      const missing = postingEntries.filter(({ group, order }) => group.offerUrl && group.skuId && ["pending", "failed"].includes(order.state) && !selectedIds.has(`${order.postingNumber}\u0000${order.offerId}`));
      if (missing.length) throw new Error(`发货单 ${postingNumber} 必须整单加购，尚未选择货号 ${missing.map(({ order }) => order.offerId).join("、")}`);
    }
    const itemGroups = new Map<string, { url: string; skuId: string; offerId: string; quantity: number; keys: string[] }>();
    for (const key of uniqueKeys) {
      const match = orderMap.get(`${key.postingNumber}\u0000${key.offerId}`);
      if (!match || !match.group.offerUrl || !match.group.skuId || !["pending", "failed"].includes(match.order.state)) throw new Error(`订单 ${key.postingNumber} 当前不能加购`);
      if (match.order.riskLevel === "blacklist") throw new Error(`订单 ${match.order.orderNumber} 的买家在黑名单中，禁止加购`);
      if (match.order.riskLevel === "review" && !match.order.approved) throw new Error(`发货单 ${match.order.postingNumber} 属于买家风险待确认组，请先人工确认`);
      const id = `${match.group.offerUrl}\u0000${match.group.skuId}`;
      const group = itemGroups.get(id) ?? { url: match.group.offerUrl, skuId: match.group.skuId, offerId: key.offerId, quantity: 0, keys: [] };
      group.quantity += match.order.quantity;
      group.keys.push(`${key.postingNumber}\u0000${key.offerId}`);
      itemGroups.set(id, group);
    }
    const batchId = randomUUID();
    const now = Date.now();
    this.database.transaction(() => {
      this.database.prepare("INSERT INTO stock_prep_batches (id,store_id,status,total_count,created_at_ms) VALUES (?,?,'queued',?,?)")
        .run(batchId, storeId, itemGroups.size, now);
      const insert = this.database.prepare(`INSERT INTO stock_prep_batch_items (id,batch_id,offer_url,offer_id,sku_id,quantity,order_keys_json,status,created_at_ms,updated_at_ms)
        VALUES (?,?,?,?,?,?,?,'queued',?,?)`);
      const update = this.database.prepare("UPDATE stock_prep_order_states SET state='adding',batch_id=?,error=NULL,completion_method=NULL,completion_note=NULL,updated_at_ms=? WHERE store_id=? AND posting_number=? AND offer_id=? AND state IN ('pending','failed')");
      for (const item of itemGroups.values()) {
        insert.run(randomUUID(), batchId, item.url, item.offerId, item.skuId, item.quantity, JSON.stringify(item.keys), now, now);
        for (const key of item.keys) {
          const [postingNumber, offerId] = key.split("\u0000") as [string, string];
          if (update.run(batchId, now, storeId, postingNumber, offerId).changes !== 1) throw new Error(`订单 ${postingNumber} 的采购状态已变化，请重新扫描`);
        }
      }
    })();
    void this.processBatch(batchId, storeId);
    return { id: batchId, status: "queued" };
    } catch (error) {
      this.batchRunning = false;
      throw error;
    }
  }

  /** Approves the current pending-item snapshot for every order sharing one buyer prefix. */
  public approveRiskOrder(storeId: string, buyerPrefix: string): void {
    if (!/^\d{3,30}$/u.test(buyerPrefix)) throw new Error("买家编号格式无效");
    const snapshotHash = buyerSnapshotHash(this.database, storeId, buyerPrefix);
    if (!snapshotHash) throw new Error("该买家已没有待打包订单");
    this.database.prepare(`INSERT INTO stock_prep_risk_approvals (store_id,order_number,snapshot_hash,approved_at_ms)
      VALUES (?,?,?,?) ON CONFLICT(store_id,order_number) DO UPDATE SET snapshot_hash=excluded.snapshot_hash,approved_at_ms=excluded.approved_at_ms`)
      .run(storeId, buyerPrefix, snapshotHash, Date.now());
  }

  /** Revokes approval for all current orders sharing the buyer prefix. */
  public revokeRiskOrderApproval(storeId: string, buyerPrefix: string): void {
    if (!/^\d{3,30}$/u.test(buyerPrefix)) throw new Error("买家编号格式无效");
    const result = this.database.prepare("DELETE FROM stock_prep_risk_approvals WHERE store_id=? AND order_number=?")
      .run(storeId, buyerPrefix);
    if (!result.changes) throw new Error("订单当前没有人工放行状态");
  }

  public getBatch(id: string): Record<string, unknown> | null {
    const batch = this.database.prepare("SELECT * FROM stock_prep_batches WHERE id=?").get(id) as Record<string, unknown> | undefined;
    if (!batch) return null;
    const items = this.database.prepare("SELECT * FROM stock_prep_batch_items WHERE batch_id=? ORDER BY created_at_ms").all(id) as Array<StockPrepBatchItemRow & { status: string }>;
    const active = this.activeProgress?.batchId === id ? this.activeProgress : null;
    const progress: StockPrepBatchProgress | null = active ? {
      phase: active.phase, detail: active.detail, currentItem: active.currentItem,
      submittedCount: active.submitted.size,
      processedCount: items.filter((item) => active.submitted.has(item.id) || ["added", "failed", "uncertain"].includes(item.status)).length,
    } : null;
    return { ...batch, items, progress };
  }

  public getLatestBatch(storeId: string): Record<string, unknown> | null {
    const batch = this.database.prepare("SELECT id FROM stock_prep_batches WHERE store_id=? ORDER BY created_at_ms DESC LIMIT 1").get(storeId) as { id: string } | undefined;
    return batch ? this.getBatch(batch.id) : null;
  }

  /** Lists recent batches so operators can retrieve diagnostics after another batch starts. */
  public listRecentBatches(storeId: string): Array<{ id: string; status: string; created_at_ms: number }> {
    return this.database.prepare("SELECT id,status,created_at_ms FROM stock_prep_batches WHERE store_id=? ORDER BY created_at_ms DESC LIMIT 20")
      .all(storeId) as Array<{ id: string; status: string; created_at_ms: number }>;
  }

  /** Reads only the batch-scoped diagnostic file for an authenticated download. */
  public readBatchDiagnostics(id: string): string | null {
    if (!/^[0-9a-f-]{36}$/iu.test(id)) return null;
    const path = join(this.config.DATA_DIR, "logs", "stock-prep", `${id}.ndjson`);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }

  /** Writes bounded, non-sensitive batch events without changing the purchasing outcome on I/O errors. */
  private recordDiagnostic(batchId: string, event: Record<string, string | number | boolean | null>): void {
    try {
      const directory = join(this.config.DATA_DIR, "logs", "stock-prep");
      mkdirSync(directory, { recursive: true });
      const path = join(directory, `${batchId}.ndjson`);
      const line = `${JSON.stringify({ at: new Date().toISOString(), batchId, ...event })}\n`;
      if ((!existsSync(path) ? 0 : statSync(path).size) + Buffer.byteLength(line) <= DIAGNOSTIC_MAX_BYTES) appendFileSync(path, line, { mode: 0o600 });
    } catch { /* Diagnostics must never affect a cart operation. */ }
  }

  /** Removes expired batch logs without touching unrelated service logs. */
  private pruneDiagnostics(): void {
    try {
      const directory = join(this.config.DATA_DIR, "logs", "stock-prep");
      if (!existsSync(directory)) return;
      for (const name of readdirSync(directory)) {
        if (!/^[0-9a-f-]{36}\.ndjson$/iu.test(name)) continue;
        const path = join(directory, name);
        if (Date.now() - statSync(path).mtimeMs > DIAGNOSTIC_RETENTION_MS) unlinkSync(path);
      }
    } catch { /* Retention errors must not block purchasing. */ }
  }

  /** Resets operator-selected terminal cart states without changing the actual 1688 cart. */
  public resetOrders(storeId: string, keys: Array<{ postingNumber: string; offerId: string }>): number {
    const update = this.database.prepare(`UPDATE stock_prep_order_states SET state='pending',batch_id=NULL,error=NULL,completion_method=NULL,completion_note=NULL,updated_at_ms=?
      WHERE store_id=? AND posting_number=? AND offer_id=? AND state IN ('added','failed','uncertain')`);
    let count = 0;
    this.database.transaction(() => { for (const key of keys) count += update.run(Date.now(), storeId, key.postingNumber, key.offerId).changes; })();
    return count;
  }

  /** Marks selected mapped orders as manually confirmed in the 1688 cart. */
  public async markOrdersAdded(storeId: string, keys: Array<{ postingNumber: string; offerId: string }>): Promise<number> {
    const snapshot = await this.scan(storeId);
    const orders = new Map(snapshot.groups.flatMap((group) => group.orders.map((order) => [`${order.postingNumber}\u0000${order.offerId}`, order] as const)));
    for (const key of keys) {
      const order = orders.get(`${key.postingNumber}\u0000${key.offerId}`);
      if (!order || !["pending", "failed", "uncertain"].includes(order.state)) throw new Error(`订单 ${key.postingNumber} 当前不能人工标记已加购`);
      if (order.riskLevel === "blacklist") throw new Error(`订单 ${key.postingNumber} 命中买家黑名单，不能标记`);
      if (order.riskLevel === "review" && !order.approved) throw new Error(`发货单 ${key.postingNumber} 需先完成人工风险确认`);
    }
    const update = this.database.prepare(`UPDATE stock_prep_order_states SET state='added',batch_id=NULL,error='人工确认已加入1688购物车',
      completion_method='manual_mapped',completion_note=NULL,updated_at_ms=?
      WHERE store_id=? AND posting_number=? AND offer_id=? AND state IN ('pending','failed','uncertain')`);
    let count = 0;
    this.database.transaction(() => { for (const key of keys) count += update.run(Date.now(), storeId, key.postingNumber, key.offerId).changes; })();
    return count;
  }

  /** Separately records an operator-confirmed purchase for an SKU that has no valid Feishu mapping. */
  public async markUnmatchedOrdersAdded(storeId: string, keys: Array<{ postingNumber: string; offerId: string }>, note: string): Promise<number> {
    const normalizedNote = note.trim();
    if (!normalizedNote || normalizedNote.length > 500) throw new Error("人工采购备注不能为空且不能超过500个字符");
    const snapshot = await this.scan(storeId);
    const orders = new Map(snapshot.groups.flatMap((group) => group.orders.map((order) => [`${order.postingNumber}\u0000${order.offerId}`, order] as const)));
    for (const key of keys) {
      const order = orders.get(`${key.postingNumber}\u0000${key.offerId}`);
      if (!order || order.state !== "unmatched") throw new Error(`订单 ${key.postingNumber} 不是未匹配SKU，不能使用人工采购确认`);
      if (order.riskLevel === "blacklist") throw new Error(`订单 ${key.postingNumber} 命中买家黑名单，不能标记`);
      if (order.riskLevel === "review" && !order.approved) throw new Error(`发货单 ${key.postingNumber} 需先完成人工风险确认`);
    }
    const update = this.database.prepare(`UPDATE stock_prep_order_states SET state='added',batch_id=NULL,error='人工确认已采购（无飞书映射）',
      completion_method='manual_unmapped',completion_note=?,updated_at_ms=?
      WHERE store_id=? AND posting_number=? AND offer_id=? AND state='unmatched'`);
    let count = 0;
    this.database.transaction(() => { for (const key of keys) count += update.run(normalizedNote, Date.now(), storeId, key.postingNumber, key.offerId).changes; })();
    return count;
  }

  /** Returns current shipping units with the number of mapped SKUs in each posting. */
  public listFulfillmentPostings(storeId: string): Array<Record<string, unknown>> {
    const rows = this.database.prepare(`SELECT p.posting_number, p.status, p.fulfillment_mode, p.shipment_deadline_at_ms,
      COUNT(DISTINCT pi.offer_id) AS sku_count, SUM(pi.quantity) AS piece_count,
      COUNT(DISTINCT CASE WHEN states.state='added' THEN pi.offer_id END) AS added_sku_count,
      GROUP_CONCAT(pi.offer_id, '、') AS offer_ids
      FROM postings p JOIN posting_items pi ON pi.posting_id=p.id
      LEFT JOIN stock_prep_order_states states ON states.store_id=p.store_id AND states.posting_number=p.posting_number AND states.offer_id=pi.offer_id
      WHERE p.store_id=? AND p.fulfillment_mode IN ('FBS','RFBS') AND p.cancelled_at_ms IS NULL
        AND p.status IN ('awaiting_packaging','awaiting_registration','awaiting_deliver')
      GROUP BY p.posting_number ORDER BY CASE
        WHEN p.status='awaiting_packaging' AND COUNT(DISTINCT CASE WHEN states.state='added' THEN pi.offer_id END)=COUNT(DISTINCT pi.offer_id) THEN 0
      WHEN p.status='awaiting_packaging' THEN 1 ELSE 2 END,p.shipment_deadline_at_ms`).all(storeId) as Array<Record<string, unknown>>;
    return rows.map((posting) => {
      let prepare_block_reason: string | null = null;
      if (posting.status === "awaiting_registration") prepare_block_reason = "已提交备货，等待 Ozon 登记";
      else if (posting.status === "awaiting_deliver") prepare_block_reason = "已完成备货，等待发运";
      else if (posting.status !== "awaiting_packaging") prepare_block_reason = "该发货单已进入后续流程";
      else if (Number(posting.sku_count) !== 1) prepare_block_reason = "多SKU订单，请到Ozon后台人工备货";
      else if (Number(posting.piece_count) !== 1) prepare_block_reason = "多件订单，请到Ozon后台人工备货";
      else if (Number(posting.added_sku_count) !== 1) prepare_block_reason = "商品尚未标记已加购";
      return { ...posting, can_prepare: prepare_block_reason === null, prepare_block_reason };
    });
  }

  /** Releases uncertain orders only after a separate cart check confirmed no quantity was added. */
  public resolveUncertainAsFailed(storeId: string, keys: Array<{ postingNumber: string; offerId: string }>): number {
    const update = this.database.prepare(`UPDATE stock_prep_order_states SET state='failed',error='人工核对购物车后确认未增加数量',completion_method=NULL,completion_note=NULL,updated_at_ms=?
      WHERE store_id=? AND posting_number=? AND offer_id=? AND state='uncertain'`);
    let count = 0;
    this.database.transaction(() => { for (const key of keys) count += update.run(Date.now(), storeId, key.postingNumber, key.offerId).changes; })();
    return count;
  }

  private async readMappings(source: StockPrepStoreRow): Promise<Mapping[]> {
    const pageSize = 200;
    const records: Array<Record<string, unknown>> = [];
    for (let offset = 0; ; offset += pageSize) {
      const output = await this.feishu(["base", "+record-list", "--base-token", source.base_token, "--table-id", source.table_id,
        "--field-id", "货号", "--field-id", "1688商品链接", "--field-id", "1688 SKU ID", "--limit", String(pageSize), "--offset", String(offset), "--format", "json", "--as", "user"]);
      const page = parseRecords(output);
      records.push(...page);
      if (page.length < pageSize) break;
    }
    return records.map((row) => ({ offerId: String(row["货号"] ?? "").trim(), url: normalizeMappingUrl(row["1688商品链接"]), skuId: String(row["1688 SKU ID"] ?? "").trim() })).filter((row) => row.offerId);
  }

  private getFeishuProfile(): string | null {
    if ((this.runtime.platform ?? process.platform) === "win32") return this.settings.get(PROFILE_KEY);
    return "ozon-team-wiki";
  }

  /** Reuses an existing Lark CLI profile for this App ID, avoiding duplicate App ID registration. */
  private async resolveWindowsFeishuProfile(createIfMissing = false): Promise<string | null> {
    const appId = this.settings.get(APP_ID_KEY);
    const secretValue = this.settings.get(APP_SECRET_KEY);
    if (!appId || !secretValue) return null;
    try {
      const profiles = JSON.parse(await this.feishu(["profile", "list"], undefined, undefined, false)) as Array<{ name?: string; appId?: string }>;
      const existing = profiles.find((item) => item.appId === appId && item.name);
      if (existing?.name) {
        this.settings.set(PROFILE_KEY, existing.name);
        return existing.name;
      }
    } catch { /* A new profile may not exist yet; create it below only when requested. */ }
    if (!createIfMissing) return null;
    const profile = `ozon-stock-prep-${randomUUID().slice(0, 8)}`;
    const secret = decryptSecret(secretValue, this.config.ENCRYPTION_KEY);
    await this.feishu(["profile", "add", "--name", profile, "--app-id", appId, "--app-secret-stdin"], undefined, secret, false);
    this.settings.set(PROFILE_KEY, profile);
    return profile;
  }

  private getFeishuCliPath(): string {
    const packageJson = require.resolve("@larksuite/cli/package.json");
    return join(dirname(packageJson), "bin", (this.runtime.platform ?? process.platform) === "win32" ? "lark-cli.exe" : "lark-cli");
  }

  private async feishu(args: string[], explicitProfile?: string, stdinSecret?: string, includeProfile = true): Promise<string> {
    const profile = explicitProfile ?? this.getFeishuProfile();
    if (includeProfile && !profile) throw new Error("飞书尚未授权");
    if (this.runtime.feishu) return this.runtime.feishu(args, includeProfile ? profile : null, stdinSecret);
    const executable = this.getFeishuCliPath();
    return new Promise((resolve, reject) => {
      const child = spawn(executable, includeProfile ? [...args, "--profile", profile!] : args, { shell: false, windowsHide: true, stdio: [stdinSecret ? "pipe" : "ignore", "pipe", "pipe"] });
      const stdout: Buffer[] = []; const stderr: Buffer[] = [];
      child.stdout!.on("data", (chunk: Buffer) => stdout.push(chunk)); child.stderr!.on("data", (chunk: Buffer) => stderr.push(chunk));
      if (stdinSecret) { child.stdin!.write(`${stdinSecret}\n`); child.stdin!.end(); }
      child.once("error", () => reject(new Error("未找到飞书 CLI，请重启工具后重试")));
      child.once("close", (code) => code === 0 ? resolve(Buffer.concat(stdout).toString("utf8")) : reject(new Error(Buffer.concat(stderr).toString("utf8").trim() || `飞书 CLI 退出码 ${code}`)));
    });
  }

  private runBrowser(session: string, args: string[], timeoutMs?: number): Promise<string> {
    return this.runtime.openCli ? this.runtime.openCli(session, args) : runOpenCli(defaultOpenCliPath(), ["browser", session, ...args], timeoutMs);
  }

  private async processBatch(batchId: string, storeId: string): Promise<void> {
    const now = Date.now();
    this.activeProgress = { batchId, phase: "initializing", detail: "正在校验加购前购物车", submitted: new Set(), currentItem: null };
    this.pruneDiagnostics();
    const itemCount = this.database.prepare("SELECT COUNT(*) AS count FROM stock_prep_batch_items WHERE batch_id=?").get(batchId) as { count: number };
    this.recordDiagnostic(batchId, { phase: "batch_start", itemCount: itemCount.count });
    this.database.prepare("UPDATE stock_prep_batches SET status='running',started_at_ms=? WHERE id=?").run(now, batchId);
    const session = `stock-prep-${batchId.slice(0, 8)}`;
    let cartMutationStarted = false;
    try {
      const items = this.database.prepare("SELECT * FROM stock_prep_batch_items WHERE batch_id=? ORDER BY created_at_ms").all(batchId) as StockPrepBatchItemRow[];
      const cartTargets: CartSkuTarget[] = [];
      for (const item of items) {
        const productId = extractOfferId(item.offer_url);
        if (productId) cartTargets.push({ ...item, productId, cartKey: `${productId}\u0000${item.sku_id}` });
        else this.finishBatchItem(batchId, storeId, item, "failed", "1688 商品链接格式无效");
      }
      const before = await this.readCarts(session, cartTargets, batchId, "before");
      const readableTargets = cartTargets.filter((target) => {
        if (CART_MODES.every((mode) => before[mode]?.[target.cartKey] != null)) return true;
        this.finishBatchItem(batchId, storeId, target, "failed", "加购前购物车数量未能确认，本次未执行加购");
        this.recordDiagnostic(batchId, { phase: "baseline_rejected", skuId: target.sku_id, productId: target.productId, status: "failed" });
        return false;
      });
      const attempted: ResolvedSkuTarget[] = [];
      this.activeProgress.phase = "adding";
      this.activeProgress.detail = "正在逐个提交加购，提交后统一复核";
      const productGroups = new Map<string, CartSkuTarget[]>();
      for (const target of readableTargets) productGroups.set(target.productId, [...(productGroups.get(target.productId) ?? []), target]);
      for (const group of productGroups.values()) {
        let targets: ResolvedSkuTarget[] = [];
        this.activeProgress.currentItem = { offerId: group[0]!.offer_id, skuId: group[0]!.sku_id };
        try {
          const resolved = await this.resolveProductTargets(session, group);
          targets = resolved.targets;
          for (const failure of resolved.failures) this.finishBatchItem(batchId, storeId, failure.item, "failed", failure.error);
          if (!targets.length) continue;
          const prepared = await this.addResolvedSkuGroup(session, targets);
          for (const target of prepared.attempted) this.recordDiagnostic(batchId, { phase: "click", skuId: target.sku_id, productId: target.productId, mode: target.dropship ? "dropship" : "wholesale", quantity: target.quantity });
          for (const failure of prepared.failures) this.finishBatchItem(batchId, storeId, failure.item, "failed", failure.error);
          attempted.push(...prepared.attempted);
          cartMutationStarted ||= prepared.clickStarted;
        } catch (error) {
          const uncertain = error instanceof Error && error.message.startsWith("UNCERTAIN:");
          const message = error instanceof Error ? error.message.replace(/^UNCERTAIN:/u, "") : "1688 加购失败";
          if (uncertain) {
            attempted.push(...targets);
            cartMutationStarted = true;
          }
          else for (const target of targets.length ? targets : group) this.finishBatchItem(batchId, storeId, target, "failed", message);
        } finally {
          this.activeProgress.currentItem = null;
        }
      }

      const attemptedByCartKey = new Map<string, ResolvedSkuTarget[]>();
      for (const target of attempted) {
        const group = attemptedByCartKey.get(target.cartKey) ?? [];
        group.push(target);
        attemptedByCartKey.set(target.cartKey, group);
      }
      const verification = [...attemptedByCartKey].map(([cartKey, group]) => ({
        cartKey, group, dropship: group[0]!.dropship, expectedDelta: group.reduce((sum, target) => sum + target.quantity, 0),
      }));
      this.activeProgress.phase = "verifying";
      this.activeProgress.detail = "加购提交结束，正在整批复核购物车";
      this.activeProgress.currentItem = null;
      const after = await this.readCarts(session, attempted, batchId, "after");
      // Only a cart that disagrees with its expected snapshot is reopened, once and read-only.
      for (const mode of CART_MODES) {
        const needsRetry = verification.some(({ cartKey, dropship, expectedDelta }) => {
          const baseline = before[mode]?.[cartKey];
          const delta = dropship === (mode === "dropship") ? expectedDelta : 0;
          return baseline != null && after[mode]?.[cartKey] !== baseline + delta;
        });
        if (needsRetry) after[mode] = (await this.readCart(session, attempted, mode, batchId, "retry_1")) ?? after[mode];
      }
      for (const { cartKey, group, dropship, expectedDelta } of verification) {
        const mode = dropship ? "dropship" : "wholesale";
        const otherMode = dropship ? "wholesale" : "dropship";
        const beforeQuantity = before[mode]?.[cartKey] ?? null;
        const afterQuantity = after[mode]?.[cartKey] ?? null;
        const otherBefore = before[otherMode]?.[cartKey] ?? null;
        const otherAfter = after[otherMode]?.[cartKey] ?? null;
        const otherCartUnchanged = otherBefore !== null && otherAfter !== null && otherAfter === otherBefore;
        for (const target of group) {
          if (beforeQuantity !== null && afterQuantity !== null && afterQuantity - beforeQuantity === expectedDelta && otherCartUnchanged) {
            this.finishBatchItem(batchId, storeId, target, "added", null, beforeQuantity, afterQuantity);
            this.recordDiagnostic(batchId, { phase: "result", skuId: target.sku_id, productId: target.productId, status: "added", before: beforeQuantity, after: afterQuantity });
          } else {
            const reason = beforeQuantity === null || afterQuantity === null || otherBefore === null || otherAfter === null
              ? "购物车目标 SKU 未完整读取"
              : otherAfter !== otherBefore ? "另一购物车数量发生变化" : "目标购物车增加数量与预期不符";
            this.finishBatchItem(batchId, storeId, target, "uncertain", `${reason}：目标购物车 ${beforeQuantity ?? "未读到"} → ${afterQuantity ?? "未读到"}，预期增加 ${expectedDelta}；另一购物车 ${otherBefore ?? "未读到"} → ${otherAfter ?? "未读到"}`, beforeQuantity, afterQuantity);
            this.recordDiagnostic(batchId, { phase: "result", skuId: target.sku_id, productId: target.productId, status: "uncertain", reason, before: beforeQuantity, after: afterQuantity, expectedDelta, otherBefore, otherAfter });
          }
        }
      }
      const failed = this.database.prepare("SELECT COUNT(*) AS count FROM stock_prep_batch_items WHERE batch_id=? AND status<>'added'").get(batchId) as { count: number };
      this.database.prepare("UPDATE stock_prep_batches SET status=?,finished_at_ms=? WHERE id=?").run(failed.count ? "completed_with_errors" : "completed", Date.now(), batchId);
      this.recordDiagnostic(batchId, { phase: "batch_end", status: failed.count ? "completed_with_errors" : "completed", failedItems: failed.count });
    } catch (error) {
      const message = error instanceof Error ? error.message : "1688 购物车校验失败";
      const unfinished = this.database.prepare("SELECT * FROM stock_prep_batch_items WHERE batch_id=? AND status IN ('queued','running')").all(batchId) as StockPrepBatchItemRow[];
      for (const item of unfinished) this.finishBatchItem(batchId, storeId, item, cartMutationStarted ? "uncertain" : "failed", message);
      this.database.prepare("UPDATE stock_prep_batches SET status='completed_with_errors',finished_at_ms=? WHERE id=?").run(Date.now(), batchId);
      this.recordDiagnostic(batchId, { phase: "batch_end", status: "completed_with_errors", reason: "cart_or_browser_error", clickStarted: cartMutationStarted });
    } finally {
      await this.runBrowser(session, ["close"]).catch(() => undefined);
      this.activeProgress = null;
      this.batchRunning = false;
    }
  }

  /** Opens one offer page and resolves all requested SKU IDs from the page's authoritative SKU map. */
  private async resolveProductTargets(session: string, items: CartSkuTarget[]): Promise<{ targets: ResolvedSkuTarget[]; failures: TargetFailure[] }> {
    const productId = items[0]?.productId;
    if (!productId || items.some((item) => item.productId !== productId)) throw new Error("同组商品的 1688 商品 ID 不一致");
    const pageUrl = `https://detail.1688.com/offer/${productId}.html`;
    await this.runBrowser(session, ["open", pageUrl]);
    const skuIds = items.map((item) => item.sku_id);
    const detail = parseCli<{ url: string; supplierNames: string[]; supplierConflict: boolean; skus: Array<{ skuId: string; attributes: string[]; availableQuantity: number | null }> }>(
      await this.runBrowser(session, ["eval", buildStockPrepOfferReaderScript(productId, skuIds)]),
    );
    if (detail.url !== pageUrl) throw new Error(`1688 商品页地址不匹配，目标商品 ${productId} 未能打开`);
    if (detail.supplierConflict) throw new Error("1688 商品绑定的卖家身份冲突，已阻止加购");
    const [supplierName] = detail.supplierNames;
    if (!supplierName) throw new Error("无法识别 1688 供应商名称，已阻止加购");
    const dropship = this.getDropshipSuppliers().some((name) =>
      detail.supplierNames.some((verifiedName) => name.localeCompare(verifiedName, undefined, { sensitivity: "base" }) === 0));
    this.recordBatchRoute(items, supplierName, dropship ? "dropship" : "wholesale");
    const resolvedBySku = new Map(detail.skus.map((sku) => [sku.skuId, sku]));
    const targets: ResolvedSkuTarget[] = [];
    const failures: TargetFailure[] = [];
    for (const item of items) {
      const sku = resolvedBySku.get(item.sku_id);
      if (!sku) {
        failures.push({ item, error: `未匹配到 SKU：商品页不存在 SKU ID ${item.sku_id}，请检查飞书映射` });
        continue;
      }
      const attributes = sku.attributes.map((value) => value.trim()).filter(Boolean);
      if (attributes.length < 2) {
        failures.push({ item, error: `SKU ${item.sku_id} 的颜色或尺码规格信息不完整，请检查商品页面` });
        continue;
      }
      if (sku.availableQuantity !== null && sku.availableQuantity < item.quantity) {
        failures.push({ item, error: `库存不足：SKU ${item.sku_id} 可订购 ${sku.availableQuantity} 件，需要 ${item.quantity} 件` });
        continue;
      }
      targets.push({ ...item, attributes, supplierName, dropship, availableQuantity: sku.availableQuantity });
    }
    return { targets, failures };
  }

  /** Persists the supplier and selected cart route for the final batch report. */
  private recordBatchRoute(items: StockPrepBatchItemRow[], supplierName: string, cartMode: "wholesale" | "dropship"): void {
    const update = this.database.prepare("UPDATE stock_prep_batch_items SET supplier_name=?,cart_mode=?,updated_at_ms=? WHERE id=?");
    const updatedAt = Date.now();
    this.database.transaction(() => {
      for (const item of items) update.run(supplierName, cartMode, updatedAt, item.id);
    })();
  }

  /**
   * Submits each SKU independently so a late React input update cannot make one
   * specification disappear from a grouped cart request.
   */
  private async addResolvedSkuGroup(session: string, targets: ResolvedSkuTarget[]): Promise<PreparedSkuGroup> {
    const dropship = targets[0]?.dropship ?? false;
    if (!targets.length || targets.some((target) => target.productId !== targets[0]!.productId || target.dropship !== dropship)) {
      throw new Error("同组商品的加购路径不一致");
    }
    if (targets.length > 1) return this.addResolvedSkusIndividually(session, targets);

    for (const target of targets) {
      if (this.activeProgress) this.activeProgress.currentItem = { offerId: target.offer_id, skuId: target.sku_id };
      this.database.prepare("UPDATE stock_prep_batch_items SET status='running',updated_at_ms=? WHERE id=? AND status='queued'").run(Date.now(), target.id);
    }
    let frameIndex: number | null = null;
    if (dropship) {
      const opened = parseCli<{ clicked: boolean; count: number }>(await this.runBrowser(session, ["eval", String.raw`(() => {
        const buttons=[...document.querySelectorAll('button[data-click="DX_ORDER"]')].filter((button)=>button.innerText?.trim()==='代发下单'&&!button.disabled&&(button.offsetWidth||button.offsetHeight||button.getClientRects().length));
        if(buttons.length!==1)return {clicked:false,count:buttons.length};buttons[0].click();return {clicked:true,count:1};
      })()`]));
      if (!opened.clicked || opened.count !== 1) throw new Error(`“代发下单”入口无法唯一确认（匹配 ${opened.count} 个）`);
      frameIndex = await this.findDropshipSkuFrame(session);
    }

    const attempted: ResolvedSkuTarget[] = [];
    const failures: TargetFailure[] = [];
    for (const target of targets) {
      try {
        await this.fillResolvedSku(session, target, frameIndex);
        attempted.push(target);
      } catch (error) {
        failures.push({ item: target, error: error instanceof Error ? error.message : `SKU ${target.sku_id} 数量填写失败` });
      }
    }
    if (!attempted.length) {
      if (this.activeProgress) this.activeProgress.currentItem = null;
      return { attempted, failures, clickStarted: false };
    }

    let clickStarted = false;
    try {
      if (dropship) {
        const frameArgs = (script: string): string[] => ["eval", script, "--frame", String(frameIndex)];
        const prepared = parseCli<{ buttonCount: number }>(await this.runBrowser(session, frameArgs(String.raw`(() => {
          const buttons=[...document.querySelectorAll('button')].filter((button)=>/^加采购车(?:\s|$)/u.test(button.innerText?.trim()??'')&&!button.disabled&&(button.offsetWidth||button.offsetHeight||button.getClientRects().length));
          return {buttonCount:buttons.length};
        })()`)));
        if (prepared.buttonCount !== 1) throw new Error(`加购按钮定位失败：代发弹层中找到 ${prepared.buttonCount} 个“加采购车”按钮`);
        clickStarted = true;
        const click = parseCli<{ clicked: boolean; count: number }>(await this.runBrowser(session, frameArgs(String.raw`(() => {
          const buttons=[...document.querySelectorAll('button')].filter((button)=>/^加采购车(?:\s|$)/u.test(button.innerText?.trim()??'')&&!button.disabled&&(button.offsetWidth||button.offsetHeight||button.getClientRects().length));
          if(buttons.length!==1)return {clicked:false,count:buttons.length};buttons[0].click();return {clicked:true,count:1};
        })()`)));
        if (!click.clicked || click.count !== 1) throw new Error(`代发弹层“加采购车”按钮无法唯一确认（匹配 ${click.count} 个）`);
      } else {
        const prepared = parseCli<{ buttonCount: number; visible: boolean }>(await this.runBrowser(session, ["eval", String.raw`(() => {
          const buttons=[...document.querySelectorAll('button')].filter((button)=>/^加采购车(?:\s|$)/u.test(button.innerText?.trim()??'')&&!button.disabled&&(button.offsetWidth||button.offsetHeight||button.getClientRects().length));
          if(buttons.length!==1)return {buttonCount:buttons.length,visible:false};
          const button=buttons[0];button.scrollIntoView({block:'center',behavior:'instant'});const rect=button.getBoundingClientRect();
          return {buttonCount:1,visible:rect.width>0&&rect.height>0&&rect.top>=0&&rect.bottom<=window.innerHeight&&rect.left>=0&&rect.right<=window.innerWidth};
        })()`]));
        if (prepared.buttonCount !== 1) throw new Error(`加购按钮定位失败：商品页中找到 ${prepared.buttonCount} 个“加采购车”按钮`);
        if (!prepared.visible) throw new Error("加购按钮不可见：已尝试滚动，按钮仍未进入可视区域");
        clickStarted = true;
        const click = parseCli<{ clicked: boolean; count: number }>(await this.runBrowser(session, ["eval", String.raw`(() => {
          const buttons=[...document.querySelectorAll('button')].filter((button)=>/^加采购车(?:\s|$)/u.test(button.innerText?.trim()??'')&&!button.disabled&&(button.offsetWidth||button.offsetHeight||button.getClientRects().length));
          if(buttons.length!==1)return {clicked:false,count:buttons.length};buttons[0].click();return {clicked:true,count:1};
        })()`]));
        if (!click.clicked || click.count !== 1) throw new Error(`商品页“加采购车”按钮无法唯一确认（匹配 ${click.count} 个）`);
      }
      return { attempted, failures, clickStarted };
    } catch (error) {
      if (clickStarted && error instanceof Error && !error.message.startsWith("UNCERTAIN:")) throw new Error(`UNCERTAIN:${error.message}`);
      throw error;
    } finally {
      // A submitted click is not a verified cart result; only the later batch scan may mark it added.
      if (clickStarted && this.activeProgress) for (const target of attempted) this.activeProgress.submitted.add(target.id);
      if (this.activeProgress) this.activeProgress.currentItem = null;
    }
  }

  /** Reloads the offer between SKU submissions to keep every click isolated and idempotent. */
  private async addResolvedSkusIndividually(session: string, targets: ResolvedSkuTarget[]): Promise<PreparedSkuGroup> {
    const attempted: ResolvedSkuTarget[] = [];
    const failures: TargetFailure[] = [];
    let clickStarted = false;

    for (const [index, target] of targets.entries()) {
      if (this.activeProgress) this.activeProgress.currentItem = { offerId: target.offer_id, skuId: target.sku_id };
      try {
        if (index > 0) await this.runBrowser(session, ["open", `https://detail.1688.com/offer/${target.productId}.html`]);
        const prepared = await this.addResolvedSkuGroup(session, [target]);
        attempted.push(...prepared.attempted);
        failures.push(...prepared.failures);
        clickStarted ||= prepared.clickStarted;
      } catch (error) {
        const uncertain = error instanceof Error && error.message.startsWith("UNCERTAIN:");
        if (uncertain) {
          attempted.push(target);
          clickStarted = true;
          continue;
        }
        failures.push({ item: target, error: error instanceof Error ? error.message : `SKU ${target.sku_id} 加购失败` });
      }
    }

    return { attempted, failures, clickStarted };
  }

  /** Selects one resolved specification and changes quantity through 1688's own React controls. */
  private async fillResolvedSku(session: string, target: ResolvedSkuTarget, frameIndex: number | null): Promise<void> {
    const [color, size] = target.attributes;
    const frameArgs = (script: string): string[] => frameIndex === null ? ["eval", script] : ["eval", script, "--frame", String(frameIndex)];
    const colorResult = parseCli<{ found: boolean; active: boolean }>(await this.runBrowser(session, frameArgs(String.raw`(() => {
      const target=${JSON.stringify(color)};
      const buttons=[...document.querySelectorAll(${JSON.stringify(frameIndex === null ? ".sku-filter-button" : "button.sku-filter-button")})];
      const button=buttons.find((node)=>(node.querySelector('.label-name')||node).textContent?.trim()===target);
      if(!button)return {found:false,active:false};if(!button.classList.contains('active'))button.click();return {found:true,active:true};
    })()`)));
    if (!colorResult.found) throw new Error(`未匹配到颜色规格：页面中不存在“${color}”（SKU ${target.sku_id}）`);
    await (this.runtime.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))))(250);
    const adjusted = parseCli<{ sizeFound: boolean; visibleSizes: string[]; inputFound: boolean; actual: number; verified: boolean }>(await this.runBrowser(session, frameArgs(String.raw`(async() => {
      const expectedSkuId=${JSON.stringify(target.sku_id)};const expectedSize=${JSON.stringify(size)};const targetQuantity=${target.quantity};
      const normalizeSize=(value)=>String(value??'').trim().split(/体重/u)[0].trim();
      const rows=[...document.querySelectorAll('.expand-view-item')];
      const row=rows.find((node)=>normalizeSize((node.querySelector('.item-label')||node).textContent)===normalizeSize(expectedSize));
      const input=row?.querySelector('input.ant-input-number-input');
      const visibleSizes=rows.map((node)=>normalizeSize((node.querySelector('.item-label')||node).textContent)).filter(Boolean);
      if(!row||!input)return {sizeFound:Boolean(row),visibleSizes,inputFound:Boolean(input),actual:0,verified:false};
      const readQuantity=()=>Number(input.value||0);
      const wait=()=>new Promise((resolve)=>setTimeout(resolve,100));
      let actual=readQuantity();
      for(let step=0;actual>targetQuantity&&step<actual+2;step+=1){
        const minus=row.querySelector('[aria-label="minus"]:not(.disabled)');
        if(!minus)break;
        minus.click();
        await wait();
        actual=readQuantity();
      }
      for(let step=0;actual<targetQuantity&&step<targetQuantity+2;step+=1){
        const plus=row.querySelector('[aria-label="plus"]:not(.disabled)');
        if(!plus)break;
        plus.click();
        await wait();
        actual=readQuantity();
      }
      return {sizeFound:true,visibleSizes,inputFound:true,actual,verified:actual===targetQuantity,expectedSkuId};
    })()`)));
    if (!adjusted.sizeFound) throw new Error(`未匹配到可购买尺码“${size}”（SKU ${target.sku_id}）；页面可选尺码：${adjusted.visibleSizes.join("、") || "无"}`);
    if (!adjusted.inputFound) throw new Error(`数量输入框未找到：SKU ${target.sku_id} 的规格“${color} / ${size}”不可输入`);
    if (!adjusted.verified) throw new Error(`数量设置失败：目标 SKU ${target.sku_id} 需要 ${target.quantity} 件，页面实际为 ${adjusted.actual} 件`);
  }

  /** Waits for the cross-origin 1688 dropship SKU drawer created by the product page. */
  private async findDropshipSkuFrame(session: string): Promise<number> {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const frames = parseCli<BrowserFrame[]>(await this.runBrowser(session, ["frames"]));
      const frame = frames.find(({ url, name }) => name === "fullscreen-drawer-iframe" && url.includes("/od-panel/sku-panel.html") && url.includes("actionType=dxOrder"));
      if (frame) return frame.index;
      if (attempt < 11) await (this.runtime.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))))(250);
    }
    throw new Error("1688 代发规格 iframe 未打开");
  }

  /** Reads both cart modes without sharing or merging their quantities. */
  private async readCarts(session: string, targets: CartSkuTarget[], batchId: string, phase: string): Promise<CartSnapshots> {
    const snapshots: CartSnapshots = { wholesale: null, dropship: null };
    if (!targets.length) return snapshots;
    for (const mode of CART_MODES) snapshots[mode] = await this.readCart(session, targets, mode, batchId, phase);
    return snapshots;
  }

  /** Waits briefly for a complete cart model; a rendered page alone is not a valid baseline. */
  private async readCart(session: string, targets: CartSkuTarget[], mode: CartMode, batchId: string, phase: string): Promise<CartQuantities | null> {
    const dropship = mode === "dropship";
    if (this.activeProgress) {
      const action = this.activeProgress.phase === "initializing" ? "加购前校验" : "加购后复核";
      const modeName = dropship ? "代发车" : "批发车";
      this.activeProgress.detail = `${action}：正在读取${modeName}${phase.startsWith("retry") ? "（异常项只读补查）" : ""}`;
    }
    const script = buildCartQuantityReaderScript(targets.map(({ cartKey, productId, sku_id }) => ({ key: cartKey, productId, skuId: sku_id })), dropship);
    const startedAt = Date.now();
    let snapshot: CartReaderResult | null = null;
    let attempts = 0;
    let lastRequestedPage = 0;
    let stalledPolls = 0;
    let browserError = false;
    try {
      const url = dropship ? "https://cart.1688.com/daixiao_cart.htm" : "https://cart.1688.com/cart.htm";
      await this.runBrowser(session, ["open", url], CART_READ_TIMEOUT_MS);
      while (stalledPolls < CART_READ_STALLED_POLLS) {
        const remaining = CART_READ_TIMEOUT_MS - (Date.now() - startedAt);
        if (remaining <= 0) break;
        attempts += 1;
        snapshot = parseCli<CartReaderResult>(await this.runBrowser(session, ["eval", script], remaining));
        if (snapshot.state === "complete") break;
        if (snapshot.state === "has_more" && snapshot.pageNo !== null && snapshot.pageNo > lastRequestedPage) {
          const scrollTimeout = CART_READ_TIMEOUT_MS - (Date.now() - startedAt);
          if (scrollTimeout <= 0) break;
          // Trigger the cart's own infinite scroll only once for each page.
          await this.runBrowser(session, ["eval", REQUEST_NEXT_CART_PAGE], scrollTimeout);
          lastRequestedPage = snapshot.pageNo;
          stalledPolls = 0;
        } else if (++stalledPolls >= CART_READ_STALLED_POLLS) break;
        await (this.runtime.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(300);
      }
    } catch {
      browserError = true;
    }

    const quantities = snapshot?.state === "complete" ? snapshot.quantities : null;
    this.recordDiagnostic(batchId, {
      phase, mode, pageNo: snapshot?.pageNo ?? null, totalSkuCount: snapshot?.totalSkuCount ?? null, rowCount: snapshot?.rowCount ?? 0,
      endReason: browserError ? "browser_error" : snapshot?.state ?? "not_ready",
      elapsedMs: Date.now() - startedAt, attempts,
    });
    for (const target of targets) {
      const quantity = quantities?.[target.cartKey] ?? null;
      this.recordDiagnostic(batchId, { phase: "cart_quantity", readPhase: phase, mode, skuId: target.sku_id, productId: target.productId, quantity });
    }
    return quantities;
  }

  private finishBatchItem(batchId: string, storeId: string, item: StockPrepBatchItemRow, status: "added" | "failed" | "uncertain", error: string | null, cartBefore: number | null = null, cartAfter: number | null = null): void {
    const updated = this.database.prepare("UPDATE stock_prep_batch_items SET status=?,cart_before=?,cart_after=?,error=?,updated_at_ms=? WHERE id=? AND status IN ('queued','running')")
      .run(status, cartBefore, cartAfter, error, Date.now(), item.id);
    if (!updated.changes) return;
    const updateOrder = this.database.prepare(`UPDATE stock_prep_order_states SET state=?,error=?,
      completion_method=CASE WHEN ?='added' THEN 'automatic' ELSE NULL END,completion_note=NULL,updated_at_ms=?
      WHERE store_id=? AND posting_number=? AND offer_id=? AND batch_id=?`);
    for (const key of JSON.parse(item.order_keys_json) as string[]) {
      const [postingNumber, offerId] = key.split("\u0000") as [string, string];
      updateOrder.run(status, error, status, Date.now(), storeId, postingNumber, offerId, batchId);
    }
    this.database.prepare("UPDATE stock_prep_batches SET completed_count=completed_count+1 WHERE id=?").run(batchId);
  }

}
