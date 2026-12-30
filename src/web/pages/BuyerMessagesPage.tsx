import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, FileSpreadsheet, Pause, Pencil, Plus, ScanSearch, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { maxBuyerReceipts, type BuyerMessageAction, type BuyerMessageItem, type BuyerMessageTask } from "../../shared/buyer-messages";
import { buyerMessages, DEMO_MODE, fetchStores } from "../api";
import "./BuyerMessagesPage.css";

const taskLabels = { draft: "待确认", running: "执行中", pausing: "暂停中", paused: "已暂停", completed: "已完成" };
function taskLabel(task: BuyerMessageTask) {
  if (task.mode === "check" && task.status === "paused" && task.pending === 0 && task.note.startsWith("检查完毕")) return "预检完成";
  return taskLabels[task.status];
}

const itemLabels: Record<BuyerMessageItem["status"], string> = {
  pending: "待处理", checked: "已检查", sending: "发送中", sent: "已发送", skipped: "已跳过", unknown: "待核实",
};
const key = ["buyer-messages"];

interface TaskEditorProps {
  editing: { task: BuyerMessageTask; message: string } | null;
  onSaved: (id: string) => Promise<void>;
  cancel: () => void;
}

function TaskEditor({ editing, onSaved, cancel }: TaskEditorProps) {
  const task = editing?.task;
  const nameOnly = !!task && (task.status === "completed" || task.sent > 0 || task.unknown > 0);
  const stores = useQuery({ queryKey: ["stores"], queryFn: fetchStores, enabled: !task });
  const available = stores.data?.filter(store => store.platform === "ozon" && store.enabled) ?? [];
  const [message, setMessage] = useState(editing?.message ?? "");
  const save = useMutation({
    mutationFn: (form: FormData) => task ? buyerMessages.edit(task.id, task.revision, form) : buyerMessages.create(form),
    onSuccess: data => onSaved(data.id),
  });
  const submitLabel = task ? "保存修改" : "导入并预览";
  let hint = "导入后先预览名单。保存任务不会发送任何消息。";
  if (task) hint = "更换正文或名单后会重置预检结果，保留手动排除的买家。保存后不会自动发送。";
  if (nameOnly) hint = "任务已完成或已有发送记录，仅可修改名称，以保留原始发送记录。";

  return (
    <form className="bm-card bm-form" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      if (!(form.get("file") as File | null)?.name) form.delete("file");
      save.mutate(form);
    }}>
      <div>
        <button type="button" className="bm-back" onClick={cancel} disabled={save.isPending}>
          <ArrowLeft size={16} />返回消息任务列表
        </button>
        <h3>{task ? "编辑消息任务" : "新建消息任务"}</h3>
        <p>{hint}</p>
      </div>
      <div className="bm-fields">
        <label className="field">目标店铺
          {task ? <input readOnly value={task.storeName} /> : <select required name="storeId" defaultValue="">
            <option value="" disabled>请选择已启用的 Ozon 店铺</option>
            {available.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
          </select>}
        </label>
        <label className="field">任务名称
          <input defaultValue={task?.name} name="name" maxLength={100} required placeholder="例如  1 月签收回访" />
        </label>
      </div>
      {stores.error && <div role="alert">{stores.error.message}</div>}
      {!nameOnly && <label className="field"><span><FileSpreadsheet size={16} /> 买家名单{task && `（不上传则保留原名单，共 ${task.total} 人）`}</span>
        <input name="file" type="file" required={!task} accept=".xlsx" />
        <small>第一张工作表需包含「完整订单号（三段）」「订单号」或「货件编号」列，可附「买家 ID」。同一买家保留首行。最多 5 万行、10 MB。</small>
      </label>}
      <label className="field">消息正文
        <textarea name="message" readOnly={nameOnly} required maxLength={3000} rows={9} value={message} placeholder="输入完整消息，可保留换行和表情"
          onChange={event => setMessage(event.target.value)} />
        <small>{message.length} / 3000 · 所有入选买家将收到相同内容</small>
      </label>
      {save.error && <div role="alert">{save.error.message}</div>}
      <div className="bm-line">
        <button type="button" className="secondary-button" onClick={cancel} disabled={save.isPending}>取消</button>
        <button className="primary-button" disabled={!message.trim() || save.isPending}>
          {save.isPending ? "正在保存…" : submitLabel}
        </button>
      </div>
    </form>
  );
}

function formatDuration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}

function TaskTimer({ task }: { task: BuyerMessageTask }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (task.startedAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [task.startedAt]);

  const current = task.startedAt === null ? 0 : Math.max(0, now - task.startedAt);
  const check = task.checkMs + (task.mode === "check" ? current : 0);
  const send = task.sendMs + (task.mode === "send" ? current : 0);
  return (
    <div className="bm-timer" role="timer">
      <strong>任务耗时 {formatDuration(check + send)}</strong>
      {check > 0 && send > 0 && <span>预检 {formatDuration(check)} · 发送 {formatDuration(send)}</span>}
    </div>
  );
}

interface TaskPanelProps {
  task: BuyerMessageTask;
  busy: boolean;
  edit: (message: string) => void;
  onRemoved: () => void;
}

function TaskPanel({ task, busy, edit, onRemoved }: TaskPanelProps) {
  const client = useQueryClient();
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const running = task.status === "running" || task.status === "pausing";
  const detail = useQuery({
    queryKey: [...key, task.id, task.revision, page, filter, task.status],
    queryFn: () => buyerMessages.detail(task.id, page, filter),
    refetchInterval: running ? 2500 : false,
  });
  const action = useMutation({
    mutationFn: (value: BuyerMessageAction | number) =>
      typeof value === "number" ? buyerMessages.skip(task.id, task.revision, value) : buyerMessages.control(task.id, task.revision, value),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: () => buyerMessages.remove(task.id, task.revision),
    onSuccess: async () => {
      client.setQueryData<BuyerMessageTask[]>(key, list => list?.filter(item => item.id !== task.id));
      onRemoved();
      await client.invalidateQueries({ queryKey: key });
    },
  });
  function confirmDelete() {
    const warning = task.sent || task.unknown ? "已发送的消息不会撤回，系统仍保留防重发所需的记录。" : "";
    if (window.confirm(`删除「${task.name}」及其 ${task.total} 条买家明细？此操作不可撤销。${warning}`)) remove.mutate();
  }
  const hasTimeouts = task.timedOut > 0;
  const remaining = task.pending + task.checked + task.timedOut;
  const continuing = task.mode === "send" || task.sent > 0 || task.unknown > 0;
  const done = task.sent + task.skipped + task.unknown + (task.mode === "check" ? task.checked : 0);
  const locked = busy || remove.isPending || action.isPending || !detail.data || !!detail.error;
  function send(operation: "send" | "retrySend" | "retryErrors") {
    if (!detail.data || locked) return;
    let scope = hasTimeouts ? `包含 ${task.timedOut} 笔查询超时订单，每笔重试一次。` : "";
    let count = remaining;
    if (operation === "retrySend" || operation === "retryErrors") {
      const errors = operation === "retryErrors";
      count = errors ? task.retryable : task.timedOut;
      scope = `仅重试${errors ? "尚未点击发送的异常" : "查询超时的"}订单，匹配并通过查重后实际发送。其他买家不受影响。`;
    }
    const confirmed = window.confirm(
      `确认通过 ${task.storeName} 实际发送？\n\n任务「${task.name}」最多还会联系 ${count} 位买家。${scope}已发送和待核实记录不会重发。发现异常时，最多可能有 ${maxBuyerReceipts} 条消息已发出但尚未核实。请确认符合平台沟通规则。\n\n${detail.data.message}`
    );
    if (confirmed) action.mutate(operation);
  }
  return (
    <div className="bm-stack">
      <section className="bm-card bm-stack">
        <div className="bm-line">
          <div className="bm-grow"><h3>{task.name}</h3><p>{task.storeName} · {new Date(task.createdAt).toLocaleString()}</p></div>
          <a className="secondary-button" href={`/api/buyer-messages/${task.id}/diagnostics`} download
            title="导出本任务的异常、处理结果及操作时间，不含买家信息和消息正文">
            <Download size={15} />导出诊断日志
          </a>
          {!running && <>
            <button className="secondary-button" disabled={locked} onClick={() => detail.data && edit(detail.data.message)}>
              <Pencil size={15} />编辑任务
            </button>
            <button className="secondary-button bm-delete" disabled={busy || remove.isPending || action.isPending} onClick={confirmDelete}>
              <Trash2 size={15} />删除任务
            </button>
          </>}
          <span className="bm-tag">{taskLabel(task)}{running && (task.mode === "check" ? " · 只检查" : " · 发送")}</span>
        </div>
        <div className="bm-metrics">
          {([["独立买家", task.total], ["表内去重", task.duplicates], ["已检查待发", task.checked], ["已发送", task.sent],
            ["已跳过", task.skipped], ["待核实", task.unknown]] as const).map(([label, count]) =>
            <div key={label}><span>{label}</span><strong>{count}</strong></div>)}
        </div>
        <div>
          <div className="bm-line">
            <p className="bm-grow">{task.mode === "check" ? "检查" : "处理"}进度 {done} / {task.total}</p>
            {running && task.mode === "send" && <p>发送及核对中 {task.sending} / {maxBuyerReceipts}</p>}
            <TaskTimer key={task.startedAt} task={task} />
          </div>
          <progress value={done} max={task.total} aria-label="任务进度" />
          {task.note && <p>{task.note}</p>}
        </div>
        {detail.data && <details open={task.status === "draft"}><summary>消息正文</summary><div className="bm-message">{detail.data.message}</div></details>}
        {!running && task.status !== "completed" && <p>预检可选。最多用 3 个标签页并行检查，先查完的先处理。消息逐条点击发送，常驻聊天页每批核对最多 3 条，未满一批约 6 秒开始核对，最多 {maxBuyerReceipts} 条等待核对。</p>}
        {hasTimeouts && <p role="status">
          有 {task.timedOut} 笔查询超时，尚未点击发送。请保持 Lotmi 工作窗口可见。
          {!running && task.status !== "completed" && "开始或继续发送时会一并重试，每笔一次。"}
        </p>}
        {running ? (
          <div className="bm-line">
            <button className="secondary-button" disabled={task.status === "pausing" || action.isPending} onClick={() => action.mutate("pause")}>
              <Pause size={16} />{task.status === "pausing" ? "等待检查和回执核对结束…" : "暂停"}
            </button>
          </div>
        ) : <>
          {task.status !== "completed" && <div className="bm-line">
            {task.pending > 0 && <button className="secondary-button" disabled={locked} onClick={() => action.mutate("check")}>
              <ScanSearch size={16} />只检查不发送
            </button>}
            <button className="primary-button" disabled={locked || !remaining} onClick={() => send("send")}>
              <Send size={16} />{continuing ? "继续发送" : "开始发送"}
            </button>
          </div>}
          {hasTimeouts && <div className="bm-line">
            <button className="secondary-button" disabled={locked} onClick={() => action.mutate("recheck")}>
              <ScanSearch size={16} />复查超时订单（不发送）
            </button>
            <button className="secondary-button" disabled={locked} onClick={() => send("retrySend")}>
              <Send size={16} />批量重试超时订单（{task.timedOut} 笔）
            </button>
            <p>批量重试仅处理查询超时的订单，匹配并通过查重后会实际发送。</p>
          </div>}
          {task.retryable > 0 && <div className="bm-line">
            <button className="secondary-button" disabled={locked} onClick={() => send("retryErrors")}>
              <Send size={16} />批量重试异常订单（{task.retryable} 笔）
            </button>
            <p>仅重试确认尚未点击发送的异常订单。继续发送时会保留这批记录，供单独处理。</p>
          </div>}
          {task.unknown > 0 && <div className="bm-line">
            <button className="secondary-button" disabled={locked} onClick={() => action.mutate("verifyUnknown")}>
              <ScanSearch size={16} />批量核实待核实订单（不发送）
            </button>
            <p>只读核对卖家消息、买家和货件。无法确认的记录仍保留为待核实。</p>
          </div>}
        </>}
        {remove.error && <div role="alert">{remove.error.message}</div>}
        {(detail.error || action.error) && <div role="alert">{detail.error?.message ?? action.error?.message}</div>}
        {task.unknown > 0 && <p role="alert">请在卖家后台核对待核实记录。系统不会自动重发。</p>}
      </section>
      <section className="bm-card bm-stack">
        <div className="bm-line">
          <h3 className="bm-grow">买家明细</h3>
          {task.retryable > 0 && <button className="secondary-button" onClick={() => { setFilter("retryable"); setPage(1); }}>
            异常待重试 {task.retryable}
          </button>}
          <label className="field"><select aria-label="筛选状态" value={filter} onChange={event => { setFilter(event.target.value); setPage(1); }}>
            <option value="">全部状态</option>
            <option value="unmatched">订单未匹配</option>
            <option value="timedOut">查询超时</option>
            <option value="retryable">异常待重试</option>
            {Object.entries(itemLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
        </div>
        <div className="bm-table">
          <table>
            <thead><tr><th>行号</th><th>货件编号</th><th>买家 ID</th><th>状态</th><th>处理说明</th><th>更新时间</th><th>操作</th></tr></thead>
            <tbody>{detail.data?.items.map(item => <tr key={item.row}>
              <td>{item.row}</td><td>{item.posting}</td><td>{item.buyer}</td>
              <td data-state={item.status}>{itemLabels[item.status]}</td><td>{item.note || "—"}</td>
              <td>{item.updatedAt ? new Date(item.updatedAt).toLocaleString() : "—"}</td>
              <td>{!running && (item.status === "pending" || item.status === "checked") &&
                <button type="button" className="secondary-button" disabled={action.isPending || remove.isPending} onClick={() => {
                  if (window.confirm(`从本任务排除第 ${item.row} 行买家 ${item.buyer}？此操作不可撤销。`)) action.mutate(item.row);
                }}>跳过</button>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="bm-line">
          <p className="bm-grow">共 {detail.data?.count ?? 0} 条 · 第 {page} 页</p>
          <button className="secondary-button" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
          <button className="secondary-button" disabled={page * 100 >= (detail.data?.count ?? 0)} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      </section>
    </div>
  );
}

export default function BuyerMessagesPage() {
  const client = useQueryClient();
  const [selection, setSelection] = useState("");
  const [editor, setEditor] = useState<"new" | TaskEditorProps["editing"]>(null);
  const tasks = useQuery({
    queryKey: key,
    queryFn: buyerMessages.list,
    enabled: !DEMO_MODE,
    refetchInterval: query => query.state.data?.some(t => ["running", "pausing"].includes(t.status)) ? 2000 : 15000,
  });
  const list = tasks.data ?? [];
  const selected = list.find(t => t.id === selection) ?? list[0];
  const busy = list.some(t => ["running", "pausing"].includes(t.status));
  function openEditor(value: typeof editor) {
    setEditor(value);
    window.scrollTo({ top: 0 });
  }
  if (DEMO_MODE) return <p>请在本机管理端使用买家消息。</p>;
  return (
    <main className="buyer-messages">
      <div className="page-title-row">
        <div><p className="eyebrow">客户运营</p><h2>买家消息</h2>
          <p>请在本机浏览器登录与 GMV 同名的店铺，使用中文后台并连接 OpenCLI。执行中请勿最小化 Lotmi 窗口或切换店铺。</p>
        </div>
        {!editor && <button className="primary-button" onClick={() => openEditor("new")}><Plus size={16} />新建任务</button>}
      </div>
      {tasks.error && <div role="alert">{tasks.error.message}</div>}
      {tasks.isLoading && <p>正在读取任务…</p>}
      {editor && <TaskEditor editing={editor === "new" ? null : editor} cancel={() => openEditor(null)} onSaved={async id => {
        await client.invalidateQueries({ queryKey: key });
        setSelection(id);
        openEditor(null);
      }} />}
      {!editor && tasks.data && !selected && <section className="bm-card">
        <h3>暂无消息任务</h3><p>点击「新建任务」导入买家名单并编辑消息。</p>
      </section>}
      {!editor && selected &&
        <div className="bm-layout">
          <section className="bm-card bm-list"><h3>消息任务 · {list.length}</h3>
            {list.map(t => <button key={t.id} type="button" aria-pressed={selected.id === t.id} onClick={() => setSelection(t.id)}>
              <strong>{t.name}</strong><span>{t.storeName} · {taskLabel(t)} · {t.total} 人</span>
            </button>)}
          </section>
          <TaskPanel key={selected.id + ":" + selected.revision} task={selected} busy={busy}
            edit={message => openEditor({ task: selected, message })} onRemoved={() => setSelection("")} />
        </div>}
    </main>
  );
}
