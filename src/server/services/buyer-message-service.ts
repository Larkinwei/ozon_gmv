import { createHash, randomUUID } from "node:crypto";

import { maxBuyerReceipts, type BuyerMessageAction, type BuyerMessageDetail, type BuyerMessageItem, type BuyerMessageTask } from "../../shared/buyer-messages";
import type { AppDatabase } from "../db/database";
import { OpenCliMessageBrowser, type MessageBrowser, type MessageTarget, type PendingReceipt } from "./buyer-message-browser";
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
      if (interrupted) this.finish(interrupted.id, "paused", "服务已重启，请核对进度后继续", interrupted.lastUpdate);
    })();
  }

  private finish(id: string, status: "paused" | "completed", note: string, endedAt: number | null) {
    // 暂停或进程中断时，尚未处理的重试行仍归回原来的超时名单。
    this.db.prepare("UPDATE buyer_message_items SET status='skipped' WHERE task_id=? AND status='pending' AND unmatched=1").run(id);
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
        if (list) {
          const excluded = this.db.prepare<[string], { buyer: string }>(
            "SELECT buyer FROM buyer_message_items WHERE task_id=? AND note='手动排除'"
          ).all(id);
          this.db.prepare("DELETE FROM buyer_message_items WHERE task_id=?").run(id);
          this.insertRecipients(id, list.recipients, new Set(excluded.map(item => item.buyer)));
        } else {
          this.db.prepare(`UPDATE buyer_message_items SET status='pending',note='',updated_at=NULL,unmatched=0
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
      SUM(${timeoutCondition}) timedOut,
      SUM(i.status='sending') sending, SUM(i.status='sent') sent, SUM(i.status='skipped') skipped, SUM(i.status='unknown') unknown
      FROM buyer_message_tasks t JOIN buyer_message_items i ON i.task_id=t.id
      GROUP BY t.id ORDER BY t.created_at DESC, t.rowid DESC`).all({ timeoutNote });
  }

  detail(id: string, page: number, filter: string): BuyerMessageDetail | null {
    const task = this.db.prepare<[string], { message: string }>("SELECT message FROM buyer_message_tasks WHERE id=?").get(id);
    if (!task) return null;
    const where = `FROM buyer_message_items i WHERE task_id=@id AND (@filter='' OR status=@filter
      OR (@filter='unmatched' AND unmatched=1 AND status='skipped') OR (@filter='timedOut' AND ${timeoutCondition}))`;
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
    const retryOnly = action === "recheck" || action === "retrySend";
    if (!job || job.status === "running" || job.status === "pausing" || (job.status === "completed" && !retryOnly)) {
      throw new Error("请核对任务状态、店铺名称和启用状态");
    }
    const mode = action === "send" || action === "retrySend" ? "send" : "check";
    this.db.transaction(() => {
      // 启动时仅选取一次，保留 unmatched 区分重试行和普通待处理行。
      if (retryOnly || mode === "send") {
        const reset = this.db.prepare(`UPDATE buyer_message_items AS i SET status='pending'
          WHERE task_id=@id AND ${timeoutCondition}`).run({ id, timeoutNote });
        if (retryOnly && !reset.changes) throw new Error("没有可重试的查询超时订单，请刷新任务");
      }
      let note = "";
      if (retryOnly) note = mode === "send" ? "仅重试超时订单并发送" : "仅复查超时订单，不发送";
      this.db.prepare("UPDATE buyer_message_tasks SET status='running',revision=revision+1,mode=?,started_at=?,note=? WHERE id=?")
        .run(mode, Date.now(), note, id);
    })();
    this.active = this.process(job, mode, retryOnly).finally(() => { delete this.active; });
  }

  async stop() {
    this.stopping = true;
    await this.active;
  }

  async idle() {
    await this.active;
  }

  private async process(job: Job, mode: "send" | "check", retryOnly: boolean) {
    const running = this.db.prepare(`SELECT 1 FROM buyer_message_tasks t JOIN stores s ON s.id=t.store_id
      WHERE t.id=? AND t.status='running' AND s.enabled=1 AND s.name=t.store_name AND s.platform='ozon'`);
    let eligible = mode === "check" ? "status='pending'" : "status IN ('pending','checked')";
    if (retryOnly) eligible = "status='pending' AND unmatched=1";
    const next = this.db.prepare<[string,number], Recipient>(`SELECT row_no row,posting,buyer FROM buyer_message_items
      WHERE task_id=? AND row_no>? AND ${eligible}
      ORDER BY row_no LIMIT 1`);
    const previous = this.db.prepare(`SELECT 1 FROM buyer_message_items i JOIN buyer_message_tasks t ON i.task_id=t.id
      WHERE i.buyer=@buyer AND t.store_id=@store AND t.message_hash=@hash AND i.status IN ('sent','sending','unknown')
      UNION ALL SELECT 1 FROM buyer_message_deleted_receipts WHERE buyer=@buyer AND store_id=@store AND message_hash=@hash LIMIT 1`);
    const update = this.db.prepare("UPDATE buyer_message_items SET status=?,note=?,updated_at=?,unmatched=0 WHERE task_id=? AND row_no=?");
    // 点击后保存会话 ID，工作标签可直接检查下一位买家。
    // 单独重试时减少页面切换，避免多个慢查询同时争用前台标签。
    const browsers = Array.from({ length: retryOnly ? 1 : 3 }, () => this.createBrowser());
    const verifier = mode === "send" ? this.createBrowser() : null;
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
    const inspectionError = (row: number) =>
      `第 ${row} 行检查失败，请确认 OpenCLI 已连接、后台为 ${job.storeName} 中文界面，且货件与会话匹配`;
    const verifyNext = async () => {
      try {
        const result = await verifier!.verify(receipts.slice());
        if (!result) return;
        const index = receipts.findIndex(item => item.row === result.row);
        if (index < 0) throw new Error("回执不在待核对名单中");
        if (result.confirmed) update.run("sent", "已核对卖家消息和货件号", Date.now(), job.id, result.row);
        else failed = true;
        receipts.splice(index, 1);
      } catch {
        // 核对窗口失效时不再点击，未确认的发送统一转为待核实。
        failed = true;
        receipts.length = 0;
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
        const inspection = browser.inspect(target).catch(() => {
          // 任一预加载页报错都立即停止新增发送，不等它排到队首。
          if (!failed) note = inspectionError(target.row);
          failed = true;
          return undefined;
        });
        queue.push({ target, browser, inspection });
        return;
      }
    };
    try {
      browsers.forEach(preload);
      while ((queue.length || receipts.length) && canRun()) {
        // 常驻页一次只切换一个会话。未到上限时，发送和核对可以同时进行。
        if (receipts.length && !checking) checking = verifyNext();
        if (!queue.length || receipts.length >= maxBuyerReceipts) {
          await checking;
          continue;
        }
        const ready: Promise<number | void>[] = queue.map((entry, i) => entry.inspection.then(() => i));
        if (checking) ready.push(checking);
        const index = await Promise.race(ready);
        if (index === undefined) continue;
        const { target, browser, inspection } = queue.splice(index, 1)[0]!;
        currentRow = target.row;
        const record = (state: BuyerMessageItem["status"], reason: string) =>
          update.run(state, reason, Date.now(), job.id, target.row);
        let outcome = await inspection;
        if (!outcome || !canRun()) break;
        if (mode === "send" && outcome === "ready") {
          record("sending", "正在发送");
          const sent = await browser.send(target);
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
            this.db.prepare(`UPDATE buyer_message_items SET status='skipped',unmatched=1,note=?,updated_at=?
              WHERE task_id=? AND row_no=?`).run(reason, Date.now(), job.id, target.row);
            break;
          }
          case "blocked": record("skipped", "当前聊天不可编辑"); break;
        }
        preload(browser);
      }
      if (canRun()) {
        const remaining = retryOnly && this.db.prepare(`SELECT 1 FROM buyer_message_items
          WHERE task_id=? AND status IN ('pending','checked') LIMIT 1`).get(job.id);
        if (mode === "send" && remaining) {
          note = "本轮超时订单重试结束，其他买家尚未处理，可继续发送";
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
      note = inspectionError(currentRow);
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
        note = `第 ${uncertain.map(item => item.row).join("、")} 行发送结果待核实，请查看后台聊天记录`;
      }
      await Promise.all(queue.map(entry => entry.inspection));
      await Promise.allSettled([...browsers.map(browser => browser.close()), verifier?.close()]);
      this.finish(job.id, status, note, Date.now());
    }
  }
}
