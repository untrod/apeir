import type { RuntimeEventEnvelope } from "../store";

export function mergeRecentActivity(current: RuntimeEventEnvelope[], incoming: RuntimeEventEnvelope[]): RuntimeEventEnvelope[] {
  const events = new Map(current.map(event => [event.event_id, event]));
  for (const event of incoming) if (!events.has(event.event_id)) events.set(event.event_id, event);
  return [...events.values()].sort((a, b) => a.sequence - b.sequence).slice(-80);
}

export interface ActivityEvent {
  event_type?: string;
  payload?: Record<string, unknown>;
}

export interface RuntimeActivitySummary {
  current: string;
  recent: string[];
  iteration: number;
  completedTools: number;
  failedTools: number;
  unknownTools: number;
  artifacts: number;
  tokens: number | null;
}

type ActivityLocale = "en" | "zh";

const textField = (value: unknown) => typeof value === "string" ? value.slice(0, 240) : "";
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function runtimeActivityLabel(event: ActivityEvent, locale: ActivityLocale = "en"): string {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const payload = event.payload || {};
  const tool = textField(payload.tool) || t("Tool", "工具");
  const model = textField(payload.model_id) || t("Model", "模型");
  const iteration = typeof payload.iteration === "number" && payload.iteration > 0 ? payload.iteration : null;
  const turn = iteration ? t(` · iteration ${iteration}`, ` · 第 ${iteration} 轮`) : "";
  const path = textField(payload.path);
  const started = (name: string) => t(`Calling ${name}`, `开始调用 ${name}`);
  const result = () => {
    if (tool === "run_project_tests" && payload.test_outcome === "FAIL") {
      return t("Project tests failed · reviewing the failure", "项目测试失败 · 正在分析失败原因");
    }
    const skill = textField(payload.skill_id);
    if (payload.ok === true && tool === "skill_load" && skill) {
      return t(`Loaded skill ${skill}`, `已载入技能 ${skill}`);
    }
    if (payload.ok === true && tool === "read_file" && path) {
      const start = payload.start_line, end = payload.end_line;
      const range = typeof start === "number" && typeof end === "number" && start > 0 && end >= start
        ? t(` · lines ${start}–${end}`, ` · 第 ${start}–${end} 行`) : "";
      return t(`Read ${path}`, `已读取 ${path}`) + range;
    }
    if (textField(payload.approval_request_id)) return t(`${tool} needs approval`, `${tool} 等待审批`);
    return tool + " " + (payload.ok === true ? t("completed", "已完成") : payload.ok === false ? t("failed", "失败") : "UNKNOWN");
  };
  switch (event.event_type) {
    case "runtime.request.received":
    case "work.received": return t("Request received", "收到任务");
    case "run.started": return t("Execution started", "开始执行");
    case "work.analysis": return t("Checking task requirements", "正在核对任务要求");
    case "intent.resolved": return t("Understood the request", "已识别任务意图");
    case "work.plan.created":
    case "plan.created": return t("Plan ready", "计划已就绪");
    case "work.plan.updated": return t("Plan updated", "已更新计划");
    case "collaboration.started": return t("Coordinating workers", "正在协调执行分支");
    case "manager.completed": return t("Delivery requirements prepared", "已整理交付要求");
    case "model.lane.started": return t("Worker started", "执行分支已启动");
    case "model.lane.completed": return t("Worker finished", "执行分支已结束");
    case "model.invocation.started": {
      const selected = textField(payload.requested_model_id);
      const input = record(payload.input_manifest);
      const messages = typeof input.message_count === "number" && Number.isSafeInteger(input.message_count) && input.message_count > 0
        ? t(` · ${input.message_count} input messages`, ` · ${input.message_count} 条输入消息`) : "";
      return (selected ? t(`Started request to ${selected}`, `开始请求 ${selected}`) : t("Started model request", "开始请求模型")) + turn + messages;
    }
    case "model.invocation.dispatched": {
      const provider = textField(payload.provider_id);
      const identity = provider && !model.startsWith(provider + "/") ? provider + " / " + model : model;
      return t(`Dispatched to ${identity}`, `已发起 ${identity} 调用`) + turn;
    }
    case "model.invocation.completed": return model + turn + t(" completed", " 已返回");
    case "model.invocation.failed": return model + turn + t(" failed", " 调用失败");
    case "context.input.dispatched": return t("Selected context dispatched", "选定上下文已发出");
    case "context.input.rejected": return t("Selected context blocked", "选定上下文被拦截");
    case "context.loaded": {
      const count = payload.item_count;
      if (payload.status === "budget_exceeded") return t("Context exceeds the input budget", "上下文超出输入预算");
      return payload.delivery_status === "loaded" && typeof count === "number" && Number.isSafeInteger(count) && count > 0
        ? t(`Prepared ${count} context items`, `已准备 ${count} 项上下文`) : "";
    }
    case "tool.started": return started(tool);
    case "work.action.dispatched": return started(textField(record(payload.action).tool) || tool);
    case "tool.completed":
    case "work.observing": return result();
    case "work.evidence.reused": return t("Reused an earlier file read", "复用此前的文件读取记录") + (path ? ` · ${path}` : "");
    case "artifact.created": return t("Created ", "已生成 ") + (path || textField(payload.artifact_id) || t("artifact", "产物"));
    case "work.verifying":
    case "review.started": return t("Checking the result", "正在核验结果");
    case "review.completed": return payload.approved === false ? t("Review found gaps", "核查发现遗漏") : t("Review completed", "核查已结束");
    case "verification.completed": return payload.accepted === true ? t("Response checks passed", "响应检查通过") : payload.accepted === false ? t("Response needs review", "响应需检查") : t("Verification UNKNOWN", "核验结果未知");
    case "work.waiting_approval":
    case "run.waiting_approval":
    case "approval.required":
    case "approval.requested": return t("Waiting for approval", "等你审批");
    case "work.approval.granted": return t("Approval granted", "审批已通过");
    case "work.waiting_user": return t("Waiting for your input", "等你补充信息");
    case "run.paused": return t("Work paused", "任务已暂停");
    case "work.resumed": return t("Original work resumed", "已恢复原任务");
    case "work.proposal.reconciled": return record(payload.verification).verdict === "MATCH" ? t("Reviewed changes matched the files", "文件与已审查的修改一致") : t("Original proposal checked", "已核对原提案");
    case "work.test.reconciled": return t("Recovered the original failed test result", "已恢复原始测试失败记录");
    case "work.model.invalid": return t("Model response needs review · task paused", "模型响应需检查 · 任务已暂停");
    case "work.recovery.required": return t("Outcome uncertain · review original work", "结果不确定 · 请核对原任务");
    case "work.blocked": return t("Work blocked", "任务受阻");
    case "work.completed": return t("Work completed", "任务已完成");
    case "run.completed": return payload.status === "confirmation_required" ? t("Waiting for confirmation", "等你确认") : t("Run completed", "运行结束");
    case "run.failed":
      if (payload.status === "ask_approval") return t("Approval required", "需要审批");
      if (payload.status === "deny") return t("Execution denied", "执行未获授权");
      return t("Run failed", "运行失败");
    case "run.cancelled": return t("Run cancelled", "运行已取消");
    default: return "";
  }
}

export function summarizeRuntimeActivity(events: ActivityEvent[], locale: ActivityLocale = "en"): RuntimeActivitySummary {
  const labels = events.map(event => runtimeActivityLabel(event, locale)).filter(Boolean);
  const recent = labels.filter((label, index) => label !== labels[index - 1]).slice(-6);
  let iteration = 0;
  let completedTools = 0;
  let failedTools = 0;
  let unknownTools = 0;
  let artifacts = 0;
  let tokens = 0;
  let measuredInvocations = 0;
  let unknownUsage = false;
  for (const event of events) {
    const payload = event.payload || {};
    if (typeof payload.iteration === "number" && Number.isSafeInteger(payload.iteration)) iteration = Math.max(iteration, payload.iteration);
    if (event.event_type === "tool.completed" || event.event_type === "work.observing") {
      if (payload.approval_request_id) continue;
      if (payload.ok === true) completedTools += 1;
      else if (payload.ok === false) failedTools += 1;
      else unknownTools += 1;
    }
    if (event.event_type === "artifact.created") artifacts += 1;
    const usage = payload.usage;
    if (["model.invocation.completed", "model.invocation.failed"].includes(String(event.event_type))) {
      measuredInvocations += 1;
      const values = usage && typeof usage === "object" ? usage as Record<string, unknown> : {};
      const value = values.total_tokens ?? values.total;
      const measurements = values.counter_measurements as Record<string, unknown> | undefined;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || measurements?.total_tokens === "unknown") unknownUsage = true;
      else tokens += value;
    }
  }
  return {
    current: recent[recent.length - 1] || "",
    recent,
    iteration,
    completedTools,
    failedTools,
    unknownTools,
    artifacts,
    tokens: measuredInvocations > 0 && !unknownUsage ? tokens : null,
  };
}
