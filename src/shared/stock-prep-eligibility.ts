interface PostingEntry {
  group: { offerUrl: string | null; skuId: string | null; error: string | null };
  order: { offerId: string; state: string; riskLevel?: string; approved?: boolean; error: string | null };
}

// 人工放行只允许跳过未匹配明细，不能绕过黑名单或重复提交结果不明的商品。
export function postingBlockReason(entries: PostingEntry[]): string | null {
  let hasTarget = false;
  let mappingIssue: string | null = null;
  for (const { group, order } of entries) {
    const prefix = `同一发货单中的货号 ${order.offerId}`;
    if (order.riskLevel === "blacklist") return `${prefix} 命中买家黑名单`;
    if (order.riskLevel === "review" && !order.approved) return `${prefix} 尚未完成人工风险确认`;
    if (order.state === "added") continue;
    if (order.state === "uncertain") return `${prefix} 加购结果待核实`;
    if (order.state === "adding") return `${prefix} 正在加购`;
    if (order.state === "unmatched" || !group.offerUrl || !group.skuId) {
      mappingIssue = `${prefix} ${order.error ?? group.error ?? "没有有效飞书映射"}`;
      if (!order.approved) return mappingIssue;
      continue;
    }
    if (order.state !== "pending" && order.state !== "failed") return `${prefix} 当前不能加购`;
    hasTarget = true;
  }
  return hasTarget ? null : mappingIssue ?? "该发货单所有商品均已标记已加购";
}
