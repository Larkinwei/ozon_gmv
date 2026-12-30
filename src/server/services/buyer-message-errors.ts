// 仅保存固定的诊断分类，OpenCLI 的原始错误可能包含页面文本、URL 或脚本参数。
export function buyerMessageIssue(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  const text = code + " " + message;
  const pause = (reason: string) => ({ reason, pause: true });
  const skip = (reason: string) => ({ reason, pause: false });
  if (/平台限制发送|发送过于频繁|操作过于频繁|已达到发送上限|消息发送受限|too many requests/i.test(text)) {
    return pause("平台限制发送，请查看卖家后台提示，解除限制后再继续");
  }
  if (/登录失效|请核对登录状态|login required|session expired/i.test(text)) return pause("登录失效，请重新登录 Lotmi 中文后台");
  if (/店铺不匹配|wrong store|store mismatch/i.test(text)) return pause("店铺不匹配，请切回任务对应的店铺");
  if (/profile_required|multiple browser bridge profiles/i.test(text)) return pause("OpenCLI 连接了多个浏览器配置，请指定正确的配置");
  if (/BROWSER_CONNECT|browser_open_failed|failed to (?:open|launch) browser|extension_not_connected|profile_disconnected|extension (?:is )?not connected|browser (?:is )?(?:unavailable|not running)|无法打开浏览器|Failed to start opencli daemon|ECONNREFUSED.*19825/i.test(text)) {
    return pause("浏览器或 OpenCLI 不可用，请打开 Chrome 并检查扩展连接");
  }
  if (/草稿/.test(text)) return skip("会话存在未发送草稿，请先人工核对草稿");
  if (/tab_gone|target closed|no tab with id|未找到工作标签页|标签页已关闭/i.test(text)) return skip("工作标签页丢失");
  if (/target_navigated|execution context|页面跳转|origin|页面尚未就绪/i.test(text)) return skip("页面跳转或加载中断");
  if (/detached|attach_failed|调试连接/i.test(text)) return skip("标签页调试连接中断");
  if (/timeout|timed out|超时|已过期/i.test(text)) return skip("浏览器操作超时");
  if (/正文或按钮|当前会话|会话已变化|尚未点击/.test(text)) return skip("发送前会话、正文或按钮校验未通过");
  if (/点击后未确认|发送异常/.test(text)) return skip("点击后页面未确认发送成功");
  if (/command_result_unknown|command result is unknown/i.test(text)) return skip("浏览器命令执行结果不明");
  if (/fetch failed|net::ERR_|network error/i.test(text)) return skip("网络请求失败");
  return skip("未识别的页面操作异常");
}

// 仅在确认还没有提交点击时使用。传输失败不能据此判断点击是否发生。
export class BeforeClickError extends Error {
  constructor(readonly original: unknown) {
    super(original instanceof Error ? original.message : String(original));
  }
}
