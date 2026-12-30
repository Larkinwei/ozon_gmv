// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { buyerMessages, fetchStores } from "../api";
import BuyerMessagesPage from "./BuyerMessagesPage";

vi.mock("../api", () => ({
  DEMO_MODE: false,
  fetchStores: vi.fn(async () => [{ name: "Mock", id: "1", enabled: true, platform: "ozon" }]),
  buyerMessages: {
    list: vi.fn(), detail: vi.fn(), create: vi.fn(), edit: vi.fn(), remove: vi.fn(), control: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const noTime = { retryable: 0, startedAt: null, checkMs: 0, sendMs: 0 };

it("shows the live total and separates preflight time from the current send", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(buyerMessages.list).mockResolvedValue([{
    id: "task", revision: 1, storeId: "1", name: "回访", storeName: "Mock", status: "running", mode: "send",
    createdAt: Date.now() - 7200000, startedAt: Date.now() - 9000, checkMs: 65000, sendMs: 3585000,
    retryable: 0, pending: 1, total: 11, checked: 0, sending: 10, sent: 0, skipped: 0, timedOut: 0, unknown: 0, duplicates: 0, note: "",
  }]);
  vi.mocked(buyerMessages.detail).mockResolvedValue({ count: 1, message: "测试", items: [] });
  render(<QueryClientProvider client={client}><BuyerMessagesPage /></QueryClientProvider>);
  const timer = await screen.findByRole("timer");
  expect(screen.getByText("发送及核对中 10 / 10")).toBeInTheDocument();
  expect(timer).toHaveTextContent("任务耗时 01:00:59");
  act(() => vi.advanceTimersByTime(1000));
  expect(timer).toHaveTextContent("任务耗时 01:01:00");
  expect(timer).toHaveTextContent("预检 00:01:05");
  expect(timer).toHaveTextContent("发送 00:59:55");
  client.clear();
});

it("previews import, separates check from send and asks for confirmation on resume", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(buyerMessages.list).mockResolvedValueOnce([]).mockResolvedValue([{
    ...noTime, id: "task", revision: 1, storeId: "1", name: "回访", storeName: "Mock", status: "paused", mode: "send",
    createdAt: Date.now(), pending: 1, total: 1, checked: 0, sending: 0, sent: 0, skipped: 0, timedOut: 0, unknown: 0, duplicates: 0, note: "",
  }]);
  vi.mocked(buyerMessages.create).mockResolvedValue({ id: "task" });
  vi.mocked(buyerMessages.detail).mockResolvedValue({ count: 1, message: "Тест ❤️", items: [
    { buyer: "123", posting: "0123-001-1", row: 2, status: "pending", updatedAt: null, note: "" },
  ] });
  vi.mocked(buyerMessages.control).mockResolvedValue({ ok: true });
  render(<QueryClientProvider client={client}><BuyerMessagesPage /></QueryClientProvider>);
  await screen.findByText("暂无消息任务");
  fireEvent.click(screen.getByText("新建任务"));
  await screen.findByText("Mock");
  fireEvent.change(screen.getByLabelText(/目标店铺/), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText(/任务名称/), { target: { value: "回访" } });
  fireEvent.change(screen.getByLabelText(/消息正文/), { target: { value: "Тест ❤️" } });
  fireEvent.change(screen.getByLabelText(/买家名单/), { target: { files: [new File(["mock"], "list.xlsx")] } });
  fireEvent.submit(screen.getByText("导入并预览").closest("form")!);
  await screen.findByText("0123-001-1");
  expect(buyerMessages.control).not.toHaveBeenCalled();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(screen.getByText("继续发送"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Тест ❤️"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("最多可能有 10 条"));
  expect(buyerMessages.control).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("只检查不发送"));
  await waitFor(() => expect(buyerMessages.control).toHaveBeenCalledWith("task", 1, "check"));
  await waitFor(() => expect(screen.getByText("继续发送")).toBeEnabled());
  fireEvent.click(screen.getByText("继续发送"));
  await waitFor(() => expect(buyerMessages.control).toHaveBeenCalledWith("task", 1, "send"));
  client.clear();
});

it("offers a check-only retry after a preflight with timeouts", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(buyerMessages.list).mockResolvedValue([{
    ...noTime, id: "task", revision: 2, storeId: "1", name: "回访", storeName: "Mock", status: "paused", mode: "check",
    createdAt: Date.now(), pending: 0, total: 3, checked: 1, sending: 0, sent: 0, skipped: 2, timedOut: 1, unknown: 0, duplicates: 0, note: "",
  }]);
  vi.mocked(buyerMessages.detail).mockResolvedValue({ count: 3, message: "测试", items: [] });
  vi.mocked(buyerMessages.control).mockResolvedValue({ ok: true });
  render(<QueryClientProvider client={client}><BuyerMessagesPage /></QueryClientProvider>);
  await screen.findByText("测试");
  expect(screen.getByRole("status")).toHaveTextContent("有 1 笔查询超时");
  fireEvent.click(screen.getByRole("button", { name: "复查超时订单（不发送）" }));
  await waitFor(() => expect(buyerMessages.control).toHaveBeenCalledExactlyOnceWith("task", 2, "recheck"));
  client.clear();
});

it("returns from the top of the form, edits without a new file and confirms deletion", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(fetchStores).mockResolvedValue([]);
  const task = {
    ...noTime, id: "task", revision: 1, storeId: "1", name: "回访", storeName: "Mock", status: "draft", mode: "check",
    createdAt: Date.now(), pending: 1, total: 1, checked: 0, sending: 0, sent: 0, skipped: 0, timedOut: 0, unknown: 0, duplicates: 0, note: "",
  } as const;
  vi.mocked(buyerMessages.list).mockResolvedValue([task]);
  vi.mocked(buyerMessages.detail).mockResolvedValue({ count: 1, message: "旧正文", items: [] });
  vi.mocked(buyerMessages.edit).mockResolvedValue({ id: task.id });
  vi.mocked(buyerMessages.remove).mockResolvedValue(undefined);
  render(<QueryClientProvider client={client}><BuyerMessagesPage /></QueryClientProvider>);
  await screen.findByText("旧正文");
  fireEvent.click(screen.getByText("新建任务"));
  fireEvent.click(screen.getByRole("button", { name: "返回消息任务列表" }));
  expect(buyerMessages.create).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText("编辑任务"));
  fireEvent.change(screen.getByLabelText(/消息正文/), { target: { value: "新正文" } });
  vi.mocked(buyerMessages.list).mockResolvedValue([{ ...task, revision: 2 }]);
  vi.mocked(buyerMessages.detail).mockResolvedValue({ count: 1, message: "新正文", items: [] });
  fireEvent.click(screen.getByText("保存修改"));
  await screen.findByText("新正文");
  const form = vi.mocked(buyerMessages.edit).mock.calls[0]![2];
  expect(form.get("message")).toBe("新正文");
  expect(form.has("file")).toBe(false);
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(screen.getByText("删除任务"));
  expect(buyerMessages.remove).not.toHaveBeenCalled();
  vi.mocked(buyerMessages.list).mockResolvedValue([]);
  fireEvent.click(screen.getByText("删除任务"));
  await screen.findByText("暂无消息任务");
  expect(buyerMessages.remove).toHaveBeenCalledWith("task", 2);
  expect(buyerMessages.control).not.toHaveBeenCalled();
  client.clear();
});

it.each(["paused", "completed"] as const)("confirms timeout-only sends separately for a %s task", async status => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(buyerMessages.list).mockResolvedValue([{
    ...noTime, id: "task", revision: 7, storeId: "1", name: "回访", storeName: "Mock", status, mode: "send",
    createdAt: Date.now(), pending: status === "paused" ? 186 : 0, total: 321, checked: 0, sending: 0,
    sent: status === "paused" ? 85 : 271, skipped: 49, timedOut: 42, unknown: 1, duplicates: 0, note: "",
  }]);
  vi.mocked(buyerMessages.detail).mockResolvedValue({ count: 0, message: "重试正文", items: [] });
  vi.mocked(buyerMessages.control).mockResolvedValue({ ok: true });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<QueryClientProvider client={client}><BuyerMessagesPage /></QueryClientProvider>);
  await screen.findByText("重试正文");
  fireEvent.change(screen.getByLabelText("筛选状态"), { target: { value: "timedOut" } });
  await waitFor(() => expect(buyerMessages.detail).toHaveBeenCalledWith("task", 1, "timedOut"));
  const retry = screen.getByRole("button", { name: /批量重试超时订单/ });
  await waitFor(() => expect(retry).toBeEnabled());
  if (status === "paused") {
    fireEvent.click(screen.getByText("继续发送"));
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("最多还会联系 228 位买家。包含 42 笔查询超时订单"));
  } else {
    expect(screen.queryByText("继续发送")).toBeNull();
  }
  fireEvent.click(retry);
  expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("最多还会联系 42 位买家。仅重试"));
  expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("重试正文"));
  expect(buyerMessages.control).not.toHaveBeenCalled();
  confirm.mockReturnValueOnce(true);
  fireEvent.click(retry);
  await waitFor(() => expect(buyerMessages.control).toHaveBeenCalledExactlyOnceWith("task", 7, "retrySend"));
  client.clear();
});

it("separates error retry, read-only verification and diagnostic download after completion", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(buyerMessages.list).mockResolvedValue([{
    ...noTime, id: "task", revision: 3, storeId: "1", name: "回访", storeName: "Mock", status: "completed", mode: "send",
    createdAt: Date.now(), pending: 0, total: 9, checked: 0, sending: 0, sent: 2, skipped: 6, timedOut: 3,
    retryable: 2, unknown: 1, duplicates: 0, note: "",
  }]);
  vi.mocked(buyerMessages.detail).mockResolvedValue({ count: 0, message: "示例正文", items: [] });
  vi.mocked(buyerMessages.control).mockResolvedValue({ ok: true });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<QueryClientProvider client={client}><BuyerMessagesPage /></QueryClientProvider>);
  await screen.findByText("示例正文");
  expect(screen.getByText("导出诊断日志")).toHaveAttribute("href", "/api/buyer-messages/task/diagnostics");
  const retry = screen.getByRole("button", { name: /批量重试异常订单/ });
  fireEvent.click(retry);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("最多还会联系 2 位买家"));
  expect(buyerMessages.control).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(buyerMessages.control).toHaveBeenCalledWith("task", 3, "retryErrors"));
  const verify = screen.getByText("批量核实待核实订单（不发送）");
  await waitFor(() => expect(verify).toBeEnabled());
  fireEvent.click(verify);
  await waitFor(() => expect(buyerMessages.control).toHaveBeenCalledWith("task", 3, "verifyUnknown"));
  expect(confirm).toHaveBeenCalledTimes(2);
  client.clear();
});
