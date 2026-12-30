import { createHash, randomUUID } from "node:crypto";

import { maxBuyerReceipts, type BuyerMessageAction, type BuyerMessageDetail, type BuyerMessageItem, type BuyerMessageTask } from "../../shared/buyer-messages";
import type { AppDatabase } from "../db/database";
import { OpenCliMessageBrowser, receiptBatchSize, type MessageBrowser, type MessageTarget, type PendingReceipt } from "./buyer-message-browser";
import { BeforeClickError, buyerMessageIssue } from "./buyer-message-errors";
import type { Recipient } from "./buyer-message-import";

const clickedNote = "已点击，等待核对";
const timeoutNote = "超时未匹配订单与买家会话";
const timeoutCondition = "i.status='skipped' AND i.unmatched=1 AND i.note=@timeoutNote";

interface TaskInput {
  storeId: string;
  storeName: string;
  name: string;
  message: string;
  duplicates: number;
  recipients: Recipient[];
}

function messageHash(message: string) {
  return createHash("sha256").update(message.replace(/\s+/gu, " ").trim()).digest("hex");
}

interface Job extends Omit<TaskInput, "duplicates" | "recipients"> {
  id: string;
  messageHash: string;
  status: BuyerMessageTask["status"];
}

export class BuyerMessageService {
  private active?: Promise<void>;
  private stopping = false;

  constructor(private readonly db: AppDatabase, private readonly createBrowser: () => MessageBrowser = () => new OpenCliMessageBrowser()) {
    // 进程中断时，点击可能已经生效，不允许恢复后盲目重试。
    db.transaction(() => {
      db.prepare("UPDATE buyer_message_items SET status='unknown', note='发送时中断，请人工核对' WHERE status='sending'").run();
      // 异常退出时只统计到最后一次进度落库，避免把停机时间算进去。
      const interrupted = db.prepare<[], { id: string; lastUpdate: number | null }>(`SELECT id,
        (SELECT MAX(updated_at) FROM buyer_message_items WHERE task_id=t.id) lastUpdate
        FROM buyer_message_tasks t WHERE status IN ('running','pausing')`).get();
      if (interrupted) {
        this.event(interrupted.id, null, "恢复", "服务中断，发送中的记录转为待核实", "暂停");
        this.finish(interrupted.id, "paused", "服务已重启，请核对进度后继续", interrupted.lastUpdate);
      }
    })();
  }

  private event(id: string, row: number | null, stage: string, reason: string, decision: string) {
    this.db.prepare(`INSERT INTO buyer_message_events(task_id,occurred_at,row_no,stage,reason,decision)
      VALUES(?,?,?,?,?,?)`).run(id, Date.now(), row, stage, reason, decision);
  }

  diagnostics(id: string) {
    const task = this.list().find(item => item.id === id);
    if (!task) return null;
    // 先选定可导出的字段，避免泄露店铺、正文、买家和浏览器会话信息。
    const { revision, status, mode, createdAt, startedAt, checkMs, sendMs, total, pending, checked,
      sent, sending, skipped, timedOut, retryable, unknown } = task;
    const events = this.db.prepare(`SELECT occurred_at timeMs,row_no row,stage,reason,decision
      FROM buyer_message_events WHERE task_id=? ORDER BY id`).all(id);
    const outstanding = this.db.prepare(`SELECT row_no row,updated_at timeMs,
      CASE WHEN status='unknown' THEN '待核实' WHEN retryable=1 THEN '异常待重试'
        WHEN note=? THEN '查询超时' ELSE '其他跳过' END category
      FROM buyer_message_items WHERE task_id=? AND status IN ('unknown','skipped') ORDER BY row_no`).all(timeoutNote, id);
    return { exportedAt: new Date().toISOString(), platform: process.platform, runtime: process.version,
      task: { revision, status, mode, createdAt, startedAt, checkMs, sendMs, total, pending, checked,
        sent, sending, skipped, timedOut, retryable, unknown }, events, outstanding };
  }

  private finish(id: string, status: "paused" | "completed", note: string, endedAt: number | null) {
    // 暂停或进程中断时，尚未处理的重试行仍归回原来的重试名单。
    this.db.prepare("UPDATE buyer_message_items SET status='skipped' WHERE task_id=? AND status='pending' AND (unmatched=1 OR retryable=1)").run(id);
    this.db.prepare(`UPDATE buyer_message_tasks SET status=@status,note=@note,started_at=NULL,
      check_ms=check_ms+CASE WHEN mode='check' THEN MAX(0,COALESCE(@endedAt-started_at,0)) ELSE 0 END,
      send_ms=send_ms+CASE WHEN mode='send' THEN MAX(0,COALESCE(@endedAt-started_at,0)) ELSE 0 END
      WHERE id=@id`).run({ id, status, note, endedAt });
  }

  create(input: TaskInput) {
    const id = randomUUID();
    const hash = messageHash(input.message);
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO buyer_message_tasks
        (id,store_id,store_name,name,message,message_hash,duplicates,status,mode,created_at)
        VALUES (?,?,?,?,?,?,?,'draft','check',?)`)
        .run(id, input.storeId, input.storeName, input.name, input.message, hash, input.duplicates, Date.now());
      this.insertRecipients(id, input.recipients);
    })();
    return { id };
  }

  private insertRecipients(id: string, recipients: Recipient[], excluded = new Set<string>()) {
    const insert = this.db.prepare(`INSERT INTO buyer_message_items (task_id,row_no,posting,buyer,status,note)
      VALUES (?,?,?,?,?,?)`);
    for (const item of recipients) {
      const skipped = excluded.has(item.buyer);
      insert.run(id, item.row, item.posting, item.buyer, skipped ? "skipped" : "pending", skipped ? "手动排除" : "");
    }
  }

  // 编辑后，旧标签页不能用旧的正文或名单确认新任务。
  current(id: string, revision: number) {
    return this.db.prepare("SELECT 1 FROM buyer_message_tasks WHERE id=? AND revision=?").get(id, revision);
  }

  edit(id: string, name: string, message: string, list?: Pick<TaskInput, "recipients" | "duplicates">) {
    this.db.transaction(() => {
      const task = this.db.prepare<[string], { status: string; message: string }>(
        "SELECT status,message FROM buyer_message_tasks WHERE id=? AND status NOT IN ('running','pausing')"
      ).get(id);
      if (!task) throw new Error("任务不存在或正在执行，请先暂停");
      if (list || task.message !== message) {
        const sent = this.db.prepare(`SELECT 1 FROM buyer_message_items WHERE task_id=?
          AND status IN ('sending','sent','unknown') LIMIT 1`).get(id);
        if (sent || task.status === "completed") throw new Error("已有发送记录、待核实记录或任务已完成，仅可修改任务名称");
        this.db.prepare("DELETE FROM buyer_message_events WHERE task_id=?").run(id);
        if (list) {
          const excluded = this.db.prepare<[string], { buyer: string }>(
            "SELECT buyer FROM buyer_message_items WHERE task_id=? AND note='手动排除'"
          ).all(id);
          this.db.prepare("DELETE FROM buyer_message_items WHERE task_id=?").run(id);
          this.insertRecipients(id, list.recipients, new Set(excluded.map(item => item.buyer)));
        } else {
          this.db.prepare(`UPDATE buyer_message_items SET status='pending',note='',updated_at=NULL,unmatched=0,retryable=0
            WHERE task_id=? AND note!='手动排除'`).run(id);
        }
        this.db.prepare(`UPDATE buyer_message_tasks SET message=?, message_hash=?, duplicates=COALESCE(?,duplicates),
          status='draft', mode='check', check_ms=0, send_ms=0, note='任务已更新，请核对名单和正文' WHERE id=?`)
          .run(message, messageHash(message), list?.duplicates ?? null, id);
      }
      this.db.prepare("UPDATE buyer_message_tasks SET name=?,revision=revision+1 WHERE id=?").run(name, id);
    })();
    return { id };
  }

  remove(id: string) {
    this.db.transaction(() => {
      // 删除任务正文与明细后仍需防止已发和结果不明的消息被再次发送。
      this.db.prepare(`INSERT OR IGNORE INTO buyer_message_deleted_receipts(store_id,buyer,message_hash)
        SELECT t.store_id,i.buyer,t.message_hash FROM buyer_message_tasks t JOIN buyer_message_items i ON i.task_id=t.id
        WHERE t.id=? AND i.status IN ('sent','unknown')`).run(id);
      const removed = this.db.prepare("DELETE FROM buyer_message_tasks WHERE id=? AND status NOT IN ('running','pausing')").run(id);
      if (!removed.changes) throw new Error("任务不存在或正在执行，请先暂停");
    })();
  }

  list(): BuyerMessageTask[] {
    return this.db.prepare<{ timeoutNote: string }, BuyerMessageTask>(`SELECT t.id,t.revision,t.name,t.store_id storeId,t.store_name storeName,
      t.status,t.mode,t.created_at createdAt,t.started_at startedAt,t.check_ms checkMs,t.send_ms sendMs,
      t.duplicates,t.note, COUNT(*) total,
      SUM(i.status='pending') pending, SUM(i.status='checked') checked,
      SUM(${timeoutCondition}) timedOut, SUM(i.status='skipped' AND i.retryable=1) retryable,
      SUM(i.status='sending') sending, SUM(i.status='sent') sent, SUM(i.status='skipped') skipped, SUM(i.status='unknown') unknown
      FROM buyer_message_tasks t JOIN buyer_message_items i ON i.task_id=t.id
      GROUP BY t.id ORDER BY t.created_at DESC, t.rowid DESC`).all({ timeoutNote });
  }

  detail(id: string, page: number, filter: string): BuyerMessageDetail | null {
    const task = this.db.prepare<[string], { message: string }>("SELECT message FROM buyer_message_tasks WHERE id=?").get(id);
    if (!task) return null;
    const where = `FROM buyer_message_items i WHERE task_id=@id AND (@filter='' OR status=@filter
      OR (@filter='unmatched' AND unmatched=1 AND status='skipped') OR (@filter='timedOut' AND ${timeoutCondition})
      OR (@filter='retryable' AND status='skipped' AND retryable=1))`;
    const params = { id, filter, timeoutNote };
    const count = this.db.prepare<typeof params, { n: number }>("SELECT COUNT(*) n " + where).get(params)!.n;
    const items = this.db.prepare<typeof params & { offset: number }, BuyerMessageItem>(
      `SELECT row_no row, posting,buyer,status,note,updated_at updatedAt ${where} ORDER BY row_no LIMIT 100 OFFSET @offset`
    ).all({ ...params, offset: (page - 1) * 100 });
    return { ...task, count, items };
  }

  skip(id: string, row: number) {
    const changed = this.db.prepare(`UPDATE buyer_message_items SET status='skipped', note='手动排除', updated_at=?
      WHERE task_id=? AND row_no=? AND status IN ('pending','checked')
      AND EXISTS (SELECT 1 FROM buyer_message_tasks WHERE id=? AND status IN ('paused','draft'))`)
      .run(Date.now(), id, row, id);
    if (!changed.changes) throw new Error("当前记录不可跳过，请先暂停任务并刷新进度");
  }

  control(id: string, action: BuyerMessageAction) {
    if (action === "pause") {
      const changed = this.db.prepare("UPDATE buyer_message_tasks SET status='pausing' WHERE id=? AND status='running'").run(id);
      if (!changed.changes) throw new Error("任务未运行");
      return;
    }
    if (this.active || this.stopping) throw new Error("已有任务运行中，请先暂停并等待当前买家处理完毕");
    const job = this.db.prepare<[string], Job>(`SELECT t.id,t.name,t.message,t.message_hash messageHash,t.status,
      t.store_name storeName,t.store_id storeId FROM buyer_message_tasks t JOIN stores s ON s.id=t.store_id
      WHERE t.id=? AND s.platform='ozon' AND s.enabled=1 AND s.name=t.store_name`).get(id);
    const retryOnly = action === "recheck" || action === "retrySend" || action === "retryErrors";
    const historyOnly = action === "verifyUnknown";
    if (!job || job.status === "running" || job.status === "pausing" || (job.status === "completed" && !retryOnly && !historyOnly)) {
      throw new Error("请核对任务状态、店铺名称和启用状态");
    }
    const mode = action === "send" || action === "retrySend" || action === "retryErrors" ? "send" : "check";
    this.db.transaction(() => {
      // 每轮只选取一次，继续发送与超时重试不会隐式选中其他异常。
      let note = "";
      if (historyOnly) {
        if (!this.db.prepare("SELECT 1 FROM buyer_message_items WHERE task_id=? AND status='unknown' LIMIT 1").get(id)) {
          throw new Error("没有待核实记录，请刷新任务");
        }
        note = "正在核实卖家聊天记录，本次不发送";
      } else if (action === "retryErrors") {
        const reset = this.db.prepare(`UPDATE buyer_message_items SET status='pending'
          WHERE task_id=? AND status='skipped' AND retryable=1`).run(id);
        if (!reset.changes) throw new Error("没有可重试的异常订单，请刷新任务");
        note = "仅重试未点击发送的异常订单";
      } else if (retryOnly || mode === "send") {
        const reset = this.db.prepare(`UPDATE buyer_message_items AS i SET status='pending'
          WHERE task_id=@id AND ${timeoutCondition}`).run({ id, timeoutNote });
        if (retryOnly && !reset.changes) throw new Error("没有可重试的查询超时订单，请刷新任务");
        if (retryOnly) note = mode === "send" ? "仅重试超时订单并发送" : "仅复查超时订单，不发送";
      }
      this.event(id, null, "启动", action, mode === "send" ? "实际发送" : "只读");
      this.db.prepare("UPDATE buyer_message_tasks SET status='running',revision=revision+1,mode=?,started_at=?,note=? WHERE id=?")
        .run(mode, Date.now(), note, id);
    })();
    this.active = this.process(job, mode, retryOnly, action).finally(() => { delete this.active; });
  }

  async stop() {
    this.stopping = true;
    await this.active;
  }

  async idle() {
    await this.active;
  }

  private async process(job: Job, mode: "send" | "check", retryOnly: boolean, action: BuyerMessageAction) {
    const historyOnly = action === "verifyUnknown";
    const running = this.db.prepare(`SELECT 1 FROM buyer_message_tasks t JOIN stores s ON s.id=t.store_id
      WHERE t.id=? AND t.status='running' AND s.enabled=1 AND s.name=t.store_name AND s.platform='ozon'`);
    let eligible = mode === "check" ? "status='pending'" : "status IN ('pending','checked')";
    if (retryOnly) eligible = action === "retryErrors" ? "status='pending' AND retryable=1" : "status='pending' AND unmatched=1";
    if (historyOnly) eligible = "status='unknown'";
    const next = this.db.prepare<[string,number], Recipient>(`SELECT row_no row,posting,buyer FROM buyer_message_items
      WHERE task_id=? AND row_no>? AND ${eligible}
      ORDER BY row_no LIMIT 1`);
    const previous = this.db.prepare(`SELECT 1 FROM buyer_message_items i JOIN buyer_message_tasks t ON i.task_id=t.id
      WHERE i.buyer=@buyer AND t.store_id=@store AND t.message_hash=@hash AND i.status IN ('sent','sending','unknown')
      UNION ALL SELECT 1 FROM buyer_message_deleted_receipts WHERE buyer=@buyer AND store_id=@store AND message_hash=@hash LIMIT 1`);
    const update = this.db.prepare("UPDATE buyer_message_items SET status=?,note=?,updated_at=?,unmatched=0,retryable=0 WHERE task_id=? AND row_no=?");
    const markError = this.db.prepare(`UPDATE buyer_message_items SET status='skipped',retryable=1,unmatched=0,note=?,updated_at=?
      WHERE task_id=? AND row_no=?`);
    // 单独重试时减少页面切换，避免多个慢查询同时争用前台标签。
    const browsers = Array.from({ length: retryOnly || historyOnly ? 1 : 3 }, () => this.createBrowser());
    let verifier = mode === "send" ? this.createBrowser() : null;
    const receipts: PendingReceipt[] = [];
    let checking: Promise<void> | undefined;
    const queue: Array<{
      target: MessageTarget;
      browser: MessageBrowser;
      inspection: Promise<Awaited<ReturnType<MessageBrowser["inspect"]>> | undefined>;
    }> = [];
    let cursor = 0;
    let currentRow = 0;
    let status: "paused" | "completed" = "paused";
    let note = "已暂停，可从未处理的买家继续";
    let failed = false;
    const canRun = () => !failed && !this.stopping && running.get(job.id);
    const issue = (row: number, stage: string, error: unknown, decision: string) => {
      const { reason, pause } = buyerMessageIssue(error);
      this.event(job.id, row, stage, reason, pause ? "暂停，" + decision : decision);
      if (pause && !failed) {
        failed = true;
        note = `第 ${row} 行${stage}时暂停，${reason}`;
      }
      return { reason, pause };
    };
    const verifyNext = async () => {
      const batch = receipts.slice();
      try {
        const results = await verifier!.verify(batch);
        if (new Set(results.map(item => item.row)).size !== results.length ||
            results.some(result => !batch.some(item => item.row === result.row))) {
          throw new Error("回执不在待核对名单中");
        }
        for (const result of results) {
          if (result.confirmed) {
            update.run("sent", "已核对卖家消息和货件号", Date.now(), job.id, result.row);
          } else {
            update.run("unknown", "已点击发送，回执未确认，不会自动重发", Date.now(), job.id, result.row);
            this.event(job.id, result.row, "核对回执", "未匹配到成功的卖家消息", "待核实");
          }
          receipts.splice(receipts.findIndex(item => item.row === result.row), 1);
        }
        // 页面尚未同步时让出浏览器，避免反复激活核对窗口。
        if (!results.length) await new Promise(resolve => setTimeout(resolve, 1200));
      } catch (error) {
        // 本次核对失败只处理最早一条，其他回执仍可在新的核对页继续确认。
        const item = receipts.shift()!;
        const { reason, pause } = issue(item.row, "核对回执", error, "待核实");
        update.run("unknown", "已点击发送，回执未确认，" + reason, Date.now(), job.id, item.row);
        if (pause) {
          receipts.length = 0;
        } else {
          await verifier!.close().catch(() => undefined);
          verifier = this.createBrowser();
        }
      } finally {
        checking = undefined;
      }
    };
    const preload = (browser: MessageBrowser) => {
      while (canRun()) {
        const item = next.get(job.id, cursor);
        if (!item) return;
        cursor = item.row;
        if (previous.get({ buyer: item.buyer, store: job.storeId, hash: job.messageHash })) {
          update.run("skipped", "同店铺相同消息已发送或结果待核实", Date.now(), job.id, item.row);
          continue;
        }
        const target = { ...item, storeName: job.storeName, message: job.message };
        const inspection = browser.inspect(target).catch(error => {
          if (!canRun()) return undefined;
          // 全局故障在预加载页发现时立即停止新增点击。
          const { reason, pause } = issue(item.row, "检查会话", error, "未点击发送");
          if (!pause) markError.run(reason + "，尚未点击发送", Date.now(), job.id, item.row);
          return undefined;
        });
        queue.push({ target, browser, inspection });
        return;
      }
    };
    try {
      if (historyOnly) {
        while (canRun()) {
          const item = next.get(job.id, cursor);
          if (!item) break;
          cursor = currentRow = item.row;
          const target = { ...item, storeName: job.storeName, message: job.message };
          try {
            const confirmed = await browsers[0]!.verifyHistory(target);
            const reason = confirmed ? "已核对卖家消息和货件号" : "未找到完整卖家回执，保留待核实，不会重发";
            update.run(confirmed ? "sent" : "unknown", reason, Date.now(), job.id, item.row);
            this.event(job.id, item.row, "只读核实", reason, confirmed ? "已发送" : "待核实");
          } catch (error) {
            const { reason } = issue(item.row, "只读核实", error, "保留待核实");
            update.run("unknown", reason + "，保留待核实", Date.now(), job.id, item.row);
          }
        }
      } else browsers.forEach(preload);
      while ((queue.length || receipts.length) && canRun()) {
        // 凑齐一批或最早的回执已等待 6 秒时核对。收尾时不等凑批。
        const wait = receipts.length && queue.length && receipts.length < receiptBatchSize
          ? receipts[0]!.clickedAt + 6000 - Date.now() : 0;
        if (receipts.length && !checking && wait <= 0) checking = verifyNext();
        if (!queue.length || receipts.length >= maxBuyerReceipts) {
          await checking;
          continue;
        }
        const ready: Promise<number | void>[] = queue.map((entry, i) => entry.inspection.then(() => i));
        let timer: NodeJS.Timeout | undefined;
        if (checking) ready.push(checking);
        else if (wait > 0) ready.push(new Promise<void>(resolve => { timer = setTimeout(resolve, wait); }));
        const index = await Promise.race(ready);
        clearTimeout(timer);
        if (index === undefined) continue;
        const { target, browser, inspection } = queue.splice(index, 1)[0]!;
        currentRow = target.row;
        const record = (state: BuyerMessageItem["status"], reason: string) =>
          update.run(state, reason, Date.now(), job.id, target.row);
        let outcome = await inspection;
        if (!canRun()) break;
        if (!outcome) {
          preload(browser);
          continue;
        }
        if (mode === "send" && outcome === "ready") {
          record("sending", "正在发送");
          let sent: Awaited<ReturnType<MessageBrowser["send"]>>;
          try {
            sent = await browser.send(target);
          } catch (error) {
            if (error instanceof BeforeClickError) {
              const { reason, pause } = issue(target.row, "发送前校验", error.original, "未点击发送");
              if (pause && !retryOnly) record("pending", reason + "，尚未点击发送");
              else markError.run(reason + "，尚未点击发送", Date.now(), job.id, target.row);
            } else {
              const { reason } = issue(target.row, "发送", error, "待核实");
              record("unknown", reason + "，无法确认是否已点击，不会自动重发");
            }
            preload(browser);
            continue;
          }
          if (typeof sent !== "string") {
            record("sending", clickedNote);
            receipts.push({ ...target, chat: sent.chat, clickedAt: Date.now() });
            preload(browser);
            continue;
          }
          outcome = sent;
        }
        switch (outcome) {
          case "ready": record("checked", "可编辑，尚未发送"); break;
          case "duplicate": record("skipped", "会话中已有相同内容"); break;
          case "missing":
          case "unmatched": {
            const reason = outcome === "missing" ? "后台未找到该订单或货件" : timeoutNote;
            this.event(job.id, target.row, "检查会话", reason, "跳过");
            this.db.prepare(`UPDATE buyer_message_items SET status='skipped',unmatched=1,retryable=0,note=?,updated_at=?
              WHERE task_id=? AND row_no=?`).run(reason, Date.now(), job.id, target.row);
            break;
          }
          case "blocked": record("skipped", "当前聊天不可编辑"); break;
        }
        preload(browser);
      }
      if (!failed && !this.stopping && !running.get(job.id) &&
          this.db.prepare("SELECT 1 FROM buyer_message_tasks WHERE id=? AND status='running'").get(job.id)) {
        note = "任务店铺已停用或名称已变更，请核对店铺设置";
        this.event(job.id, null, "店铺校验", note, "暂停");
      }
      if (canRun()) {
        const remaining = (retryOnly || historyOnly) && this.db.prepare(`SELECT 1 FROM buyer_message_items
          WHERE task_id=? AND status IN ('pending','checked') LIMIT 1`).get(job.id);
        if (historyOnly) {
          if (!remaining) status = "completed";
          note = "已核实聊天记录，本次未发送消息。仍待核实的记录请人工确认";
        } else if (mode === "send" && remaining) {
          note = "本轮重试结束，其他买家尚未处理，可继续发送";
        } else if (mode === "send") {
          status = "completed";
          note = "已处理全部名单，请核对跳过和待核实记录";
        } else note = "检查完毕，本次检查未发送消息";
        const missing = this.db.prepare<[string], { count: number }>(
          "SELECT COUNT(*) count FROM buyer_message_items WHERE task_id=? AND unmatched=1"
        ).get(job.id)!.count;
        if (missing) note += `。有 ${missing} 笔订单未匹配，已跳过，可筛选「订单未匹配」查看`;
      }
    } catch {
      note = "任务执行异常，请检查本机服务并导出诊断日志";
      this.event(job.id, currentRow || null, "任务执行", "内部错误", "暂停");
    } finally {
      // 暂停或异常时仍收齐在途回执，仅将未确认的行标为待核实。
      await checking;
      while (receipts.length) await verifyNext();
      const uncertain = this.db.prepare<[string, number, string], { row: number }>(`UPDATE buyer_message_items
        SET status='unknown',note=CASE WHEN note=? THEN '已点击发送，回执未确认，不会自动重发'
          ELSE '发送操作中断，无法确认是否已点击，不会自动重发' END,updated_at=?
        WHERE task_id=? AND status='sending' RETURNING row_no row`)
        .all(clickedNote, Date.now(), job.id);
      if (uncertain.length) {
        status = "paused";
        note += `。第 ${uncertain.map(item => item.row).join("、")} 行发送结果待核实`;
        for (const item of uncertain) this.event(job.id, item.row, "结束核对", "回执未确认", "待核实");
      }
      await Promise.all(queue.map(entry => entry.inspection));
      await Promise.allSettled([...browsers.map(browser => browser.close()), verifier?.close()]);
      this.event(job.id, null, "本轮结束", action, status);
      this.finish(job.id, status, note, Date.now());
    }
  }
}
