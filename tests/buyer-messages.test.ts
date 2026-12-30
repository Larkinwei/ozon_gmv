import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import ExcelJS from "exceljs";
import Fastify from "fastify";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StoresRepository } from "../src/server/db/stores-repository";
import { registerBuyerMessageRoutes } from "../src/server/routes/buyer-messages";
import { createSessionPayload } from "../src/server/security/session";
import { OpenCliMessageBrowser, type MessageBrowser } from "../src/server/services/buyer-message-browser";
import { BeforeClickError } from "../src/server/services/buyer-message-errors";
import { readRecipients } from "../src/server/services/buyer-message-import";
import { BuyerMessageService } from "../src/server/services/buyer-message-service";
import { createTestDatabase, type TestDatabaseContext } from "./test-context";

const sdk = vi.hoisted(() => ({
  connect: vi.fn(),
  goto: vi.fn<(url: string, options: { waitUntil: string }) => Promise<void>>(),
  selectTab: vi.fn(),
  evaluate: vi.fn<(script: string) => Promise<unknown>>(),
  evaluateOnce: vi.fn<(script: string) => Promise<unknown>>(),
  closeTab: vi.fn(),
  closeWindow: vi.fn(),
}));

vi.mock("@jackwener/opencli/browser/page", () => ({
  Page: class {
    constructor(...args: unknown[]) {
      sdk.connect(...args);
      let active: string | undefined;
      return {
        ...sdk,
        async goto(url: string, options: { waitUntil: string }) {
          await sdk.goto(url, options);
          active = "test-tab";
        },
        getActivePage: () => active,
      };
    }
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  sdk.goto.mockResolvedValue(undefined);
  sdk.selectTab.mockResolvedValue(undefined);
  sdk.closeTab.mockResolvedValue(undefined);
  sdk.closeWindow.mockResolvedValue(undefined);
});

const input = {
  storeId: randomUUID(), storeName: "Test Store", name: "Demo", message: "Спасибо!\n\nТест ❤️", duplicates: 0,
  recipients: [{ row: 2, buyer: "123", posting: "0123-0001-1" }, { row: 3, buyer: "456", posting: "456-0002-1" }],
};

async function workbook() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("名单");
  sheet.addRows([["完整订单号（三段）", "买家 ID"], ["0123-0001-1", "0123"], ["456-0002-1", 456], ["123-0003-1", 123]]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

it("reads prefixed SpreadsheetML without losing zeroes and rejects conflicting identities", async () => {
  const zip = await JSZip.loadAsync(await workbook());
  const file = "xl/workbook.xml";
  const xml = await zip.file(file)!.async("string");
  zip.file(file, xml.replace(/<(\/?)(workbook|sheets?|bookViews|workbookView)\b/g, "<$1x:$2")
    .replace("<x:workbook ", '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '));
  await expect(readRecipients(await zip.generateAsync({ type: "nodebuffer" }))).resolves.toEqual({ recipients: input.recipients, duplicates: 1 });
  const book = new ExcelJS.Workbook();
  book.addWorksheet("名单").addRows([["订单号", "买家ID"], ["0123-0001-1", 789]]);
  await expect(readRecipients(Buffer.from(await book.xlsx.writeBuffer()))).rejects.toThrow("第 2 行");
});

describe("buyer message queue", () => {
  let context: TestDatabaseContext;
  let service: BuyerMessageService;
  let stores: StoresRepository;
  const inspect = vi.fn<MessageBrowser["inspect"]>();
  const send = vi.fn<MessageBrowser["send"]>();
  const verify = vi.fn<MessageBrowser["verify"]>();
  const verifyHistory = vi.fn<MessageBrowser["verifyHistory"]>();
  const browser = () => ({ inspect, send, verifyHistory, verify, close: async () => undefined });

  beforeEach(async () => {
    context = createTestDatabase();
    stores = new StoresRepository(context.database);
    await stores.create({ id: input.storeId, name: input.storeName, clientId: "1234", color: "#334455",
      fulfillmentModes: ["FBS"], apiKeyCiphertext: "test", apiKeyExpiresAt: null });
    inspect.mockReset().mockResolvedValue("ready");
    send.mockReset().mockImplementation(async target => ({ chat: "chat-" + target.row }));
    verifyHistory.mockReset().mockResolvedValue(false);
    verify.mockReset().mockImplementation(async batch => batch.slice(0, 3).map(({ row }) => ({ row, confirmed: true })));
    service = new BuyerMessageService(context.database, browser);
  });
  afterEach(() => context.cleanup());

  it("counts only active time across pause, resume and switching from check to send", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const { id } = service.create(input);
      inspect.mockImplementationOnce(async () => {
        clock.mockReturnValue(4000);
        service.control(id, "pause");
        return "ready";
      });
      service.control(id, "check");
      const active = service.list()[0];
      await service.idle();
      expect(active).toMatchObject({ startedAt: 1000, checkMs: 0, sendMs: 0 });
      expect(service.list()[0]).toMatchObject({ startedAt: null, checkMs: 3000 });
      clock.mockReturnValue(60000);
      service.control(id, "check");
      clock.mockReturnValue(66500);
      await service.idle();
      service.edit(id, "renamed", input.message);
      expect(service.list()[0]).toMatchObject({ checkMs: 9500, sendMs: 0 });
      clock.mockReturnValue(125000);
      service.control(id, "send");
      clock.mockReturnValue(139000);
      await service.idle();
      expect(service.list()[0]).toMatchObject({ startedAt: null, checkMs: 9500, sendMs: 14000, status: "completed" });
    } finally {
      clock.mockRestore();
    }
  });

  it("stops an interrupted timer at the last recorded progress and clears time on content changes", () => {
    const { id } = service.create(input);
    context.database.prepare("UPDATE buyer_message_tasks SET status='running',started_at=2000,check_ms=500").run();
    context.database.prepare("UPDATE buyer_message_items SET status='checked',updated_at=8000 WHERE row_no=2").run();
    service = new BuyerMessageService(context.database, browser);
    expect(service.list()[0]).toMatchObject({ status: "paused", startedAt: null, checkMs: 6500 });
    service.edit(id, "changed", "new message");
    expect(service.list()[0]).toMatchObject({ status: "draft", checkMs: 0, sendMs: 0 });
  });

  it("requires login, imports an actual multipart workbook and only creates a draft", async () => {
    const app = Fastify();
    await app.register(cookie, { secret: context.config.COOKIE_SECRET });
    await app.register(multipart);
    registerBuyerMessageRoutes(app, service, stores, context.config.APP_VERSION);
    const url = "/api/buyer-messages";
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    const form = new FormData();
    form.set("storeId", input.storeId);
    form.set("name", input.name);
    form.set("message", input.message);
    form.set("file", new Blob([new Uint8Array(await workbook())]), "test.xlsx");
    const req = new Request("http://localhost", { method: "POST", body: form });
    const cookies = { ozon_session: app.signCookie(createSessionPayload("test")) };
    const response = await app.inject({ method: "POST", url, cookies, headers: { "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()) });
    expect(response.statusCode, response.body).toBe(200);
    const detail = await app.inject({ method: "GET", url: url + "/" + response.json().id + "?page=1&filter=", cookies });
    expect(detail.json()).toMatchObject({ message: input.message, count: 2, items: input.recipients });
    expect(service.list()[0]).toMatchObject({ total: 2, pending: 2, duplicates: 1, status: "draft" });
    expect(inspect).not.toHaveBeenCalled();
    const path = url + "/" + response.json().id;
    const diagnostics = path + "/diagnostics";
    expect((await app.inject({ method: "GET", url: diagnostics })).statusCode).toBe(401);
    const log = await app.inject({ method: "GET", url: diagnostics, cookies });
    expect(log.headers["content-disposition"]).toContain("attachment");
    expect(log.json()).toMatchObject({ version: context.config.APP_VERSION, task: { total: 2 } });
    expect(log.body).not.toMatch(/Спасибо|0123-0001-1|Test Store/);
    const update = new FormData();
    update.set("name", "新名称");
    update.set("message", "新正文");
    const patch = new Request("http://localhost", { method: "PATCH", body: update });
    const edited = await app.inject({ method: "PATCH", url: path + "?revision=1", cookies,
      headers: { "content-type": patch.headers.get("content-type")! }, payload: Buffer.from(await patch.arrayBuffer()) });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(service.detail(response.json().id, 1, "")).toMatchObject({ message: "新正文", count: 2 });
    const stale = await app.inject({ method: "POST", url: path + "?revision=1", cookies, payload: { action: "send" } });
    expect(stale.statusCode).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect((await app.inject({ method: "DELETE", url: path + "?revision=2", cookies })).statusCode).toBe(204);
    expect(service.list()).toEqual([]);
    await app.close();
  });

  it.each(["check", "send"] as const)("skips missing and unmatched rows and finishes %s", async mode => {
    const { id } = service.create({ ...input, recipients: [...input.recipients, { row: 4, posting: "789-0001-1", buyer: "789" }] });
    inspect.mockResolvedValueOnce("missing").mockResolvedValueOnce("unmatched");
    service.control(id, mode);
    await service.idle();
    expect(service.list()[0]).toMatchObject({
      pending: 0, skipped: 2, unknown: 0, note: expect.stringContaining("2 笔订单未匹配"),
      status: mode === "check" ? "paused" : "completed",
    });
    expect(service.detail(id, 1, "unmatched")?.items.map(item => item.row)).toEqual([2, 3]);
    expect(send.mock.calls.map(([item]) => item.buyer)).toEqual(mode === "check" ? [] : ["789"]);
  });

  it("rechecks only timed-out lookups without touching duplicate, missing or excluded buyers", async () => {
    const { id } = service.create({ ...input, recipients: Array.from({ length: 6 }, (_, index) =>
      ({ row: index + 2, buyer: String(index + 10), posting: (index + 10) + "-0001-1" })) });
    service.skip(id, 7);
    inspect.mockResolvedValueOnce("unmatched").mockResolvedValueOnce("missing")
      .mockResolvedValueOnce("duplicate").mockResolvedValueOnce("unmatched");
    service.control(id, "check");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ checked: 1, skipped: 5, timedOut: 2 });
    inspect.mockClear().mockResolvedValueOnce("duplicate");
    service.control(id, "recheck");
    await service.idle();
    expect(inspect.mock.calls.map(([item]) => item.row)).toEqual([2, 5]);
    expect(service.list()[0]).toMatchObject({ checked: 2, skipped: 4, timedOut: 0, mode: "check" });
    expect(service.detail(id, 1, "unmatched")?.items.map(item => item.row)).toEqual([3]);
    expect(send).not.toHaveBeenCalled();
  });

  it("resumes the 321-buyer task including each timeout once and never replays an uncertain click", async () => {
    const { id } = service.create({ ...input, recipients: Array.from({ length: 321 }, (_, i) =>
      ({ row: i + 2, buyer: String(i + 10), posting: (i + 10) + "-0001-1" })) });
    inspect.mockImplementation(async ({ row }) => {
      if (row <= 43) return "unmatched";
      if (row <= 50) return "missing";
      return "ready";
    });
    send.mockImplementation(async ({ row }) => {
      if (row === 136) throw new Error("Browser Bridge extension not connected");
      return { chat: "chat-" + row };
    });
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "paused", pending: 186, sent: 85, skipped: 49, timedOut: 42, unknown: 1 });
    expect(service.detail(id, 1, "timedOut")?.count).toBe(42);
    inspect.mockClear().mockImplementation(async ({ row }) => row === 2 ? "unmatched" : "ready");
    send.mockClear();
    service.control(id, "send");
    await service.idle();
    expect(inspect).toHaveBeenCalledTimes(228);
    expect(send).toHaveBeenCalledTimes(227);
    expect(inspect.mock.calls.every(([item]) => item.row <= 43 || item.row > 136)).toBe(true);
    expect(service.list()[0]).toMatchObject({ status: "completed", timedOut: 1, sent: 312, skipped: 8, unknown: 1 });
    expect(service.detail(id, 1, "unknown")?.items[0]).toMatchObject({ row: 136, note: expect.stringContaining("无法确认是否已点击") });
    expect(service.detail(id, 1, "unmatched")?.count).toBe(8);
  });

  it.each(["recheck", "retrySend"] as const)("runs %s only on timed-out rows while pending buyers remain", async action => {
    const { id } = service.create(input);
    inspect.mockResolvedValueOnce("unmatched");
    service.control(id, "check");
    await service.idle();
    context.database.prepare("UPDATE buyer_message_items SET status='pending',note='' WHERE row_no=3").run();
    inspect.mockClear();
    service.control(id, action);
    await service.idle();
    expect(inspect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ row: 2 }));
    expect(send).toHaveBeenCalledTimes(action === "retrySend" ? 1 : 0);
    expect(service.list()[0]).toMatchObject({ status: "paused", pending: 1, timedOut: 0, sent: action === "retrySend" ? 1 : 0 });
    expect(service.detail(id, 1, "unmatched")?.count).toBe(0);
    expect(() => service.control(id, action)).toThrow();
  });

  it("retries a completed job once per request and keeps unprocessed timeouts after a pause", async () => {
    const { id } = service.create(input);
    inspect.mockResolvedValue("unmatched");
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", timedOut: 2 });
    service.control(id, "retrySend");
    service.control(id, "pause");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "paused", timedOut: 2, pending: 0 });
    inspect.mockResolvedValueOnce("duplicate");
    service.control(id, "retrySend");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", timedOut: 1 });
    expect(send).not.toHaveBeenCalled();
    inspect.mockResolvedValue("ready");
    service.control(id, "retrySend");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", timedOut: 0, sent: 1 });
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ row: 3 }));
  });

  it("keeps old timeouts retryable after restart but protects any click without a receipt", async () => {
    const { id } = service.create(input);
    context.database.prepare("UPDATE buyer_message_tasks SET status='running',mode='send',started_at=?").run(Date.now());
    context.database.prepare("UPDATE buyer_message_items SET unmatched=1,note='超时未匹配订单与买家会话'").run();
    service = new BuyerMessageService(context.database, browser);
    expect(service.list()[0]).toMatchObject({ status: "paused", timedOut: 2, pending: 0 });
    send.mockImplementationOnce(async () => {
      service.control(id, "pause");
      return { chat: randomUUID() };
    });
    verify.mockRejectedValueOnce(new Error("receipt lost"));
    service.control(id, "retrySend");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "paused", unknown: 1, timedOut: 1 });
    expect(service.detail(id, 1, "unknown")?.items[0]?.note).toContain("回执未确认");
    service.control(id, "retrySend");
    await service.idle();
    expect(send.mock.calls.map(([item]) => item.row)).toEqual([2, 3]);
    expect(service.list()[0]).toMatchObject({ status: "completed", unknown: 1, sent: 1, timedOut: 0 });
  });

  it("preserves manual exclusions on edit and resets only content-dependent results", async () => {
    const { id } = service.create(input);
    service.skip(id, 2);
    service.control(id, "check");
    expect(() => service.edit(id, "rename", input.message)).toThrow();
    expect(() => service.remove(id)).toThrow();
    await service.idle();
    service.edit(id, "rename", input.message);
    expect(service.list()[0]).toMatchObject({ checked: 1, skipped: 1, name: "rename" });
    service.edit(id, "change", "another");
    expect(service.list()[0]).toMatchObject({ pending: 1, checked: 0, skipped: 1, status: "draft" });
    service.edit(id, "new list", "another", { recipients: [
      { buyer: "123", posting: "0123-0002-1", row: 5 }, { buyer: "789", posting: "789-0001-1", row: 7 },
    ], duplicates: 3 });
    expect(service.list()[0]).toMatchObject({ duplicates: 3, total: 2 });
    expect(service.detail(id, 1, "skipped")?.items[0]).toMatchObject({ row: 5, buyer: "123", note: "手动排除" });
  });

  it("retains deduplication after deleting a job with sent and uncertain rows", async () => {
    const { id } = service.create(input);
    verify.mockResolvedValueOnce([{ row: 2, confirmed: true }]).mockRejectedValueOnce(new Error("lost receipt"));
    service.control(id, "send");
    await service.idle();
    expect(() => service.edit(id, "changed", "different")).toThrow();
    service.edit(id, "renamed", input.message);
    service.remove(id);
    expect(service.detail(id, 1, "")).toBeNull();
    expect(context.database.prepare("SELECT * FROM buyer_message_items").all()).toEqual([]);
    service.control(service.create(input).id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ skipped: 2, sent: 0 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("checks without sending, skips existing history and deduplicates across jobs", async () => {
    const { id } = service.create(input);
    inspect.mockResolvedValueOnce("duplicate");
    service.control(id, "check");
    await service.idle();
    expect(send).not.toHaveBeenCalled();
    expect(service.list()[0]).toMatchObject({ checked: 1, skipped: 1 });
    service.control(id, "send");
    await service.idle();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ buyer: "456" }));
    const next = service.create({ ...input, message: input.message.replace("\n\n", " ") });
    inspect.mockResolvedValueOnce("blocked");
    service.control(next.id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ skipped: 2, status: "completed" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("serializes jobs, honors pause before click, and resumes without resending", async () => {
    const { id } = service.create(input);
    send.mockImplementationOnce(async () => {
      service.control(id, "pause");
      return { chat: randomUUID() };
    });
    service.control(id, "send");
    expect(() => service.control(id, "send")).toThrow();
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "paused", sent: 1, pending: 1 });
    service = new BuyerMessageService(context.database, browser);
    service.control(id, "send");
    await service.idle();
    expect(send.mock.calls.map(([target]) => target.buyer)).toEqual(["123", "456"]);
  });

  it.each(["check", "send"] as const)("keeps the third tab processing in %s when the other two stall", async mode => {
    const recipients = Array.from({ length: 26 }, (_, index) =>
      ({ row: index + 2, buyer: String(index + 10), posting: (index + 10) + "-0001-1" }));
    const { id } = service.create({ ...input, recipients });
    let release!: () => void;
    const stalled = new Promise<"unmatched">(resolve => { release = () => resolve("unmatched"); });
    inspect.mockReturnValueOnce(stalled).mockReturnValueOnce(stalled);
    service.control(id, mode);
    const initial = inspect.mock.calls.length;
    await new Promise(resolve => setImmediate(resolve));
    const progress = service.list()[0];
    release();
    await service.idle();
    expect(initial).toBe(3);
    const counts = mode === "check" ? { checked: 24, sent: 0 } : { checked: 0, sent: 24 };
    expect(progress).toMatchObject({ ...counts, pending: 2 });
    expect(service.list()[0]).toMatchObject({ ...counts, pending: 0, timedOut: 2 });
    expect(inspect).toHaveBeenCalledTimes(26);
    expect(send.mock.calls.map(([target]) => target.row)).toEqual(mode === "check" ? [] : recipients.slice(2).map(r => r.row));
  });

  it.each(["confirmed", "lost", "pause"] as const)("limits outstanding receipts to ten and drains on %s", async outcome => {
    const recipients = Array.from({ length: 12 }, (_, index) =>
      ({ row: index + 2, buyer: String(index + 10), posting: (index + 10) + "-0001-1" }));
    const { id } = service.create({ ...input, recipients });
    let release!: () => void;
    verify.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve([{ row: 2, confirmed: outcome !== "lost" }]);
    }));
    service.control(id, "send");
    await new Promise(resolve => setImmediate(resolve));
    const before = send.mock.calls.length;
    const active = service.list()[0];
    if (outcome === "pause") service.control(id, "pause");
    release();
    await service.idle();
    expect(before).toBe(10);
    expect(active).toMatchObject({ sending: 10, pending: 2, sent: 0 });
    expect(verify.mock.calls[1]![0].length).toBeGreaterThanOrEqual(9);
    if (outcome === "confirmed") {
      expect(service.list()[0]).toMatchObject({ status: "completed", sent: 12, sending: 0 });
      return;
    }
    if (outcome === "lost") {
      expect(service.list()[0]).toMatchObject({ status: "completed", pending: 0, sent: 11, unknown: 1 });
      expect(service.detail(id, 1, "unknown")?.items.map(item => item.row)).toEqual([2]);
      return;
    }
    expect(service.list()[0]).toMatchObject({ status: "paused", pending: 2, sent: 10 });
    expect(service.detail(id, 1, "unknown")?.items.map(item => item.row)).toEqual([]);
    service.control(id, "send");
    await service.idle();
    expect(send.mock.calls.map(([target]) => target.row)).toEqual(recipients.map(t => t.row));
  });

  it("reuses three sending tabs and a single separate verifier, even with out-of-order receipts", async () => {
    let tabs = 0;
    const recipients = Array.from({ length: 6 }, (_, i) => ({ row: i + 2, buyer: String(i + 10), posting: (i + 10) + "-0001-1" }));
    const events: string[] = [];
    let clicking = false;
    let verifying = false;
    service = new BuyerMessageService(context.database, () => {
      const tab = ++tabs;
      let current = 0;
      return {
        async inspect(target) {
          expect(tab).toBeLessThan(4);
          current = target.row;
          return "ready";
        },
        async send(target) {
          expect(clicking).toBe(false);
          expect(current).toBe(target.row);
          clicking = true;
          await new Promise(resolve => setImmediate(resolve));
          clicking = false;
          events.push("clicked " + target.row);
          return { chat: "chat-" + current };
        },
        verifyHistory,
        async verify(batch) {
          expect(tab).toBe(4);
          expect(verifying).toBe(false);
          verifying = true;
          await new Promise(resolve => setTimeout(resolve, 15));
          verifying = false;
          const last = batch.at(-1)!;
          expect(last.chat).toBe("chat-" + last.row);
          events.push("verified " + last.row);
          return [{ row: last.row, confirmed: true }];
        },
        async close() { events.push("close"); },
      };
    });
    const { id } = service.create({ ...input, recipients });
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", sent: 6 });
    expect(events.slice(0, 6)).toEqual(recipients.map(t => "clicked " + t.row));
    expect(events.slice(-4)).toEqual(["close", "close", "close", "close"]);
    expect(tabs).toBe(4);
  });

  it("drains a pending receipt when the next click fails", async () => {
    const { id } = service.create({ ...input, recipients: [...input.recipients, { row: 4, buyer: "789", posting: "789-0001-1" }] });
    verify.mockImplementationOnce(() => new Promise(resolve => setImmediate(() => resolve([{ row: 2, confirmed: true }]))));
    send.mockResolvedValueOnce({ chat: randomUUID() }).mockRejectedValueOnce(new Error("click timeout"));
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", pending: 0, sent: 2, unknown: 1 });
    expect(service.detail(id, 1, "unknown")?.items.map(item => item.row)).toEqual([3]);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it("discards prefetched results on pause before the first click", async () => {
    const { id } = service.create(input);
    service.control(id, "send");
    service.control(id, "pause");
    await service.idle();
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
    expect(service.list()[0]).toMatchObject({ status: "paused", pending: 2 });
  });

  it("stops before the next click when another tab reports a platform restriction", async () => {
    const { id } = service.create(input);
    inspect.mockResolvedValueOnce("ready").mockRejectedValueOnce(new Error("平台限制发送"));
    service.control(id, "send");
    await service.idle();
    expect(send).not.toHaveBeenCalled();
    expect(service.list()[0]).toMatchObject({ status: "paused", pending: 2, note: expect.stringContaining("第 3 行") });
  });

  it("lets an operator exclude a failed order and continue from the next buyer", async () => {
    const { id } = service.create(input);
    inspect.mockRejectedValueOnce(new Error("wrong store"));
    service.control(id, "send");
    expect(() => service.skip(id, 2)).toThrow();
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "paused", pending: 2 });
    service.skip(id, 2);
    service.control(id, "send");
    await service.idle();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ buyer: "456" }));
    expect(service.detail(id, 1, "skipped")?.items[0]?.note).toBe("手动排除");
  });

  it("isolates consecutive pre-click errors, exports safe diagnostics and retries only these rows", async () => {
    const recipients = Array.from({ length: 9 }, (_, i) => ({ row: i + 2, buyer: String(i + 10), posting: (i + 10) + "-0001-1" }));
    const { id } = service.create({ ...input, recipients });
    inspect.mockRejectedValueOnce(new Error("target closed")).mockRejectedValueOnce(new Error("secret@example.com"))
      .mockRejectedValueOnce(new Error("草稿")).mockRejectedValueOnce(new Error("target_navigated"))
      .mockResolvedValueOnce("missing").mockResolvedValueOnce("duplicate").mockResolvedValueOnce("unmatched");
    send.mockRejectedValueOnce(new BeforeClickError("发送操作已过期"));
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", sent: 1, timedOut: 1, retryable: 5, unknown: 0 });
    expect(service.detail(id, 1, "retryable")?.items.map(item => item.row)).toEqual([2, 3, 4, 5, 9]);
    const report = service.diagnostics(id);
    expect(report?.events).toContainEqual(expect.objectContaining({ row: 2, stage: "检查会话", reason: "工作标签页丢失" }));
    expect(JSON.stringify(report)).not.toMatch(/secret|example.com|0001-1|Спасибо|Test Store|buyer"|posting"/);
    inspect.mockClear().mockResolvedValueOnce("duplicate");
    send.mockClear();
    service.control(id, "retryErrors");
    await service.idle();
    expect(inspect.mock.calls.map(([item]) => item.row)).toEqual([2, 3, 4, 5, 9]);
    expect(send.mock.calls.map(([item]) => item.row)).toEqual([3, 4, 5, 9]);
    expect(service.list()[0]).toMatchObject({ status: "completed", sent: 5, timedOut: 1, retryable: 0 });
    expect(() => service.control(id, "retryErrors")).toThrow();
    service.remove(id);
    expect(context.database.prepare("SELECT * FROM buyer_message_events").all()).toEqual([]);
  });

  it("continues after an uncertain click and a broken verifier, then checks history without resending", async () => {
    const recipients = Array.from({ length: 8 }, (_, i) => ({ row: i + 2, buyer: String(i + 10), posting: (i + 10) + "-0001-1" }));
    const { id } = service.create({ ...input, recipients });
    send.mockRejectedValueOnce(new Error("click timeout"));
    verify.mockRejectedValueOnce(new Error("target closed"));
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", sent: 6, unknown: 2, retryable: 0 });
    expect(() => service.control(id, "retryErrors")).toThrow();
    verifyHistory.mockResolvedValueOnce(true);
    service.control(id, "verifyUnknown");
    await service.idle();
    expect(verifyHistory.mock.calls.map(([item]) => item.row)).toEqual([2, 3]);
    expect(service.list()[0]).toMatchObject({ status: "completed", sent: 7, unknown: 1 });
    expect(inspect).toHaveBeenCalledTimes(8);
    expect(send).toHaveBeenCalledTimes(8);
  });

  it.each(["登录失效", "extension_not_connected", "无法打开浏览器", "平台限制发送"])("pauses on %s", async error => {
    const { id } = service.create(input);
    inspect.mockRejectedValueOnce(new Error(error));
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "paused", pending: 2, note: expect.stringContaining("检查会话时暂停") });
    expect(send).not.toHaveBeenCalled();
  });

  it("batches fast receipts and flushes the tail without waiting for more clicks", async () => {
    const recipients = Array.from({ length: 26 }, (_, i) => ({ row: i + 2, buyer: String(i + 10), posting: (i + 10) + "-0001-1" }));
    const { id } = service.create({ ...input, recipients });
    service.control(id, "send");
    await service.idle();
    expect(verify.mock.calls.map(([batch]) => batch.length)).toEqual([3, 3, 3, 3, 3, 3, 3, 3, 2]);
    expect(service.list()[0]).toMatchObject({ sent: 26, unknown: 0 });
  });

  it("checks a single receipt after six seconds when another order stalls", async () => {
    vi.useFakeTimers();
    try {
      const { id } = service.create(input);
      inspect.mockResolvedValueOnce("ready").mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve("missing"), 9000)));
      service.control(id, "send");
      await vi.advanceTimersByTimeAsync(5999);
      expect(verify).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(verify).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3000);
      await service.idle();
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds uncertain clicks across restart, resume and reimport", async () => {
    const { id } = service.create(input);
    context.database.prepare("UPDATE buyer_message_tasks SET status='running',mode='send'").run();
    context.database.prepare("UPDATE buyer_message_items SET status='sending' WHERE row_no=2").run();
    service = new BuyerMessageService(context.database, browser);
    expect(service.list()[0]).toMatchObject({ status: "paused", unknown: 1, pending: 1 });
    send.mockRejectedValueOnce(new Error("timeout"));
    service.control(id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", unknown: 2 });
    service.control(service.create(input).id, "send");
    await service.idle();
    expect(service.list()[0]).toMatchObject({ status: "completed", skipped: 2 });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

it("executes actual OpenCLI page scripts against a local chat fixture, rechecks the buyer and verifies after reload", async () => {
  const { JSDOM } = createRequire(import.meta.url)("jsdom");
  const chat = randomUUID();
  const url = "https://seller.lotmi-market.com/app/messenger?id=" + chat + "&group=customers_v2";
  const dom = new JSDOM('<button id="store"></button><section><textarea></textarea><button class="sxMessenger_w3"></button></section>',
    { url, runScripts: "outside-only" });
  const doc = dom.window.document as Document;
  doc.body.innerText = input.storeName + "\nCH\n帮助中心";
  const area = doc.querySelector("textarea")!;
  const panel = doc.querySelector("section")!;
  const button = doc.querySelector("section button") as HTMLButtonElement;
  doc.querySelector("button")!.innerText = input.storeName;
  panel.innerText = "ID 123\n买家\n您暂时没有任何消息\n货件 №0123‑0001‑1\n快捷回复";
  for (const node of doc.querySelectorAll("textarea, button")) {
    Object.defineProperty(node, "getBoundingClientRect", { value: () => ({ width: 100 }) });
  }
  const clicked = vi.fn(() => {
    expect(area.value).toBe(input.message);
    panel.innerText += "\n" + area.value;
    area.value = "";
  });
  button.onclick = clicked;
  sdk.evaluate.mockImplementation(async script => dom.window.eval(script));
  sdk.evaluateOnce.mockImplementation(async script => dom.window.eval(script));
  sdk.goto.mockImplementation(async destination => {
    if (destination === url) {
      expect(area.value).toBe("");
      panel.innerText = "ID 123\n买家\n货件\n№0123-0001-1\n" + input.message + "\n快捷回复";
      const bubble = doc.createElement("div");
      bubble.setAttribute("data-message-item", "");
      bubble.setAttribute("is-mine", "mine");
      bubble.innerText = "货件\n№0123-0001-1\n" + input.message + "\n11:22";
      panel.append(bubble);
    }
  });
  const browser = new OpenCliMessageBrowser();
  const target = { ...input.recipients[0]!, storeName: input.storeName, message: input.message };
  expect(await browser.inspect(target)).toBe("ready");
  await expect(browser.send({ ...target, buyer: "456" })).rejects.toThrow();
  expect(clicked).not.toHaveBeenCalled();
  sdk.evaluateOnce.mockImplementationOnce(async script => {
    dom.window.Date.now = () => Date.now() + 36000;
    try {
      return await dom.window.eval(script);
    } finally {
      dom.window.Date.now = Date.now;
    }
  });
  await expect(browser.send(target)).rejects.toThrow("操作已过期");
  expect(area.value).toBe("");
  expect(clicked).not.toHaveBeenCalled();
  expect(await browser.send(target)).toEqual({ chat });
  const verifier = new OpenCliMessageBrowser();
  expect(await verifier.verify([{ ...target, chat, clickedAt: Date.now() - 15000 }])).toEqual([{ row: 2, confirmed: true }]);
  await verifier.close();
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(await browser.inspect(target)).toBe("duplicate");
  expect(await browser.verifyHistory(target)).toBe(true);
  expect(clicked).toHaveBeenCalledTimes(1);
  await browser.close();
  dom.window.close();
});

it("reloads a stalled order and uses the exact chat for an overdue receipt without resending", async () => {
  vi.useFakeTimers();
  try {
    const chat = randomUUID();
    const opens: string[] = [];
    const states = ["redirecting", "ready", "clicked"];
    sdk.goto.mockImplementation(async url => { opens.push(url); });
    sdk.evaluate.mockImplementation(async () => {
      if (!states.length) return [{ row: 2, confirmed: true }];
      const state = states.shift();
      if (state === "redirecting") vi.setSystemTime(Date.now() + 13000);
      return { state, chat: state === "redirecting" ? "" : chat };
    });
    sdk.evaluateOnce.mockImplementation(async () => ({ state: states.shift(), chat }));
    const browser = new OpenCliMessageBrowser();
    const target = { ...input.recipients[0]!, storeName: input.storeName, message: input.message };
    const job = browser.inspect(target).then(() => browser.send(target));
    await vi.runAllTimersAsync();
    expect(await job).toEqual({ chat });
    const verifier = new OpenCliMessageBrowser();
    expect(await verifier.verify([{ ...target, chat, clickedAt: Date.now() - 15000 }])).toEqual([{ row: 2, confirmed: true }]);
    expect(states).toEqual([]);
    expect(opens).toHaveLength(3);
    expect(opens[0]).toContain(target.posting);
    expect(opens[2]).toContain("/app/messenger?id=" + chat);
    expect(opens[1]).toBe(opens[0]);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the loaded chat when its editor appears after a slow redirect", async () => {
  vi.useFakeTimers();
  try {
    const chat = randomUUID();
    sdk.evaluate.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 9000);
      return { state: "loading", chat: "" };
    }).mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 5000);
      return { state: "loading", chat, hidden: true };
    }).mockResolvedValue({ state: "ready", chat });
    const browser = new OpenCliMessageBrowser();
    const pending = browser.inspect({ ...input.recipients[0]!, storeName: input.storeName, message: input.message });
    await vi.advanceTimersByTimeAsync(2500);
    expect(await pending).toBe("ready");
    expect(sdk.goto).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("does not retry or refresh a send when the page stalls during the click phase", async () => {
  const chat = randomUUID();
  sdk.evaluate.mockResolvedValue({ state: "ready", chat });
  sdk.evaluateOnce.mockResolvedValue({ state: "loading", chat });
  const browser = new OpenCliMessageBrowser();
  const target = { ...input.recipients[0]!, storeName: input.storeName, message: input.message };
  expect(await browser.inspect(target)).toBe("ready");
  await expect(browser.send(target)).rejects.toThrow("无法核对当前会话");
  expect(sdk.goto).toHaveBeenCalledTimes(1);
  expect(sdk.evaluate).toHaveBeenCalledTimes(1);
  expect(sdk.evaluateOnce).toHaveBeenCalledTimes(1);
});

it("recognizes explicit missing-order notices only in the expected shop", async () => {
  const { JSDOM } = createRequire(import.meta.url)("jsdom");
  const target = { ...input.recipients[0]!, storeName: input.storeName, message: input.message };
  const url = "https://seller.lotmi-market.com/app/postings/crossborder/redirect?to=customer-chat&postingNumber=" + target.posting;
  const dom = new JSDOM("<main></main>", { url, runScripts: "outside-only" });
  dom.window.document.body.innerText = "Test Store\nCH\n帮助中心\n未找到该订单";
  sdk.evaluate.mockImplementation(async script => dom.window.eval(script));
  const browser = new OpenCliMessageBrowser();
  expect(await browser.inspect(target)).toBe("missing");
  await expect(browser.inspect({ ...target, storeName: "Other" })).rejects.toThrow("店铺");
  dom.window.close();
});

it("bounds stalled lookups, reloads once and returns an unmatched result", async () => {
  vi.useFakeTimers();
  try {
    sdk.evaluate.mockResolvedValue({ state: "loading", chat: "" });
    const browser = new OpenCliMessageBrowser();
    const pending = browser.inspect({ ...input.recipients[0]!, storeName: input.storeName, message: input.message });
    await vi.advanceTimersByTimeAsync(36000);
    expect(await pending).toBe("unmatched");
    expect(sdk.goto).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("reactivates a hidden redirect promptly without reloading it", async () => {
  vi.useFakeTimers();
  try {
    sdk.evaluate.mockImplementation(async () => sdk.selectTab.mock.calls.length === 1
      ? { state: "loading", chat: "", hidden: true }
      : { state: "ready", chat: randomUUID() });
    const browser = new OpenCliMessageBrowser();
    const pending = browser.inspect({ ...input.recipients[0]!, storeName: input.storeName, message: input.message });
    await vi.advanceTimersByTimeAsync(2500);
    expect(sdk.selectTab).toHaveBeenCalledTimes(2);
    expect(await pending).toBe("ready");
    expect(sdk.goto).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("reuses the same foreground page for successive buyers and releases it on close", async () => {
  sdk.evaluate.mockResolvedValue({ state: "ready", chat: randomUUID() });
  const browser = new OpenCliMessageBrowser();
  for (const item of input.recipients) {
    expect(await browser.inspect({ ...item, storeName: input.storeName, message: input.message })).toBe("ready");
  }
  expect(sdk.connect).toHaveBeenCalledTimes(1);
  expect(sdk.connect.mock.calls[0]![3]).toBe("foreground");
  expect(sdk.goto).toHaveBeenCalledTimes(2);
  expect(sdk.selectTab).toHaveBeenCalledWith("test-tab");
  await browser.close();
  expect(sdk.closeTab).toHaveBeenCalledWith("test-tab");
  expect(sdk.closeWindow).toHaveBeenCalledTimes(1);
});

it("isolates a timed-out navigation from the following buyer", async () => {
  vi.useFakeTimers();
  try {
    sdk.goto.mockImplementationOnce(() => new Promise(() => {}));
    sdk.evaluate.mockResolvedValue({ state: "ready", chat: randomUUID() });
    const browser = new OpenCliMessageBrowser();
    const pending = browser.inspect({ ...input.recipients[0]!, storeName: input.storeName, message: input.message });
    await vi.advanceTimersByTimeAsync(36000);
    expect(await pending).toBe("unmatched");
    expect(await browser.inspect({ ...input.recipients[1]!, storeName: input.storeName, message: input.message })).toBe("ready");
    expect(sdk.connect).toHaveBeenCalledTimes(2);
    expect(sdk.connect.mock.calls[0]![0]).not.toBe(sdk.connect.mock.calls[1]![0]);
    expect(sdk.evaluateOnce).not.toHaveBeenCalled();
    await browser.close();
  } finally {
    vi.useRealTimers();
  }
});

it("uses one receipt page, watches the list and confirms only an exact seller bubble in the matching chat", async () => {
  const { JSDOM } = createRequire(import.meta.url)("jsdom");
  const url = "https://seller.lotmi-market.com/app/messenger?group=customers_v2";
  const dom = new JSDOM('<button></button><main></main><section><textarea></textarea></section>',
    { url, runScripts: "outside-only" });
  const doc = dom.window.document as Document;
  const store = doc.querySelector("button")!;
  store.innerText = input.storeName;
  Object.defineProperty(store, "getBoundingClientRect", { value: () => ({ width: 100 }) });
  const panel = doc.querySelector("section")!;
  const list = doc.querySelector("main")!;
  doc.body.innerText = input.storeName + "\nCH\n帮助中心";
  const batch = input.recipients.map(item => ({
    ...item, chat: randomUUID(), message: input.message, storeName: input.storeName, clickedAt: Date.now(),
  }));
  const item = batch[1]!;
  const row = doc.createElement("div");
  row.setAttribute("preview", "");
  row.setAttribute("deeplink", "/communications/chats/chat?id=" + item.chat);
  row.innerText = item.message;
  for (const text of ["ID " + item.buyer, item.message]) {
    const span = doc.createElement("span");
    span.innerText = text;
    row.append(span);
  }
  const bubble = doc.createElement("div");
  bubble.setAttribute("data-message-item", "");
  panel.append(bubble);
  let rendered = false;
  const expected = "货件\n№" + item.posting + "\n" + item.message + "\n11:24";
  row.onclick = () => {
    dom.window.history.replaceState({}, "", url + "&id=" + item.chat);
    panel.innerText = "ID " + item.buyer + "\n买家\n" + expected;
    bubble.innerText = expected;
    // 同文的买家回复、其他货件和仅包含目标正文的长消息都不能通过。
    setTimeout(() => {
      bubble.setAttribute("is-mine", "mine");
      bubble.innerText = expected.replace(item.posting, batch[0]!.posting);
      panel.append(doc.createElement("br"));
    }, 20);
    setTimeout(() => {
      bubble.innerText = expected.replace(item.message, item.message + " extra");
      panel.append(doc.createElement("br"));
    }, 40);
    setTimeout(() => {
      rendered = true;
      bubble.innerText = expected;
      panel.append(doc.createElement("br"));
    }, 60);
  };
  sdk.evaluate.mockImplementation(async script => dom.window.eval(script));
  const page = new OpenCliMessageBrowser();
  try {
    setTimeout(() => list.append(row), 15);
    expect(await page.verify(batch)).toEqual([{ row: item.row, confirmed: true }]);
    expect(rendered).toBe(true);
    bubble.innerText += "\n发送失败";
    expect(await page.verify(batch)).toEqual([{ row: item.row, confirmed: false }]);
    const other = batch[0]!;
    const second = doc.createElement("div");
    second.setAttribute("preview", "");
    second.setAttribute("deeplink", "?id=" + other.chat);
    second.innerText = other.message;
    for (const text of ["ID " + other.buyer, other.message]) {
      const span = doc.createElement("span");
      span.innerText = text;
      second.append(span);
    }
    second.onclick = () => {
      dom.window.history.replaceState({}, "", url + "&id=" + other.chat);
      bubble.innerText = expected.replace(item.posting, other.posting);
      panel.innerText = "ID " + other.buyer + "\n买家\n" + bubble.innerText;
    };
    list.append(second);
    sdk.evaluate.mockClear();
    expect(await page.verify(batch)).toEqual([{ row: other.row, confirmed: true }, { row: item.row, confirmed: true }]);
    expect(sdk.evaluate).toHaveBeenCalledTimes(1);
    doc.body.innerText = "Other\nCH\n帮助中心";
    await expect(page.verify(batch)).rejects.toThrow("店铺");
    expect(sdk.goto).toHaveBeenCalledTimes(1);
    expect(sdk.goto).toHaveBeenCalledWith(url, { waitUntil: "none" });
  } finally {
    await page.close();
    dom.window.close();
  }
});
