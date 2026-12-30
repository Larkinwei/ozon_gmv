import { randomUUID } from "node:crypto";
import { Page } from "@jackwener/opencli/browser/page";
import { z } from "zod";

import { BeforeClickError, buyerMessageIssue } from "./buyer-message-errors";
import type { Recipient } from "./buyer-message-import";

const origin = "https://seller.lotmi-market.com";
const result = z.object({
  state: z.enum(["ready", "missing", "unmatched", "duplicate", "blocked", "clicked", "redirecting", "loading", "wait", "invalid"]),
  chat: z.string(),
  hidden: z.boolean().optional(),
  reason: z.string().optional(),
});

export interface MessageTarget extends Recipient {
  storeName: string;
  message: string;
}

export interface PendingReceipt extends MessageTarget {
  chat: string;
  clickedAt: number;
}

export const receiptBatchSize = 3;
const receiptResult = z.object({ row: z.number().int(), confirmed: z.boolean() }).array().max(receiptBatchSize);

type Inspection = "ready" | "duplicate" | "blocked" | "missing" | "unmatched";

export interface MessageBrowser {
  inspect(target: MessageTarget): Promise<Inspection>;
  send(target: MessageTarget): Promise<{ chat: string } | "duplicate" | "blocked">;
  verifyHistory(target: MessageTarget): Promise<boolean>;
  verify(batch: PendingReceipt[]): Promise<z.infer<typeof receiptResult>>;
  close(): Promise<unknown>;
}

// 此函数在 OpenCLI 的页面上下文中执行，不能引用外部变量。
async function chatPage(target: MessageTarget, phase: "inspect" | "send", expectedChat: string, expiresAt: number) {
  const url = new URL(location.href);
  const chat = url.searchParams.get("id") ?? "";
  const lines = document.body?.innerText.split("\n").map(line => line.trim()) ?? [];
  const headerEnd = lines.indexOf("帮助中心");
  if (/\/(signin|login|auth)(\/|$)/i.test(url.pathname)) return { state: "invalid", chat, reason: "登录失效" };
  if (url.origin !== "https://seller.lotmi-market.com") throw new Error("页面尚未就绪");
  if (headerEnd > 0 && !lines.slice(0, headerEnd).includes(target.storeName)) return { state: "invalid", chat, reason: "店铺不匹配" };
  if (lines.some(line => /^(?:发送过于频繁|操作过于频繁|消息发送受限|已达到发送上限)/u.test(line))) {
    return { state: "invalid", chat, reason: "平台限制发送" };
  }
  // 只检查非聊天页的独立提示，避免将买家发来的文字识别为缺单。
  if (phase === "inspect" && !document.querySelector("textarea") && !chat && lines.includes(target.storeName) &&
      lines.some(line => /^(?:(?:未找到|找不到)(?:该|此)?(?:订单|货件)|(?:订单|货件)(?:不存在|未找到)|(?:Заказ|Отправление) не найдено?)[。.!！]?$/iu.test(line))) {
    return { state: "missing", chat };
  }
  if (url.pathname === "/app/postings/crossborder/redirect" && url.searchParams.get("postingNumber") === target.posting) {
    return { state: "redirecting", chat, hidden: document.hidden };
  }
  if (url.pathname === "/app/messenger" && url.searchParams.get("posting") === target.posting && !chat) {
    return { state: "loading", chat, hidden: document.hidden };
  }
  if (url.pathname !== "/app/messenger" ||
      url.searchParams.get("group") !== "customers_v2" || !/^[\da-f-]{36}$/i.test(chat)) {
    return { state: "wait", chat };
  }
  if (expectedChat && expectedChat !== chat) return { state: "invalid", chat, reason: "聊天会话已变化" };
  // 切换聊天时等待编辑器渲染，避免页面未就绪时误判。
  const deadline = Date.now() + 6000;
  while (phase !== "send" && !document.hidden && !document.querySelector("textarea") && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const area = document.querySelector("textarea");
  if (!area) return { state: "loading", chat, hidden: document.hidden };
  if (document.querySelectorAll("textarea").length !== 1) return { state: "wait", chat };

  // 只读取包含编辑器与买家标题的最小会话区域，排除左侧其他买家的消息预览。
  const heading = "ID " + target.buyer + "\n买家\n";
  let panel = area.parentElement;
  while (panel && !panel.innerText.includes(heading)) panel = panel.parentElement;
  if (!panel || panel === document.body || panel.querySelector('input[placeholder="按消息搜索"]')) {
    return { state: "wait", chat };
  }
  for (let pass = 0; pass < (phase === "send" ? 2 : 1); pass++) {
    const store = Array.from(document.querySelectorAll("button")).find(b => b.innerText.trim() === target.storeName);
    const header = document.body.innerText.split("\n帮助中心")[0]?.split("\n");
    const parts = panel.innerText.split(heading);
    const history = parts[1] ?? "";
    if (!header?.includes(target.storeName) || !store || !store.getBoundingClientRect().width || !area.isConnected || parts.length !== 2 ||
        location.href !== url.href || !area.getBoundingClientRect().width) return { state: "wait", chat };
    const text = history.replace(/\s+/g, " ").trim();
    const matches = text.includes(target.message.replace(/\s+/g, " ").trim());
    const order = history.replace(/[‐‑–]/g, "-").split("\n").some(line => /^(货件\s*)?№/.test(line) &&
      line.replace(/^(货件\s*)?№\s*/, "").trim() === target.posting);
    if (!order) return { state: "wait", chat };
    if (matches) return { state: "duplicate", chat };
    if (!history.includes("您暂时没有任何消息") && !history.includes("快捷回复")) return { state: "wait", chat };
    if (area.disabled || area.readOnly || area.getAttribute("aria-disabled") === "true") return { state: "blocked", chat };
    const buttons = panel.querySelectorAll<HTMLButtonElement>("button.sxMessenger_w3");
    const button = buttons[0];
    if (!button || buttons.length !== 1 || !button.getBoundingClientRect().width) return { state: "wait", chat };
    if (!pass) {
      if (area.value) return { state: "invalid", chat, reason: "聊天中存在未发送草稿" };
      if (phase === "inspect") return { state: "ready", chat };
      if (Date.now() >= expiresAt) return { state: "invalid", chat, reason: "发送操作已过期" };
      area.value = target.message;
      area.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 160));
      continue;
    }
    if (area.value !== target.message || button.disabled || button.getAttribute("aria-disabled") === "true") {
      return { state: "invalid", chat, reason: "发送前正文或按钮状态异常" };
    }
    if (Date.now() >= expiresAt) return { state: "invalid", chat, reason: "发送操作已过期" };
    button.click();
    const sentBy = Date.now() + 8000;
    while (Date.now() < sentBy) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (!area.isConnected || location.href !== url.href) break;
      if (document.body.innerText.split("\n").some(line => /^(?:发送过于频繁|操作过于频繁|消息发送受限|已达到发送上限)/u.test(line.trim()))) {
        throw new Error("平台限制发送");
      }
      if (/发送失败|重新发送|无法发送/u.test(panel.innerText)) throw new Error("发送异常");
      if (!area.value && panel.innerText.replace(/\s+/g, " ").includes(target.message.replace(/\s+/g, " "))) {
        return { state: "clicked", chat };
      }
    }
    throw new Error("点击后未确认消息");
  }
  return { state: "wait", chat };
}

// 该函数整体传入核对页执行。列表只用于定位，确认必须来自右侧同一条卖家消息。
async function receiptPage(batch: (Recipient & { chat: string })[], storeName: string, text: string, direct: boolean) {
  const first = batch[0]!;
  const page = {
    normalize(text: string) {
      return text.replace(/\s+/gu, " ").trim();
    },
    checkStore() {
      const lines = document.body.innerText.split("\n");
      const end = lines.indexOf("帮助中心");
      if (/\/(signin|login|auth)(\/|$)/i.test(location.pathname)) throw new Error("登录失效");
      if (location.origin !== "https://seller.lotmi-market.com" || location.pathname !== "/app/messenger") {
        throw new Error("页面尚未就绪");
      }
      if (end > 0 && !lines.slice(0, end).includes(storeName)) throw new Error("店铺不匹配");
      if (lines.some(line => /^(?:发送过于频繁|操作过于频繁|消息发送受限|已达到发送上限)/u.test(line))) {
        throw new Error("平台限制发送");
      }
      return end > 0 && Array.from(document.querySelectorAll("button"))
        .some(button => button.innerText.trim() === storeName && button.getBoundingClientRect().width);
    },
    async changed(ms: number) {
      let observer: MutationObserver;
      let timer: number;
      await new Promise<void>(resolve => {
        observer = new MutationObserver(() => resolve());
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        timer = window.setTimeout(resolve, ms);
      });
      observer!.disconnect();
      window.clearTimeout(timer!);
    },
  };
  const message = page.normalize(text);
  const reader = {
    async confirm(target: typeof first) {
      const until = Date.now() + (direct ? 9000 : 2200);
      const heading = "ID " + target.buyer + "\n买家\n";
      do {
        const params = new URL(location.href).searchParams;
        if (page.checkStore() && params.get("id") === target.chat && params.get("group") === "customers_v2") {
          const areas = document.querySelectorAll("textarea");
          let panel = areas.length === 1 ? areas[0]!.parentElement : null;
          while (panel && !panel.innerText.includes(heading)) panel = panel.parentElement;
          if (panel && panel !== document.body && !panel.querySelector('input[placeholder="按消息搜索"]')) {
            const messages = panel.querySelectorAll<HTMLElement>('[data-message-item][is-mine="mine"]');
            for (const bubble of messages) {
              const lines = bubble.innerText.split("\n");
              const order = lines.findIndex(line => /^(货件\s*)?№/.test(line) &&
                line.replace(/^(货件\s*)?№\s*/, "").replace(/[‐‑–]/g, "-").trim() === target.posting);
              if (order < 0) continue;
              if (/发送失败|重新发送|无法发送/u.test(bubble.innerText)) return false;
              const body = lines.slice(order + 1).join("\n").replace(/\n\d{1,2}:\d{2}\s*$/, "");
              if (page.normalize(body) === message) return true;
            }
          }
        }
        await page.changed(Math.min(250, Math.max(1, until - Date.now())));
      } while (Date.now() < until);
      return direct ? false : null;
    },
  };
  if (direct) return [{ row: first.row, confirmed: await reader.confirm(first) }];
  // 同一条 OpenCLI 命令中逐个切换会话，每次重新查找列表节点，避免引用切换前的 DOM。
  const results = [];
  const until = Date.now() + 900;
  const remaining = new Set(batch);
  while (remaining.size) {
    let found = false;
    if (page.checkStore()) {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("[preview][deeplink]"));
      for (const item of remaining) {
        const matches = rows.filter(row => new URL(row.getAttribute("deeplink")!, location.href).searchParams.get("id") === item.chat);
        const row = matches[0];
        if (!row || matches.length !== 1) continue;
        const spans = Array.from(row.querySelectorAll("span"));
        if (!spans.some(el => el.innerText.trim() === "ID " + item.buyer)) continue;
        if (/发送失败|重新发送|无法发送/u.test(row.innerText)) {
          results.push({ row: item.row, confirmed: false });
        } else {
          if (!spans.some(el => page.normalize(el.innerText) === message)) continue;
          if (document.querySelector("textarea")?.value) throw new Error("核对页存在未发送草稿");
          if (new URL(location.href).searchParams.get("id") !== item.chat) row.click();
          const confirmed = await reader.confirm(item);
          if (confirmed !== null) results.push({ row: item.row, confirmed });
        }
        remaining.delete(item);
        found = true;
        break;
      }
    }
    if (found) continue;
    if (results.length || Date.now() >= until) break;
    await page.changed(Math.max(1, until - Date.now()));
  }
  return results;
}

// 每个标签独占一个 OpenCLI 会话，跨订单复用。最小化会导致 Lotmi 订单跳转停滞。
function createPage() {
  return new Page("gmv-buyers-" + randomUUID(), 180, undefined, "foreground");
}

async function withinDeadline<T>(deadline: number, operation: () => Promise<T>) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("OpenCLI 响应超时");
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("OpenCLI 响应超时")), remaining);
  });
  try {
    return await Promise.race([operation(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class OpenCliMessageBrowser implements MessageBrowser {
  private page = createPage();
  private chat = "";

  private select(deadline: number) {
    const tab = this.page.getActivePage();
    if (!tab) throw new Error("未找到工作标签页");
    return withinDeadline(deadline, () => this.page.selectTab(tab));
  }

  private async open(url: string, deadline: number) {
    // 使用会话、货件和编辑器作为就绪条件，省去通用页面的两轮稳定等待。
    await withinDeadline(deadline, () => this.page.goto(url, { waitUntil: "none" }));
    await this.select(deadline);
  }

  private async read(target: MessageTarget, phase: "inspect" | "send") {
    // 单笔查询共用一个时间预算，重载与切换标签不再单独延长等待。
    const started = Date.now();
    const deadline = started + 35000;
    const url = origin + "/app/postings/crossborder/redirect?to=customer-chat&postingNumber=" + encodeURIComponent(target.posting);
    if (phase === "send") {
      try {
        await this.select(deadline);
      } catch (error) {
        throw new BeforeClickError(error);
      }
    } else await this.open(url, deadline);
    const args = [target, phase, this.chat, deadline].map(value => JSON.stringify(value)).join(",");
    const script = `(${chatPage.toString()})(${args})`;
    let refreshed = false;
    let stage = "redirecting";
    let stalledSince = started;
    let selectedAt = Date.now();
    do {
      // 发送脚本禁止在导航中断后被 OpenCLI 自动重放。
      const value = await withinDeadline(deadline, () =>
        phase === "send" ? this.page.evaluateOnce(script) : this.page.evaluate(script));
      const response = result.parse(value);
      if (response.state === "invalid") {
        if (phase === "send") throw new BeforeClickError(response.reason);
        throw new Error(response.reason);
      }
      if (response.state !== "wait" && response.state !== "loading" && response.state !== "redirecting") return response;
      // 包含点击的命令永远只执行一次。
      if (phase === "send") break;
      // 从订单跳转到聊天、取得会话 ID 都算进展，避免打断即将完成的渲染。
      const nextStage = response.chat || response.state;
      if (nextStage !== stage) {
        stage = nextStage;
        stalledSince = Date.now();
      }
      if (response.state !== "wait" && !refreshed && Date.now() - stalledSince >= 12000) {
        refreshed = true;
        await this.open(url, deadline);
        selectedAt = Date.now();
        continue;
      }
      // 隐藏的跳转页可能在等待激活，给另一张标签留出启动时间后尽早切回。
      if (Date.now() - selectedAt >= (response.hidden ? 1500 : 4500)) {
        await this.select(deadline);
        selectedAt = Date.now();
      }
      await new Promise(resolve => setTimeout(resolve, 450));
    } while (Date.now() < deadline);
    if (phase === "inspect") return { state: "unmatched" as const, chat: "" };
    throw new BeforeClickError("无法核对当前会话");
  }

  async inspect(target: MessageTarget): Promise<Inspection> {
    this.chat = "";
    try {
      const { state, chat } = await this.read(target, "inspect");
      if (state === "ready") this.chat = chat;
      if (state === "missing" || state === "unmatched" || state === "ready" || state === "duplicate" || state === "blocked") return state;
      throw new Error("会话检查异常");
    } catch (error) {
      // 单次打开页面或执行只读命令也可能先于轮询超时。
      if (error instanceof Error) {
        if (/订单不存在|货件不存在|(?:order|posting) not found/i.test(error.message)) return "missing";
        if (/OpenCLI 响应超时|navigation timeout|navigation timed out/i.test(error.message)) {
          // 超时的导航可能稍后才返回，不能再接管下一位买家的标签。
          await this.close();
          this.page = createPage();
          return "unmatched";
        }
      }
      if (!buyerMessageIssue(error).pause) {
        await this.close();
        this.page = createPage();
      }
      throw error;
    }
  }

  async send(target: MessageTarget) {
    if (!this.chat) throw new Error("请先检查会话");
    try {
      const { state } = await this.read(target, "send");
      if (state === "clicked") return { chat: this.chat };
      if (state === "duplicate" || state === "blocked") return state;
      throw new Error("点击状态未知");
    } catch (error) {
      // OpenCLI 仅对这两种执行前错误保证页面脚本未运行。
      if (error instanceof Error && "code" in error && (error.code === "attach_failed" || error.code === "tab_gone")) {
        throw new BeforeClickError(error);
      }
      throw error;
    }
  }

  async verifyHistory(target: MessageTarget) {
    // 先按货件定位，再核对卖家气泡。同一会话里其他货件或买家的引用不能作为回执。
    const { chat, state } = await this.read(target, "inspect");
    if (!chat || state !== "duplicate") return false;
    const { buyer, posting, row, storeName, message } = target;
    const args = JSON.stringify([[{ row, buyer, posting, chat }], storeName, message, true]);
    const value = await withinDeadline(Date.now() + 12000, () => this.page.evaluate(`(${receiptPage.toString()})(...${args})`));
    const [receipt] = receiptResult.parse(value);
    return receipt?.row === row && receipt.confirmed;
  }

  async verify(batch: PendingReceipt[]) {
    const oldest = batch[0]!;
    const direct = Date.now() - oldest.clickedAt >= 15000;
    const deadline = Date.now() + (direct ? 20000 : 15000);
    if (direct) {
      // 超时只重新打开原会话，不在核对页输入或发送任何内容。
      await this.open(origin + "/app/messenger?id=" + encodeURIComponent(oldest.chat) + "&group=customers_v2", deadline);
    } else if (!this.page.getActivePage()) {
      await this.open(origin + "/app/messenger?group=customers_v2", deadline);
    }
    // 同一任务的正文只传一次。
    const items = batch.slice(0, direct ? 1 : receiptBatchSize).map(({ row, buyer, posting, chat }) => ({ row, buyer, posting, chat }));
    const args = JSON.stringify([items, oldest.storeName, oldest.message, direct]);
    const script = `(${receiptPage.toString()})(...${args})`;
    const value = await withinDeadline(deadline, () => this.page.evaluate(script));
    const results = receiptResult.parse(value);
    if (!results.length && direct) throw new Error("未确认回执");
    return results;
  }

  async close() {
    const page = this.page;
    const tab = page.getActivePage();
    const deadline = Date.now() + 3000;
    if (tab) await withinDeadline(deadline, () => page.closeTab(tab)).catch(() => undefined);
    await withinDeadline(deadline, () => page.closeWindow()).catch(() => undefined);
  }
}
