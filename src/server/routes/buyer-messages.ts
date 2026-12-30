import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { buyerMessageActions } from "../../shared/buyer-messages";
import type { StoresRepository } from "../db/stores-repository";
import { requireSession } from "../security/session";
import { readRecipients } from "../services/buyer-message-import";
import type { BuyerMessageService } from "../services/buyer-message-service";

const base = "/api/buyer-messages";
const params = z.object({ id: z.uuid() });
const fields = z.object({
  storeId: z.uuid(),
  name: z.string().trim().min(1).max(100),
  message: z.string().trim().min(1).max(3000).refine(value => !value.includes("\0")),
});

export function registerBuyerMessageRoutes(app: FastifyInstance, service: BuyerMessageService, stores: StoresRepository, version: string) {
  const auth = { preHandler: requireSession };
  const stale = { message: "任务已修改或删除，请刷新页面重新核对" };
  function current(request: FastifyRequest, id: string) {
    const { revision } = z.object({ revision: z.coerce.number().int().positive() }).parse(request.query);
    return service.current(id, revision);
  }
  app.get(base, auth, async () => service.list());
  app.get(base + "/:id/diagnostics", auth, async (request, reply) => {
    const { id } = params.parse(request.params);
    const report = service.diagnostics(id);
    if (!report) return reply.code(404).send({ message: "任务不存在" });
    return reply.header("Cache-Control", "no-store")
      .header("Content-Disposition", `attachment; filename="GMV-buyer-diagnostics-${Date.now()}.json"`)
      .send({ version, ...report });
  });
  app.get(base + "/:id", auth, async (request, reply) => {
    const { id } = params.parse(request.params);
    const query = z.object({
      page: z.coerce.number().int().min(1).max(500),
      filter: z.enum(["", "pending", "checked", "sent", "sending", "skipped", "unknown", "unmatched", "timedOut", "retryable"]),
    }).parse(request.query);
    return service.detail(id, query.page, query.filter) ?? reply.code(404).send({ message: "任务不存在" });
  });
  async function save(request: FastifyRequest, reply: FastifyReply) {
    const id = request.method === "PATCH" ? params.parse(request.params).id : undefined;
    const input: Record<string, unknown> = {};
    let file: Buffer | undefined;
    for await (const part of request.parts({ limits: { files: 1, fields: 3, fileSize: 10 * 1024 * 1024 } })) {
      if (part.type === "file") {
        if (!/\.xlsx$/i.test(part.filename)) return reply.code(400).send({ message: "请上传 .xlsx 工作簿" });
        file = await part.toBuffer();
      } else input[part.fieldname] = part.value;
    }
    const { name, message } = fields.omit({ storeId: true }).parse(input);
    const body = message.replace(/\r\n?/g, "\n");
    let list;
    try {
      if (file) list = await readRecipients(file);
    } catch (error) {
      return reply.code(400).send({ message: error instanceof Error ? error.message : "导入失败" });
    }
    if (id) {
      if (!current(request, id)) return reply.code(409).send(stale);
      try {
        return service.edit(id, name, body, list);
      } catch (error) {
        return reply.code(409).send({ message: error instanceof Error ? error.message : "编辑失败" });
      }
    }
    if (!list) return reply.code(400).send({ message: "请上传名单" });
    const store = await stores.findById(fields.shape.storeId.parse(input.storeId));
    if (!store?.enabled || store.platform !== "ozon") return reply.code(400).send({ message: "请选择已启用的 Ozon 店铺" });
    return service.create({ name, message: body, storeId: store.id, storeName: store.name, ...list });
  }
  app.post(base, auth, save);
  app.patch(base + "/:id", auth, save);
  app.delete(base + "/:id", auth, async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!current(request, id)) return reply.code(409).send(stale);
    try {
      service.remove(id);
      return reply.code(204).send();
    } catch {
      return reply.code(409).send({ message: "删除失败，请确认任务已暂停" });
    }
  });
  app.post(base + "/:id/skip", auth, async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!current(request, id)) return reply.code(409).send(stale);
    const { row } = z.object({ row: z.number().int().positive() }).parse(request.body);
    try {
      service.skip(id, row);
      return { ok: true };
    } catch {
      return reply.code(409).send({ message: "当前记录不可跳过，请先暂停任务并刷新进度" });
    }
  });
  app.post(base + "/:id", auth, async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!current(request, id)) return reply.code(409).send(stale);
    const { action } = z.object({ action: z.enum(buyerMessageActions) }).parse(request.body);
    try {
      service.control(id, action);
      return { ok: true };
    } catch (error) {
      return reply.code(409).send({ message: error instanceof Error ? error.message : "任务状态已变化" });
    }
  });
}
