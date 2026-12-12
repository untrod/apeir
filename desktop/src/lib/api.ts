/**
 * Nous Desktop API Bridge
 *
 * Thin TypeScript wrapper over the Nous Runtime HTTP API.
 * All state lives in the Runtime — this is a control surface.
 *
 * Base URL: http://localhost:8770 (configurable)
 */

import type { Conversation, Message, Node, Task, TaskStatus, UsageAccountingSummary } from "../store/types";
import { isUsageAccountingSummary } from "./usageAccounting";

export interface RuntimeConfig {
  url: string;
  token: string;
}

export function describeRuntimeFailure(message: string, locale: "en" | "zh" = "en"): string {
  const value = message.trim();
  if (/known model pricing is required|model pricing is required/i.test(value)) {
    return locale === "zh"
      ? "当前模型缺少预算所需的定价。请在 Runtime 主机为该服务商和模型配置已核实的费率（APEIR_MODEL_PRICING_FILE），然后重启 Runtime。再次请求前请查看原执行记录。"
      : "This model needs pricing to use the active budget. Set reviewed rates for this Provider and model on the Runtime host (APEIR_MODEL_PRICING_FILE), then restart Runtime. Check the original activity before sending again.";
  }
  if (/HTTP 401|Unauthorized/i.test(value)) {
    return locale === "zh" ? "服务商认证失败。请在设置中更新凭据。" : "Provider authentication failed. Update the Provider credential in Settings, then retry.";
  }
  if (/HTTP 402|Payment Required/i.test(value)) {
    return locale === "zh" ? "服务商账户余额不足。请充值或选择其他服务商的模型。" : "The Provider rejected the request because the account has insufficient balance. Recharge this Provider account or select a model backed by a different Provider, then retry.";
  }
  if (/no model route satisfies hard constraints|no configured model can satisfy/i.test(value)) {
    return locale === "zh" ? "当前没有可用的模型。请在模型设置中连接或启用兼容模型。" : "No configured model can satisfy this request. Enable a compatible model in Models or Settings.";
  }
  if (/all safe model routes failed/i.test(value)) {
    return locale === "zh" ? `所有可用模型均调用失败。 ${value}` : `All eligible model routes failed. ${value}`;
  }
  return value || (locale === "zh" ? "运行失败。" : "Runtime execution failed.");
}

// API Response Types

export interface ApiEnvelope<T = unknown> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string; details?: Record<string, unknown> };
}

export interface RuntimeStatus {
  version: string;
  running: boolean;
  providers: number;
  capabilities: number;
  capability_availability?: { registered: number; available: number; unavailable: number };
  packs: number;
  devices: number;
  events: number;
  jobs_pending: number;
  demo_mode?: boolean;
  kernel?: {
    configured: boolean;
    connected: boolean;
    ready: boolean;
    state: string;
    runtime_version: string;
    journal_sequence: number;
    active_operations: number;
    error?: string;
  };
  execution_authorities?: {
    model_inference: string;
    local_effects: string;
  };
}

export interface CheckpointSummary {
  checkpoint_id: string;
  task_id: string;
  timestamp: string;
  kind: string;
  run_id: string;
  agent_id: string;
}

export interface CheckpointDiagnostics {
  status: "healthy" | "degraded" | "empty" | "unavailable";
  reason: string;
  workspace_available: boolean;
  database: {
    filename: string;
    exists: boolean;
    size_bytes: number;
  };
  integrity: {
    quick_check: "ok" | "failed" | "not_run";
    messages: string[];
    total: number;
    valid: number;
    invalid: number;
  };
  tasks: number;
  latest: CheckpointSummary[];
  invalid: {
    checkpoint_id: string;
    task_id: string;
    timestamp: string;
    reason: string;
  }[];
  retention: {
    policy: "keep_latest_per_task";
    keep_latest_per_task: number;
    candidate_count: number;
    protected_count: number;
    invalid_excluded: number;
    plan_digest: string;
    requires_governed_apply: boolean;
  };
}

export interface ModelView {
  id: string;
  model_id: string;
  provider_model?: string | null;
  display_name: string;
  provider_id: string;
  provider_kind?: "openai" | "anthropic" | "local" | "custom";
  endpoint_type?: string;
  state: string;
  health: string;
  capabilities: string[];
  capability_scores?: Record<string, number>;
  evaluation?: { overall_score?: number; error_rate?: number } | null;
  location?: string;
  recoverable: boolean;
  avg_latency_ms?: number | null;
  cost_per_1k_tokens_usd?: number | null;
  token_limit?: number | null;
}

export interface TaskView {
  task_id: string;
  name: string;
  status: string;
  priority: string;
  model_id: string;
  duration: number | null;
  created_at: string;
}

export interface DeviceView {
  device_id: string;
  name: string;
  type: string;
  status: string;
  hardware?: string;
  lifecycle?: string;
  node_id?: string;
  liveness_status?: "UNKNOWN";
  address?: string;
  capabilities?: string[];
}

export interface AutomationView {
  id: string;
  name: string;
  trigger: string;
  schedule?: string;
  due_at?: string;
  cron?: string;
  timezone?: "UTC";
  version?: string;
  action: string;
  enabled: boolean;
  created_at: string;
  adapter?: string;
  qualification?: string;
  simulated?: boolean;
  execution_scope?: string;
  kernel_traversed?: boolean;
  workflow_id?: string;
  definition_digest?: string;
}

export type AutomationCreateRequest = {
  name: string;
  trigger: "manual" | "schedule" | "cron";
  due_at?: string;
  cron?: string;
} & ({
  adapter: "simulated-reality";
  firmware_version: string;
} | {
  adapter: "workflow";
  workflow_id: string;
  version: string;
  inputs: Record<string, unknown>;
});
/** Compatibility configuration only: free-text records remain UNQUALIFIED. */
export interface LegacyAutomationCreateRequest {
  name: string;
  trigger: string;
  schedule?: string;
  action: string;
}
export interface AutomationRun {
  automation_id: string;
  run_id: string;
  state: string;
  trigger_key?: string;
  cancellation_requested: boolean;
  reconciliation_required: boolean;
  outputs: Record<string, { approval_request_id?: string; work_id?: string }>;
  works: Record<string, unknown>[];
  simulated: boolean;
  execution_scope: string;
  kernel_traversed: boolean;
  adapter?: string;
  qualification?: string;
}
export interface AutomationHistory {
  automation_id: string;
  history: AutomationRun[];
  total: number;
}

export interface KnowledgeItem {
  id: string;
  title: string;
  category: string;
  format: string;
  summary: string;
  created_at: string;
}

export interface PermissionView {
  id: string;
  name: string;
  description: string;
  granted: boolean | null;
  evaluation_state?: "UNKNOWN";
  risk: string;
}

export interface DashboardData {
  runtime: { version: string; running: boolean; demo_mode: boolean; kernel?: RuntimeStatus["kernel"] };
  models: { total: number; healthy: number };
  tasks: { total: number; running: number };
  devices: { total: number; online: number };
  memory: { used_pct: number; rss_mb: number; total_gb: number };
  providers: number;
  capabilities: number;
  events_total: number;
  jobs_pending: number;
}

// Config

let config: RuntimeConfig = { url: "http://localhost:8770", token: "" };
let configurationVersion = 0;
const configurationListeners = new Set<() => void>();

export function setConfig(value: RuntimeConfig) {
  const previous = getConfig();
  config = value;
  sessionStorage.setItem("nous_server_url", value.url);
  sessionStorage.setItem("nous_server_token", value.token);
  if (previous.url !== value.url || previous.token !== value.token) {
    configurationVersion++;
    for (const listener of configurationListeners) listener();
  }
}

export const getRuntimeConfigVersion = () => configurationVersion;
export function subscribeRuntimeConfig(listener: () => void): () => void {
  configurationListeners.add(listener);
  return () => { configurationListeners.delete(listener); };
}

export function getConfig(): RuntimeConfig {
  return {
    url: sessionStorage.getItem("nous_server_url") || config.url,
    token: sessionStorage.getItem("nous_server_token") || config.token,
  };
}

// Core API Client

export class ApiError extends Error {
  code: string;
  details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.details = details;
  }
}

export async function api<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const current = captureRuntimeConnection();
  const { url, token } = getConfig();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };

  const response = await fetch(`${url}${path}`, { credentials: "include", ...options, headers });
  try {
    current();
    const envelope = (await response.json()) as ApiEnvelope<T>;
    current();
    if (!response.ok || !envelope.ok) {
      throw new ApiError(
        envelope.error?.code || `HTTP_${response.status}`,
        envelope.error?.message || `Request failed with status ${response.status}`,
        envelope.error?.details,
      );
    }
    return envelope.data as T;
  } catch (error) {
    if (!response.bodyUsed && response.body) {
      // Dispose only this response; cancellation does not prove an effect stopped.
      void response.body.cancel().catch(() => {});
    }
    current();
    throw error;
  }
}

async function apiSafe<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: string | null }> {
  try {
    const data = await api<T>(path, options);
    return { data, error: null };
  } catch (e) {
    return { data: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function testConnection(): Promise<boolean> {
  const { error } = await apiSafe("/api/v1/status");
  return error === null;
}

// Named API Functions

// Dashboard
export const fetchDashboard = () => api<DashboardData>("/api/v1/dashboard");
export const fetchStatus = () => api<RuntimeStatus>("/api/v1/status");
export async function fetchUsageSummary(day?: string, options: RequestInit = {}): Promise<UsageAccountingSummary> {
  const version = getRuntimeConfigVersion();
  const controller = getConfig().url;
  const result = await api<unknown>(`/api/v1/usage${day ? `?day=${encodeURIComponent(day)}` : ""}`, options);
  if (getConfig().url !== controller || getRuntimeConfigVersion() !== version) {
    throw new Error("Controller connection changed; reload usage accounting.");
  }
  if (!isUsageAccountingSummary(result)) throw new Error("Usage accounting has an unsupported or incomplete response.");
  return result;
}
export const fetchMemory = () => api<{ used_pct: number; rss_mb: number; total_gb: number }>("/api/v1/runtime/memory");

export interface MemorySuggestion {
  title: string;
  content: string;
}

export function savedMemoryRequest<T>(action?: Record<string, unknown>) {
  return api<T>("/api/v1/memory", action
    ? { credentials: "omit", method: "POST", body: JSON.stringify(action) }
    : { credentials: "omit" });
}

// Chat / Runtime
export const fetchConversations = () =>
  api<{ conversations: Conversation[] }>("/api/v1/conversations", { credentials: "omit" });

export const fetchConversation = (conversationId: string, beforeSequence?: number) =>
  api<Conversation & { messages: Message[]; next_before_sequence?: number | null }>(
    `/api/v1/conversations/${encodeURIComponent(conversationId)}${beforeSequence ? `?before_sequence=${beforeSequence}` : ""}`,
    { credentials: "omit" },
  );

type ChatResult = {
  conversation_id: string;
  message: string;
  status: string;
  trace_id?: string;
  run_id?: string;
  model_id?: string;
  provider_id?: string;
  task_promoted?: boolean;
  result?: { proposal_id?: string; approval_request_id?: string };
  data?: { result?: { proposal_id?: string; approval_request_id?: string }; memory_suggestion?: MemorySuggestion };
};

export async function fetchOriginalChat(requestId: string, signal?: AbortSignal) {
  const response = await api<ChatResult>(`/api/v1/chat/requests/${encodeURIComponent(requestId)}`, { credentials: "omit", signal });
  if (response.data?.result) response.result = response.data.result;
  return response;
}

export const runPrompt = async (
  text: string,
  modelId?: string,
  conversationId?: string,
  agentMode: "agent" | "read_only" | "chat" = "agent",
  signal?: AbortSignal,
  requestId?: string,
  workspaceFileRefs?: readonly { path: string; sha256: string }[],
  temporaryMemory = false,
) => {
  const response = await api<ChatResult>(
    "/api/v1/chat",
    {
      credentials: "omit",
      method: "POST",
      signal,
      body: JSON.stringify({
        text,
        model_id: modelId,
        conversation_id: conversationId,
        workspace_id: "default",
        agent_mode: agentMode,
        request_id: requestId,
        workspace_file_refs: workspaceFileRefs,
        ...(temporaryMemory ? { temporary_memory: true } : {}),
      }),
    },
  );
  // Chat wraps the original Runtime response in data; this grants no authority.
  if (response.data?.result) response.result = response.data.result;
  return response;
};

// Models
export async function fetchModels() {
  const current = captureRuntimeConnection();
  type Snapshot = {
    models: (Omit<ModelView, "id"> & { id?: string })[];
    summary?: { total: number; enabled: number; healthy: number; recoverable_operations: number };
    total_count?: number;
    available_count?: number;
    pagination?: { page: number; page_size: number; total: number; total_pages: number; has_next: boolean };
  };
  const models: ModelView[] = [];
  const identities = new Set<string>();
  let first: Snapshot | undefined;
  let pageSize = 500;
  for (let page = 1; page <= 20; page++) {
    current();
    const snapshot = await api<Snapshot>(`/api/v1/models?page=${page}&page_size=${pageSize}`);
    current();
    const invalid = () => new ApiError("MODEL_SNAPSHOT_INVALID", "Model list changed or exceeds the bounded snapshot; refresh before choosing a model");
    if (!Array.isArray(snapshot.models) || models.length + snapshot.models.length > 10_000) throw invalid();
    const paging = snapshot.pagination;
    if (paging) {
      if (![paging.page, paging.page_size, paging.total, paging.total_pages].every(Number.isSafeInteger)
        || paging.page !== page || paging.page_size < 1 || paging.page_size > 500
        || paging.total < 0 || paging.total > 10_000 || paging.total_pages > 20
        || paging.total_pages !== Math.max(1, Math.ceil(paging.total / paging.page_size))
        || paging.has_next !== (page < paging.total_pages)
        || snapshot.models.length !== Math.min(paging.page_size, Math.max(0, paging.total - (page - 1) * paging.page_size))
        || (first && (first.pagination?.total !== paging.total || first.pagination?.page_size !== paging.page_size))) throw invalid();
      pageSize = paging.page_size;
    } else if (page !== 1 || (snapshot.total_count !== undefined && snapshot.total_count !== snapshot.models.length)) {
      throw invalid();
    }
    first ??= snapshot;
    for (const model of snapshot.models) {
      if (!model || typeof model.model_id !== "string" || !model.model_id.trim()
        || (model.id !== undefined && model.id !== model.model_id)) {
        throw new ApiError("MODEL_IDENTITY_INVALID", "Model Center identity is unavailable or inconsistent");
      }
      if (identities.has(model.model_id)) throw invalid();
      identities.add(model.model_id);
      // Compatibility with older DTOs; no new model identity is minted.
      models.push({ ...model, id: model.model_id });
    }
    if (!paging?.has_next) {
      current();
      // This is a live multi-page projection, not an atomic registry snapshot
      // or permission. The Gateway rechecks eligibility before dispatch.
      return { ...first, models };
    }
  }
  throw new ApiError("MODEL_SNAPSHOT_INVALID", "Model list exceeds the bounded snapshot");
}

export const modelAction = (action: string, modelId: string) =>
  api("/api/v1/models/action", {
    method: "POST",
    body: JSON.stringify({ action, model_id: modelId }),
  });

export interface ModelTestResult {
  model_id: string;
  selected_model_id: string;
  instance_id: string;
  request_id: string;
  response_id: string;
  healthy: boolean;
  latency_ms: number;
  response_preview?: string;
  finish_reason?: string;
  tokens_used?: number | null;
  usage?: Record<string, number | null>;
  cost_usd?: number | null;
  cost_measurement?: string;
  execution?: {
    path?: string;
    operation_id?: string;
    workload_id?: string;
    backend?: string;
  };
  error_code?: string;
  error?: string;
}

export const testModel = (modelId: string) =>
  api<ModelTestResult>("/api/v1/models/test", {
    method: "POST",
    body: JSON.stringify({ model_id: modelId }),
  });


// Tasks
/** Adapt both original Runtime tasks and complete Work projections at the HTTP boundary. */
export function taskEntity(value: unknown): Task {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError("TASK_SNAPSHOT_INVALID", "Invalid task record");
  const row = value as Record<string, unknown>;
  const id = row.id ?? row.task_id;
  if (typeof id !== "string" || !id.trim() || (row.id !== undefined && row.task_id !== undefined && row.id !== row.task_id)) throw new ApiError("TASK_SNAPSHOT_INVALID", "Missing or conflicting original task identity");
  const statuses: TaskStatus[] = ["created", "queued", "planned", "planning", "waiting", "awaiting_approval", "dispatching", "running", "waiting_for_model", "waiting_for_node", "waiting_user", "paused", "blocked", "recovering", "verifying", "completed", "completed_with_warnings", "failed", "failed_verification", "cancelled", "unknown"];
  const status = typeof row.status === "string" ? row.status.toLowerCase() : "unknown";
  const priority = String(row.priority ?? "normal").toLowerCase();
  const progress = row.progress_pct;
  const progressReported = row.progress_reported !== false && typeof progress === "number" && Number.isFinite(progress) && progress >= 0 && progress <= 100;
  const steps = Array.isArray(row.steps) ? row.steps : [];
  if (steps.some(step => !step || typeof step.step_id !== "string" || typeof step.name !== "string" || typeof step.status !== "string")) throw new ApiError("TASK_SNAPSHOT_INVALID", "Invalid task step projection");
  return {
    ...row as unknown as Task,
    id, name: typeof row.name === "string" && row.name ? row.name : typeof row.title === "string" ? row.title : id,
    status: statuses.includes(status as TaskStatus) ? status as TaskStatus : "unknown",
    priority: ["low", "normal", "high", "critical"].includes(priority) ? priority as Task["priority"] : "normal",
    steps, steps_reported: row.steps_reported !== false && Array.isArray(row.steps), progress_pct: progressReported ? progress as number : 0, progress_reported: progressReported,
    recoverable: row.recoverable === true, cancellation_requested: row.cancellation_requested === true,
    created_at: typeof row.created_at === "string" ? row.created_at : "",
    updated_at: typeof row.updated_at === "string" ? row.updated_at : typeof row.created_at === "string" ? row.created_at : "",
    schema_version: typeof row.schema_version === "string" ? row.schema_version : "1.0.0",
  };
}
export const fetchTasks = async (state?: string, limit = 50) => {
  const params = new URLSearchParams();
  if (state) params.set("state", state);
  params.set("limit", String(limit));
  const snapshot = await api<{ tasks: unknown[]; total: number; running: number }>(`/api/v1/tasks?${params}`);
  if (!Array.isArray(snapshot.tasks)) throw new ApiError("TASK_SNAPSHOT_INVALID", "Task list is unavailable");
  const tasks = snapshot.tasks.map(taskEntity);
  if (new Set(tasks.map(task => task.id)).size !== tasks.length) throw new ApiError("TASK_SNAPSHOT_INVALID", "Duplicate original task identities");
  return { ...snapshot, tasks };
};

export const taskAction = (action: string, taskId: string) =>
  // Execution requests keep the service identity; a human reviews their
  // bound approval separately, as with workspace proposals.
  api("/api/v1/tasks/action", { credentials: "omit", method: "POST", body: JSON.stringify({ action, task_id: taskId }) });

export const submitWork = (data: {
  objective: string;
  completion_criteria?: string[];
  constraints?: Record<string, unknown>;
  preferred_model?: string;
  read_only?: boolean;
  max_iterations?: number;
  conversation_id?: string;
  idempotency_key?: string;
}) => api<{ work: { run_id: string }; supervisor: unknown }>("/api/v1/work", { credentials: "omit", method: "POST", body: JSON.stringify(data) });

export const inspectWork = (runId: string) =>
  api<{ work: Record<string, unknown> }>(`/api/v1/work/${encodeURIComponent(runId)}`, { credentials: "omit" });

export const fetchArtifact = (artifactId: string) =>
  api<Record<string, unknown>>(`/api/v1/artifacts?${new URLSearchParams({ artifact_id: artifactId })}`);

export const fetchTaskVerification = (taskId: string) =>
  api<Record<string, unknown>>(`/api/v1/tasks/${encodeURIComponent(taskId)}/verification`);

export const fetchTaskTimeline = (taskId: string) =>
  api<Record<string, unknown>>(`/api/v1/tasks/timeline?${new URLSearchParams({ task_id: taskId })}`);

// Devices
export const fetchDevices = () =>
  api<{ devices: DeviceView[]; total: number; online: number; liveness_status: "UNKNOWN"; source: "reality.device_registry" }>("/api/v1/devices");

export const scanDevices = () =>
  api<{ discovered: DeviceView[]; timestamp: number; status: "UNAVAILABLE"; scan_performed: false; reason: string }>("/api/v1/devices/scan", { method: "POST" });

// Capture the existing connection epoch as well as URL/token: A→B→A is stale.
export function captureRuntimeConnection() {
  const captured = getConfig();
  const version = getRuntimeConfigVersion();
  return () => {
    const current = getConfig();
    if (current.url !== captured.url || current.token !== captured.token || getRuntimeConfigVersion() !== version) {
      throw new ApiError("NOUS_CONTROLLER_CHANGED", "Controller changed; review the original request again");
    }
  };
}

export async function humanMutation<T = unknown>(path: string, body: Record<string, unknown>, guard: () => void = () => {}, method: "POST" | "PATCH" | "DELETE" = "POST") {
  const current = captureRuntimeConnection();
  const check = () => { current(); guard(); };
  check();
  // Serialize once; the exact body used to issue the nonce is the mutation body.
  const serialized = JSON.stringify(body);
  const { nonce } = await api<{ nonce: string }>("/api/v1/control/human/nonce", {
    method: "POST", body: JSON.stringify({ method, path, body: JSON.parse(serialized) }),
  });
  check();
  if (typeof nonce !== "string" || !nonce) throw new ApiError("NOUS_HUMAN_APPROVAL_REQUIRED", "Trusted human approval nonce is unavailable");
  const result = await api<T>(path, { method, body: serialized, headers: { "X-Control-Nonce": nonce } });
  check();
  return result;
}

/** Same service/human surface, with no automatic replay of a mutation. */
export async function governedStudioMutation<T>(path: string, body: Record<string, unknown>, guard: () => void = () => {}, method: "POST" | "PATCH" | "DELETE" = "POST") {
  const current = captureRuntimeConnection(); current(); guard();
  let human = false;
  try { await api("/api/v1/control/human/session"); human = true; }
  catch (error) {
    if (!(error instanceof ApiError) || !["NOUS_FORBIDDEN", "NOUS_UNAUTHENTICATED"].includes(error.code)) throw error;
  }
  current(); guard();
  const result = human
    ? await humanMutation<T>(path, body, guard, method)
    : await api<T>(path, { method, body: JSON.stringify(body) });
  current(); guard(); return result;
}

// Automations: management proposes intent; it supplies no execution authority.
export async function fetchAutomations(guard: () => void = () => {}) {
  const current = captureRuntimeConnection();
  const result = await api<{ automations: AutomationView[]; total: number }>("/api/v1/automations");
  current(); guard();
  return result;
}
export const addAutomation = (data: AutomationCreateRequest | LegacyAutomationCreateRequest, guard?: () => void) =>
  humanMutation<AutomationView>("/api/v1/automations/add", { ...data }, guard);

export const automationAction = (action: string, automationId: string, original: { trigger_key?: string; run_id?: string } = {}, guard?: () => void) =>
  humanMutation<AutomationRun>("/api/v1/automations/action", { action, automation_id: automationId, ...original }, guard);

export const consumeAutomationDue = (automationId: string, guard?: () => void) =>
  humanMutation<{ runs: AutomationRun[] }>("/api/v1/automations/action", { action: "tick", automation_id: automationId }, guard);

export async function fetchAutomationHistory(automationId: string, guard: () => void = () => {}) {
  const current = captureRuntimeConnection();
  const result = await api<AutomationHistory>(`/api/v1/automations/${encodeURIComponent(automationId)}/history?limit=50`);
  current(); guard();
  if (!result || result.automation_id !== automationId || !Array.isArray(result.history) || result.history.length > 50 || !result.history.every(run =>
    run && run.automation_id === automationId && typeof run.run_id === "string" && !!run.run_id &&
    typeof run.trigger_key === "string" && typeof run.state === "string" &&
    typeof run.cancellation_requested === "boolean" && typeof run.reconciliation_required === "boolean" &&
    run.outputs && typeof run.outputs === "object" && !Array.isArray(run.outputs) &&
    Object.values(run.outputs).every(output => output && typeof output === "object") && Array.isArray(run.works) &&
    (run.simulated === true || (run.simulated === false && run.adapter === "workflow" && run.qualification === "PURE_WORKFLOW")) &&
    run.execution_scope === "runtime-service" && run.kernel_traversed === false
  )) throw new ApiError("AUTOMATION_HISTORY_INVALID", "Original Automation history binding or execution scope is unavailable");
  return result;
}

// Knowledge
export const fetchKnowledge = (category?: string) => {
  const params = category && category !== "all" ? `?category=${category}` : "";
  return api<{ items: KnowledgeItem[]; total: number }>(`/api/v1/knowledge${params}`);
};

export const addKnowledge = (data: { title: string; category: string; content: string }) =>
  api<KnowledgeItem>("/api/v1/knowledge/add", { method: "POST", body: JSON.stringify(data) });

// Security
export const fetchPermissions = () =>
  api<{ permissions: PermissionView[]; configuration_state?: "configured" | "unconfigured" | "unknown"; permissions_evaluated?: boolean; reason?: string }>("/api/v1/security/permissions");

export const fetchApprovals = () =>
  api<{ approvals: unknown[] }>("/api/v1/control/approvals");

// Logs
export const fetchLogs = (level = "info", limit = 100) =>
  api<{ entries: { timestamp: string; level: string; message: string }[]; total: number }>(`/api/v1/logs?level=${level}&limit=${limit}`);

// Inspector
export const fetchInspectorRuntime = () => api("/api/v1/inspector/runtime");
export const fetchInspectorCheckpoints = (limit = 8, keepLatestPerTask = 20) =>
  api<CheckpointDiagnostics>(
    `/api/v1/inspector/checkpoints?limit=${limit}&keep_latest_per_task=${keepLatestPerTask}`,
  );
export const fetchRuns = (limit = 20) => api("/api/v1/runtime/runs?limit=" + limit);
const RUN_EVENTS_PAGE_SIZE = 200;
// Chat and Work submit as the service. A separate approval cookie must not
// change the owner of their replay, subscription or model input inspection.
export const fetchRunEvents = (runId: string, afterSequence = 0, signal?: AbortSignal, credentials: RequestCredentials = "omit") =>
  api<{ run_id: string; events: Partial<RuntimeEventEnvelope>[]; next_after_sequence: number }>(
    `/api/v1/runtime/runs/${encodeURIComponent(runId)}/events?after_sequence=${afterSequence}&limit=${RUN_EVENTS_PAGE_SIZE}`,
    { signal, credentials },
  );

// Developer Platform

export interface DeveloperOverview {
  workspace: string;
  projects: { total: number; active: number };
  runs: { total: number; active: number };
  experiments: { total: number; benchmarked: number; production: number };
  models: { total: number; enabled: number; healthy: number; recoverable_operations: number };
}

export interface DeveloperProject {
  project_id: string;
  name: string;
  description: string;
  status: string;
  owner: string;
  created_at: string;
  updated_at: string;
  progress?: {
    total_work_items: number;
    completed: number;
    running: number;
    blocked: number;
    progress_pct: number;
    next_action: string;
    health: string;
  } | null;
}

export interface DeveloperRun {
  run_id: string;
  task_id: string;
  state: string;
  current_step: string;
  total_steps: number;
  completed_steps: number;
  progress_pct: number;
  created_at: string;
  updated_at: string;
  last_sequence: number;
}

export interface DeveloperExperiment {
  experiment_id: string;
  hypothesis: string;
  baseline_name: string;
  candidate_name: string;
  state: string;
  sample_size: number;
  updated_at: string;
  metadata: Record<string, unknown>;
}

export interface ExperimentResultView {
  experiment_id: string;
  run_id: string;
  state: string;
  baseline_score: number;
  candidate_score: number;
  improvement: number;
  significant: boolean;
  p_value: number;
  effect_size: number;
  ci_lower: number;
  ci_upper: number;
  sample_size: number;
  completed_at: string;
}

export interface ModelLabSnapshot {
  models: Array<{
    model_id: string;
    display_name: string;
    provider_id: string;
    endpoint_type: string;
    state: string;
    health: string;
    capabilities: string[];
    capability_scores: Record<string, number>;
    evaluation?: Record<string, unknown> | null;
  }>;
  summary: { total: number; enabled: number; healthy: number; recoverable_operations: number };
  rankings: Array<{
    model_id: string;
    provider_id: string;
    sample_count: number;
    success_rate: number;
    avg_latency_ms: number;
    avg_cost_usd: number;
  }>;
  recent_observations: Array<Record<string, unknown>>;
  costs: Array<Record<string, unknown>>;
  evidence_status: string;
  usage_accounting?: UsageAccountingSummary | null;
  usage_accounting_status?: "available" | "unavailable";
}

export const fetchDeveloperOverview = () => api<DeveloperOverview>("/api/v1/developer/overview");
export const fetchDeveloperProjects = () =>
  api<{ projects: DeveloperProject[]; total: number }>("/api/v1/developer/projects");
export const createDeveloperProject = (name: string, description: string) =>
  api<DeveloperProject>("/api/v1/developer/projects", {
    method: "POST",
    body: JSON.stringify({ name, description }),
  });
export const developerProjectAction = (projectId: string, action: string) =>
  api<DeveloperProject>(`/api/v1/developer/projects/${encodeURIComponent(projectId)}/action`, {
    method: "POST",
    body: JSON.stringify({ action }),
  });
export const fetchDeveloperRuns = (limit = 100) =>
  api<{ runs: DeveloperRun[]; total: number }>(`/api/v1/developer/runs?limit=${limit}`);
export const fetchDeveloperExperiments = () =>
  api<{
    experiments: DeveloperExperiment[];
    results: ExperimentResultView[];
    summary: { total: number; benchmarked: number; production: number };
  }>("/api/v1/developer/experiments");
export const createDeveloperExperiment = (values: {
  hypothesis: string;
  baseline_name: string;
  candidate_name: string;
}) => api<DeveloperExperiment>("/api/v1/developer/experiments", {
  method: "POST",
  body: JSON.stringify(values),
});
export const evaluateDeveloperExperiment = (
  experimentId: string,
  baselineScores: number[],
  candidateScores: number[],
) => api<ExperimentResultView>(
  `/api/v1/developer/experiments/${encodeURIComponent(experimentId)}/evaluate`,
  {
    method: "POST",
    body: JSON.stringify({ baseline_scores: baselineScores, candidate_scores: candidateScores }),
  },
);
export async function fetchModelLab(day?: string): Promise<ModelLabSnapshot> {
  const version = getRuntimeConfigVersion();
  const controller = getConfig().url;
  const result = await api<ModelLabSnapshot>(`/api/v1/developer/model-lab${day ? `?day=${encodeURIComponent(day)}` : ""}`);
  if (getConfig().url !== controller || getRuntimeConfigVersion() !== version) {
    throw new Error("Controller connection changed; reload Model Lab.");
  }
  return result;
}

export interface WorkbenchFileEntry {
  path: string;
  size_bytes: number;
  modified_at: string;
  language: string;
}

export interface WorkbenchProfile {
  name: "python" | "python-compile" | "pytest" | "node" | "cargo-test" | string;
  available: boolean;
  executable: string;
}

export interface WorkbenchListing {
  workspace: string;
  path: string;
  files: WorkbenchFileEntry[];
  total: number;
  truncated: boolean;
  profiles: WorkbenchProfile[];
}

export interface WorkbenchFile {
  path: string;
  content: string;
  size_bytes: number;
  sha256: string;
  language: string;
}

export interface WorkbenchPreview {
  path: string;
  exists: boolean;
  changed: boolean;
  before_sha256: string;
  after_sha256: string;
  size_bytes: number;
  diff: string;
}

export interface WorkbenchWriteResult extends WorkbenchPreview {
  ok: boolean;
  run_id: string;
  backup_path: string;
}

export interface WorkbenchRunResult {
  ok: boolean;
  test_outcome?: "PASS" | "FAIL" | "UNKNOWN";
  artifact_id?: string;
  artifact_digest?: string;
  run_id: string;
  profile: string;
  target: string;
  exit_code: number;
  stdout: string;
  stderr: string;
  runtime_seconds: number;
  limit_exceeded: string;
  sandbox_id: string;
}

export interface CapabilityAvailability {
  available: Array<{ name: string; provider: string; category: string; risk: string; executor_type: string }>;
  unavailable: Array<{ name: string; provider: string; category: string; risk: string; executor_type: string; reason: string }>;
  summary: { registered: number; available: number; unavailable: number };
}

export const fetchWorkbenchFiles = (path = ".", limit = 500) => {
  const params = new URLSearchParams({ path, limit: String(limit) });
  return api<WorkbenchListing>(`/api/v1/developer/workspace/files?${params.toString()}`);
};

export const fetchWorkbenchFile = (path: string, options?: { signal?: AbortSignal; preview?: boolean }) =>
  api<WorkbenchFile>(`/api/v1/developer/workspace/file?path=${encodeURIComponent(path)}${options?.preview ? "&preview=true" : ""}`, { signal: options?.signal });

export const searchWorkbench = (query: string, path = ".", limit = 200) => {
  const params = new URLSearchParams({ q: query, path, limit: String(limit) });
  return api<{ query: string; matches: Array<{ path: string; line: number; text: string }>; total: number; truncated: boolean }>(
    `/api/v1/developer/workspace/search?${params.toString()}`,
  );
};

export const previewWorkbenchWrite = (path: string, content: string, expectedSha256: string) =>
  api<WorkbenchPreview>("/api/v1/developer/workspace/preview", {
    credentials: "omit",
    method: "POST",
    body: JSON.stringify({ path, content, expected_sha256: expectedSha256 }),
  });

export const writeWorkbenchFile = (path: string, content: string, expectedSha256: string) =>
  api<WorkbenchWriteResult>("/api/v1/developer/workspace/write", {
    credentials: "omit",
    method: "POST",
    body: JSON.stringify({ path, content, expected_sha256: expectedSha256 }),
  });

export const runWorkbenchProfile = (profile: string, target: string, timeoutSeconds = 60) =>
  api<WorkbenchRunResult>("/api/v1/developer/workspace/run", {
    credentials: "omit",
    method: "POST",
    body: JSON.stringify({ profile, target, timeout_seconds: timeoutSeconds }),
  });

export const fetchCapabilityAvailability = () =>
  api<CapabilityAvailability>("/api/v1/developer/capabilities");

export interface WorkspaceProposalFile {
  current_exists: boolean | null;
  current_sha256: string;
  path: string;
  diff: string;
  expected_exists: boolean;
  before_sha256: string;
  after_sha256: string;
  before_ref: string;
  after_ref: string;
  size_bytes: number;
  changed: boolean;
}

export interface WorkspaceProposal {
  source_work_id?: string;
  plan_id?: string;
  subject_id?: string;
  cancellation_requested?: boolean;
  detail_level?: "summary" | "full";
  file_count: number;
  total_size_bytes: number;
  proposal_id: string;
  title?: string;
  state: string;
  workflow_state: string;
  resource_id: string;
  work_id: string;
  manifest_ref: string;
  authorization_id: string;
  approval_request_id: string;
  approval_status: string;
  approval_required: boolean;
  files: WorkspaceProposalFile[];
  verification: { verdict?: string; observation_ref?: string; verification_ref?: string };
  execution_scope: string;
  kernel_traversed: boolean;
  applied: boolean;
  recovery_required: boolean;
  error?: string;
}

export interface WorkspaceProposalInput {
  path: string;
  content: string;
  expected_sha256: string;
  expected_exists?: boolean;
}

export const fetchWorkspaceProposals = () =>
  api<{ proposals: WorkspaceProposal[]; total: number }>("/api/v1/developer/workspace/proposals");

export const fetchWorkspaceProposal = (proposalId: string) =>
  api<WorkspaceProposal>(`/api/v1/developer/workspace/proposals/${encodeURIComponent(proposalId)}`);

export const prepareWorkspaceProposal = (files: WorkspaceProposalInput[], title: string) =>
  api<WorkspaceProposal>("/api/v1/developer/workspace/proposals", {
    credentials: "omit", method: "POST", body: JSON.stringify({ files, title }),
  });

export const workspaceProposalAction = (proposalId: string, action: "apply" | "reconcile") =>
  api<WorkspaceProposal>(`/api/v1/developer/workspace/proposals/${encodeURIComponent(proposalId)}/action`, {
    credentials: "omit", method: "POST", body: JSON.stringify({ action }),
  });
export interface GlobalSearchResult {
  kind: "conversation" | "file" | "artifact" | "run" | string;
  id: string;
  title: string;
  detail: string;
  path?: string;
}

export const globalSearch = (query: string, limit = 40, signal?: AbortSignal) => {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return api<{ query: string; scope: string; results: GlobalSearchResult[]; count: number }>(
    `/api/v1/search?${params.toString()}`, { signal },
  );
};

// New: Nodes API

export interface NodeView {
  node_id: string;
  node_name: string;
  platform: string;
  arch: string;
  capabilities: string[];
  online: boolean;
  last_seen: string;
  status: string;
  trust_status: string;
  connected: boolean;
  connectivity_state: string;
  connectivity_lease_valid: boolean;
  resource_report_fresh: boolean;
  source: string;
}

function nodeEntity(node: NodeView): Node {
  if (!node.node_id || node.source !== "node_runtime.controller-status" || !Array.isArray(node.capabilities) || node.capabilities.some(value => typeof value !== "string")) {
    throw new Error("Canonical Node facts are unavailable or incomplete.");
  }
  return {
    ...node, id: node.node_id, name: node.node_name || node.node_id,
    role: "unknown", platform: node.platform || "UNKNOWN", arch: node.arch || "UNKNOWN",
    online: node.trust_status === "TRUSTED" && node.connected === true && node.connectivity_state === "ONLINE" && node.connectivity_lease_valid === true && node.resource_report_fresh === true,
    status: node.trust_status === "REVOKED" ? "revoked" : node.connectivity_state.toLowerCase(),
    capabilities: node.capabilities.map(name => ({ name, version: "", status: "unknown" })),
    active_task_count: null, total_task_count: null, version: "", paired_at: "",
    schema_version: "1.0.0", created_at: "", updated_at: "",
  };
}

async function nodeFacts<T>(path: string, options?: RequestInit): Promise<T> {
  const version = getRuntimeConfigVersion();
  const controller = getConfig().url;
  const result = await api<T>(path, options);
  if (getConfig().url !== controller || getRuntimeConfigVersion() !== version) {
    throw new Error("Controller configuration changed; reload registered Nodes.");
  }
  return result;
}

export const fetchNodes = async (status = ""): Promise<Node[]> => {
  const params = status ? `?status=${encodeURIComponent(status)}` : "";
  return (await nodeFacts<NodeView[]>(`/api/v1/nodes${params}`)).map(nodeEntity);
};

export const fetchNode = async (nodeId: string): Promise<Node> =>
  nodeEntity(await nodeFacts<NodeView>(`/api/v1/nodes/${encodeURIComponent(nodeId)}`));

export const scanNodes = () =>
  nodeFacts<{ nodes_found: number; nodes_online: number; scan_performed: false; source: string; status: string }>("/api/v1/nodes/scan", { method: "POST" });

// New: Approvals API

export async function approvalAction(requestId: string, action: "approve" | "deny", guard?: () => void) {
  return humanMutation(`/api/v1/approvals/${encodeURIComponent(requestId)}/${action}`, {}, guard);
}

// New: Runtime Events Stream

export interface RuntimeEventEnvelope {
  event_id: string;
  sequence: number;
  event_type: string;
  domain: string;
  source: string;
  timestamp: string;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  dedup_key: string;
}

export const fetchEventStream = async (domain = "", sinceEventId = "", limit = 200) => {
  const params = new URLSearchParams();
  if (domain) params.set("domain", domain);
  if (sinceEventId) params.set("since_event_id", sinceEventId);
  params.set("limit", String(limit));
  const page = await api<{ events: RuntimeEventEnvelope[]; count: number; domain: string; latest_event_id: string; ordering?: "oldest_first" }>(
    `/api/v1/events/stream?${params}`,
  );
  const ids = Array.isArray(page?.events) ? page.events.map(event => event?.event_id) : null;
  if (!ids || ids.length > limit || ids.some(id => typeof id !== "string" || !id || id === sinceEventId) || new Set(ids).size !== ids.length
    || (page.latest_event_id !== undefined && page.latest_event_id !== (ids.at(-1) || ""))) {
    throw new ApiError("NOUS_EVENT_STREAM_INVALID", "Event history did not advance; reload current state");
  }
  return page;
};

// New: Model Observations

export const fetchModelObservations = (modelId = "", providerId = "", capabilityId = "", limit = 100) => {
  const params = new URLSearchParams();
  if (modelId) params.set("model_id", modelId);
  if (providerId) params.set("provider_id", providerId);
  if (capabilityId) params.set("capability_id", capabilityId);
  params.set("limit", String(limit));
  return api<{ observations: unknown[]; count: number; statistics: unknown }>(
    `/api/v1/models/observations?${params}`,
  );
};

export const fetchModelRankings = (capabilityId = "", taskType = "") => {
  const params = new URLSearchParams();
  if (capabilityId) params.set("capability_id", capabilityId);
  if (taskType) params.set("task_type", taskType);
  return api<{ rankings: { model_id: string; provider_id: string; sample_count: number; success_rate: number; avg_latency_ms: number; avg_cost_usd: number }[]; count: number }>(
    `/api/v1/models/rankings?${params}`,
  );
};

// New: Execution Traces

export interface TraceSpanView {
  span_id: string;
  trace_id: string;
  parent_span_id: string;
  span_kind: string;
  span_name: string;
  status: string;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  model_id?: string;
  provider_id?: string;
  capability_id?: string;
  node_id?: string;
  result_summary?: string;
  error_message?: string;
}

export interface ExecutionTraceView {
  trace_id: string;
  session_id: string;
  task_id: string;
  root_span_id: string;
  spans: TraceSpanView[];
  total_duration_ms: number;
  span_count: number;
  has_errors: boolean;
}

export const fetchTrace = (traceId: string) =>
  api<ExecutionTraceView>(`/api/v1/traces/${traceId}`);

export const fetchTraceTimeline = (traceId: string) =>
  api<{ trace_id: string; spans: TraceSpanView[]; count: number; global_statistics: unknown }>(
    `/api/v1/traces/${traceId}/timeline`,
  );

// Governed Research Evidence

export interface ResearchNetworkStatus {
  gateway: "governed" | string;
  available: boolean;
  network_scope: string;
  methods: string[];
  max_response_bytes: number;
  max_request_body_bytes: number;
  credential_boundary: string;
  redirect_revalidation: boolean;
  dns_pinning: boolean;
  compressed_responses: string;
  source_count: number;
  snapshot_count: number;
  artifact_count: number;
  claim_count: number;
  claim_evidence_count: number;
  claim_contract: string;
  claim_event_authority: string;
  evidence_level: string;
}

export interface ResearchSource {
  source_id: string;
  url: string;
  title: string;
  publisher: string;
  retrieved_at: string;
  retrieval_time: string;
  content_hash: string;
  mime_type: string;
  source_type: string;
  trust_tier: string;
  snapshot_location: string;
  snapshot_artifact_id: string;
  injection_risk: string;
}

export interface ResearchCitation {
  source_id: string;
  title: string;
  url: string;
  publisher: string;
  author: string;
  publication_time: string;
  retrieved_at: string;
  content_hash: string;
  snapshot_artifact_id: string;
  formatted: string;
}

export interface ResearchSearchRequest {
  request_id: string;
  query: string;
  max_results: number;
  network_scope: "public_internet";
  max_response_bytes: number;
  timeout_seconds: number;
}

export interface ResearchSearchResultItem {
  rank: number;
  title: string;
  url: string;
  snippet: string;
}
export interface ResearchFetchRequest {
  request_id: string;
  method: "GET" | "HEAD" | "POST";
  url: string;
  body?: string;
  credential_ref?: string;
  network_scope: "public_internet";
  max_response_bytes: number;
  timeout_seconds: number;
}

export interface ResearchFetchResult {
  ok: boolean;
  url: string;
  final_url: string;
  status_code: number;
  content: string;
  content_hash: string;
  content_type: string;
  size_bytes: number;
  snapshot_id: string;
  snapshot_artifact_id: string;
  source_id: string;
  retrieved_at: string;
  redirect_chain: string[];
  run_id: string;
  request_id: string;
  citation?: ResearchCitation;
  injection_scan_result?: {
    safe: boolean;
    risk_level: string;
    detected_patterns: string[];
    blocked: boolean;
    reason: string;
  };
}

export const fetchResearchNetworkStatus = () =>
  api<ResearchNetworkStatus>("/api/v1/research/network/status");

export const fetchResearchSources = (limit = 100) =>
  api<{ sources: ResearchSource[]; total: number }>("/api/v1/research/sources?limit=" + limit);

export const fetchResearchSource = (sourceId: string) =>
  api<{ source: ResearchSource; snapshots: unknown[]; artifact: unknown | null; citation: ResearchCitation }>(
    "/api/v1/research/sources/" + encodeURIComponent(sourceId),
  );

export interface ResearchSearchResult {
  ok: boolean;
  query: string;
  results: ResearchSearchResultItem[];
  search_evidence: ResearchFetchResult;
  request_id: string;
  run_id: string;
}

export const searchResearchWeb = (request: ResearchSearchRequest) =>
  api<ResearchSearchResult>("/api/v1/research/search", {
    method: "POST",
    body: JSON.stringify(request),
  });
export const fetchResearchUrl = (request: ResearchFetchRequest) =>
  api<ResearchFetchResult>("/api/v1/research/fetch", {
    method: "POST",
    body: JSON.stringify(request),
  });

export type ClaimVerificationState =
  | "unverified"
  | "supported"
  | "partially_supported"
  | "conflicted"
  | "rejected";

export interface ResearchClaim {
  claim_id: string;
  statement: string;
  task_id: string;
  run_id: string;
  trace_id: string;
  evidence_refs: string[];
  source_refs: string[];
  snapshot_refs: string[];
  confidence: number;
  created_by: string;
  created_at: string;
  verification_state: ClaimVerificationState;
  provenance: Record<string, unknown>;
}

export interface ResearchClaimEvidence {
  evidence_id: string;
  claim_id: string;
  source_id: string;
  relation: string;
  strength: number;
  description: string;
  snapshot_ref: string;
  artifact_ref: string;
  created_at: string;
  provenance: Record<string, unknown>;
}

export interface ResearchClaimDetail {
  claim: ResearchClaim;
  evidence: ResearchClaimEvidence[];
  source_refs: string[];
  snapshot_refs: string[];
  artifact_refs: string[];
  sources: Array<ResearchSource & { citation: ResearchCitation }>;
  snapshots: Array<Record<string, unknown>>;
  artifacts: Array<Record<string, unknown>>;
  trace_complete: boolean;
}

export interface ResearchClaimCreateRequest {
  statement: string;
  source_refs: string[];
  confidence: number;
  created_by?: string;
}

export const fetchResearchClaims = (limit = 100) =>
  api<{ claims: ResearchClaim[]; total: number; summary: Record<string, number> }>(
    "/api/v1/research/claims?limit=" + limit,
  );

export const fetchResearchClaim = (claimId: string) =>
  api<ResearchClaimDetail>("/api/v1/research/claims/" + encodeURIComponent(claimId));

export const createResearchClaim = (request: ResearchClaimCreateRequest) =>
  api<ResearchClaimDetail>("/api/v1/research/claims", {
    method: "POST",
    body: JSON.stringify(request),
  });

export const verifyResearchClaim = (
  claimId: string,
  verificationState?: ClaimVerificationState,
) =>
  api<ResearchClaimDetail>(
    "/api/v1/research/claims/" + encodeURIComponent(claimId) + "/verify",
    {
      method: "POST",
      body: JSON.stringify(verificationState ? { verification_state: verificationState } : {}),
    },
  );

// Live Event Subscription (polling-based SSE via API)

function normalizeRuntimeEvent(event: Partial<RuntimeEventEnvelope>): RuntimeEventEnvelope {
  return {
    event_id: event.event_id ?? crypto.randomUUID(),
    sequence: event.sequence ?? 0,
    event_type: event.event_type ?? "runtime.unknown",
    domain: event.domain ?? "runtime",
    source: event.source ?? "runtime",
    timestamp: event.timestamp ?? new Date().toISOString(),
    payload: event.payload ?? {},
    metadata: event.metadata ?? {},
    dedup_key: event.dedup_key ?? event.event_id ?? "",
  };
}

export function subscribeRuntimeEvents(
  onEvent: (event: RuntimeEventEnvelope) => void,
  options: { domain?: string; intervalMs?: number; onError?: () => void } = {},
) {
  let active = true;
  let timer: number | undefined;
  let polling = false;
  const isPageVisible = () => document.visibilityState !== "hidden";
  const connection = captureRuntimeConnection();
  const close = () => { active = false; if (timer !== undefined) window.clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); };
  const current = () => {
    if (!active) return false;
    try { connection(); return true; } catch { close(); return false; }
  };
  let lastEventId = "";
  const intervalMs = Math.max(500, options.intervalMs || 1500);

  const poll = async () => {
    if (!current() || polling || !isPageVisible()) return;
    polling = true;
    try {
      const result = await fetchEventStream(options.domain || "", lastEventId, 100);
      if (!current()) return;
      if (result.events) {
        for (const event of result.events) {
          if (!current()) return;
          onEvent(normalizeRuntimeEvent(event));
          if (!current()) return;
          if (event.event_id) lastEventId = event.event_id;
        }
      }
    } catch (error) {
      if (current() && error instanceof ApiError && ["NOUS_EVENT_CURSOR_UNAVAILABLE", "NOUS_EVENT_STREAM_INVALID", "NOUS_EVENT_STREAM_UNAVAILABLE"].includes(error.code)) {
        close(); options.onError?.();
      }
    } finally {
      polling = false;
      if (current() && isPageVisible()) timer = window.setTimeout(poll, intervalMs);
    }
  };
  const visibility = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    if (isPageVisible()) void poll();
  };
  document.addEventListener("visibilitychange", visibility);
  void poll();
  return { close, lastEventId: () => lastEventId };
}

export type RunEventStatus = "live" | "reconnecting" | "unavailable";

export function subscribeRunEvents(
  runId: string,
  onEvents: (events: RuntimeEventEnvelope[]) => void,
  options: { intervalMs?: number; afterSequence?: number; follow?: boolean; waitForCreation?: boolean; onStatus?: (status: RunEventStatus) => void } = {},
) {
  let active = true;
  let timer: number | undefined;
  let pending: AbortController | undefined;
  const isPageVisible = () => document.visibilityState !== "hidden";
  const connection = captureRuntimeConnection();
  const close = () => {
    active = false;
    if (timer !== undefined) window.clearTimeout(timer);
    pending?.abort();
    document.removeEventListener("visibilitychange", visibility);
  };
  const current = () => {
    if (!active) return false;
    try { connection(); return true; } catch { close(); return false; }
  };
  let afterSequence = Math.max(0, options.afterSequence || 0);
  let runSeen = false;
  const intervalMs = Math.max(250, options.intervalMs || 1000);

  const poll = async () => {
    if (!current() || pending || !isPageVisible()) return;
    const controller = new AbortController();
    pending = controller;
    let nextDelay = intervalMs;
    try {
      const page = await fetchRunEvents(runId, afterSequence, controller.signal);
      if (!current() || controller.signal.aborted) return;
      runSeen = true;
      if (page.events.length) onEvents(page.events.map(normalizeRuntimeEvent));
      if (!current()) return;
      if (page.events.length === RUN_EVENTS_PAGE_SIZE && page.next_after_sequence > afterSequence) nextDelay = 0;
      afterSequence = page.next_after_sequence;
      options.onStatus?.("live");
      if (options.follow === false && nextDelay !== 0) close();
    } catch (error) {
      if (!current() || controller.signal.aborted) return;
      const code = error instanceof ApiError ? error.code : "";
      if (code === "NOUS_NOT_FOUND" && !runSeen && options.waitForCreation !== false) return;
      if (["NOUS_NOT_FOUND", "NOUS_FORBIDDEN", "NOUS_UNAUTHORIZED", "NOUS_UNAUTHENTICATED"].includes(code)) {
        close();
        options.onStatus?.("unavailable");
        return;
      }
      options.onStatus?.("reconnecting");
    } finally {
      pending = undefined;
      if (current() && isPageVisible()) timer = window.setTimeout(poll, nextDelay);
    }
  };
  const visibility = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    if (isPageVisible()) void poll();
  };
  document.addEventListener("visibilitychange", visibility);
  void poll();
  return { close, cursor: () => afterSequence };
}

// Document Workbench
export interface DocumentRuntimeStatus {
  schema_version: string;
  workspace: string;
  documents: number;
  dependencies: Record<string, boolean>;
  formats: { docx: boolean; pdf: boolean };
  limits: { blocks: number; content_characters: number; output_bytes: number };
  event_authority: string;
  artifact_authority: string;
}

export interface DocumentBlockInput {
  kind: "paragraph" | "heading" | "bullet_list" | "numbered_list" | "table" | "code" | "citation" | "page_break";
  text?: string;
  level?: 1 | 2 | 3;
  items?: string[];
  rows?: string[][];
  language?: string;
  source_id?: string;
  snapshot_id?: string;
  url?: string;
}

export interface DocumentCreateRequest {
  title: string;
  subtitle?: string;
  author?: string;
  language?: string;
  preset?: "standard_business_brief" | "compact_reference_guide" | "narrative_proposal";
  blocks: DocumentBlockInput[];
}

export interface DocumentSummary {
  document_id: string;
  title: string;
  subtitle: string;
  preset: string;
  created_at: string;
  block_count: number;
  sha256: string;
  status?: string;
  error?: string;
}

export interface DocumentCreateResult extends DocumentCreateRequest {
  schema_version: string;
  document_id: string;
  created_at: string;
  sha256: string;
  artifact_id: string;
  run_id: string;
}

export interface DocumentRenderResult {
  document_id: string;
  ir_sha256: string;
  run_id: string;
  verified: boolean;
  outputs: Array<{
    ok: boolean;
    format: "docx" | "pdf";
    location: string;
    size_bytes: number;
    sha256: string;
    artifact_id: string;
    checks: string[];
    page_count?: number;
  }>;
}

export const fetchDocumentStatus = () => api<DocumentRuntimeStatus>("/api/v1/documents/status");
export const fetchDocuments = () => api<{ documents: DocumentSummary[]; total: number }>("/api/v1/documents");
export const createDocument = (request: DocumentCreateRequest) =>
  api<DocumentCreateResult>("/api/v1/documents", { method: "POST", body: JSON.stringify(request) });
export const renderDocument = (documentId: string, formats: Array<"docx" | "pdf">) =>
  api<DocumentRenderResult>(`/api/v1/documents/${encodeURIComponent(documentId)}/render`, {
    method: "POST",
    body: JSON.stringify({ formats }),
  });

// Environment Inspector
export interface EnvironmentProviderStatus {
  provider_id: string;
  contract_version: string;
  available: boolean;
  environment_type: "local_sandbox" | "oci_container";
  evidence_level: string;
  engine?: string;
  hard_network_isolation?: boolean;
  filesystem_namespace_isolation?: boolean;
  limitations?: string[];
}

export interface EnvironmentRuntimeStatus {
  schema_version: string;
  workspace: string;
  environments: number;
  providers: EnvironmentProviderStatus[];
  compatibility: Record<string, {
    product_version: string;
    kernel_version: string;
    nki_version: number;
    runtime_api_version: string;
    environment_contract_version: string;
    provider_contract_version: string;
    compatible: boolean;
    issues: string[];
  }>;
  defaults: Record<string, string | boolean>;
  event_authority: string;
  artifact_authority: string;
  state_authority: string;
}

export interface WorkspaceMountInput {
  source: string;
  target: string;
  mode: "read-only" | "read-write" | "artifact-output-only";
}

export interface EnvironmentCreateRequest {
  environment_type: "local_sandbox" | "oci_container";
  provider: "local-sandbox" | "oci";
  image?: string;
  architecture?: string;
  os?: string;
  cpu_limit: number;
  memory_limit_mb: number;
  gpu_policy: "none" | "compute";
  network_policy: { mode: "none" | "http"; allowed_hosts?: string[] };
  filesystem_policy: { read_only_root: true; temporary_filesystem_mb: number };
  device_policy: { gpu: "none" | "compute"; devices: string[] };
  workspace_mounts: WorkspaceMountInput[];
  lifetime_seconds: number;
  task_id?: string;
  run_id?: string;
  trace_id?: string;
}

export interface EnvironmentRecord extends EnvironmentCreateRequest {
  schema_version: string;
  environment_id: string;
  state: "created" | "preparing" | "ready" | "running" | "suspended" | "stopping" | "stopped" | "destroyed" | "failed" | "invalid";
  provider_handle: string;
  created_at: string;
  updated_at: string;
  last_error: string;
  sha256: string;
  expired?: boolean;
  artifact_id?: string;
  operation_run_id?: string;
  error?: string;
}

export interface EnvironmentCommandRequest {
  argv: string[];
  read_only_workspace?: boolean;
  cwd?: string;
  timeout_seconds?: number;
  max_output_bytes?: number;
  env?: Record<string, string>;
}

export interface EnvironmentRunResult {
  environment_id: string;
  state: string;
  operation_run_id: string;
  artifact_id: string;
  artifact: { location: string; sha256: string; size_bytes: number };
  ok: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  wall_time_seconds: number;
  peak_memory_bytes: number;
  timed_out: boolean;
  output_truncated: boolean;
}

export const fetchEnvironmentStatus = () => api<EnvironmentRuntimeStatus>("/api/v1/environments/status");
export const fetchEnvironments = () => api<{ environments: EnvironmentRecord[]; total: number }>("/api/v1/environments");
export const createEnvironment = (request: EnvironmentCreateRequest) =>
  api<EnvironmentRecord>("/api/v1/environments", { credentials: "omit", method: "POST", body: JSON.stringify(request) });
export const startEnvironment = (environmentId: string) =>
  api<EnvironmentRecord>(`/api/v1/environments/${encodeURIComponent(environmentId)}/start`, { credentials: "omit", method: "POST" });
export const runEnvironment = (environmentId: string, request: EnvironmentCommandRequest) =>
  api<EnvironmentRunResult>(`/api/v1/environments/${encodeURIComponent(environmentId)}/run`, {
    credentials: "omit", method: "POST",
    body: JSON.stringify(request),
  });
export const stopEnvironment = (environmentId: string) =>
  api<EnvironmentRecord>(`/api/v1/environments/${encodeURIComponent(environmentId)}/stop`, { credentials: "omit", method: "POST" });
export const destroyEnvironment = (environmentId: string) =>
  api<EnvironmentRecord>(`/api/v1/environments/${encodeURIComponent(environmentId)}`, { credentials: "omit", method: "DELETE" });
export const fetchEnvironmentLogs = (environmentId: string) =>
  api<{ environment_id: string; provider: string; state: string; text: string }>(
    `/api/v1/environments/${encodeURIComponent(environmentId)}/logs`,
  );


// Simulation Workbench
export interface SimulationRuntimeStatus {
  schema_version: string;
  simulation_contract: string;
  simulation_run_contract: string;
  environment_contract: string;
  workspace: string;
  simulations: number;
  runs: number;
  completed: number;
  failed: number;
  active: number;
  built_in_models: Array<{
    model_ref: string;
    solver: string;
    deterministic: boolean;
    evidence_level: string;
  }>;
  scientific_providers: Record<string, string>;
  defaults: Record<string, string | number | boolean>;
  limitations: string[];
  event_authority: string;
  artifact_authority: string;
  execution_authority: string;
}

export interface SimulationResourceBudget {
  cpu_limit: number;
  memory_limit_mb: number;
  wall_time_seconds: number;
  max_cases: number;
  max_retries: number;
  max_output_bytes: number;
}

export interface SimulationCreateRequest {
  model_ref: string;
  environment_ref?: string;
  environment_type: "local_sandbox" | "oci_container";
  provider: "local-sandbox" | "oci";
  image?: string;
  initial_state: Record<string, number>;
  boundary_conditions: Record<string, number>;
  parameters: Record<string, number>;
  solver: "explicit-euler";
  time_step: number;
  duration: number;
  seed: number;
  resource_budget: SimulationResourceBudget;
  network_policy: { mode: "none" };
  metric_schema: string[];
  output_schema: Array<"json" | "csv" | "svg">;
  parameter_space: Record<string, number[]>;
  numerical_tolerance: { absolute: number; relative: number };
  task_id?: string;
  trace_id?: string;
}

export interface SimulationRecord extends SimulationCreateRequest {
  schema_version: string;
  simulation_id: string;
  created_at: string;
  state: "created" | "running" | "completed" | "failed" | "cancelled" | "invalid";
  last_error: string;
  sha256: string;
  artifact_id?: string;
  operation_run_id?: string;
  error?: string;
}

export interface SimulationArtifact {
  name: string;
  location: string;
  size_bytes: number;
  sha256: string;
  artifact_id: string;
}

export interface SimulationCase {
  case_id: number;
  parameters: Record<string, number>;
  metrics: Record<string, number>;
  last_temperature_rate: number;
}

export interface SimulationExecutionAttempt {
  attempt: number;
  ok: boolean;
  exit_code: number;
  timed_out: boolean;
  operation_run_id: string;
  artifact_id: string;
}

export interface SimulationRunRecord {
  schema_version: string;
  simulation_id: string;
  simulation_run_id: string;
  event_run_id: string;
  state: "completed" | "failed" | "cancelled" | "invalid";
  replay_of: string;
  started_at: string;
  completed_at: string;
  model_ref: string;
  solver: string;
  environment_id: string;
  execution_attempts: SimulationExecutionAttempt[];
  spec_sha256: string;
  case_count: number;
  cases: SimulationCase[];
  result_digest: string;
  artifacts: SimulationArtifact[];
  manifest_artifact_id: string;
  reproducibility: Record<string, unknown>;
  replay: {
    verified: boolean;
    matching_contract: boolean;
    within_tolerance: boolean;
    maximum_absolute_error: number;
    absolute_tolerance: number;
    relative_tolerance: number;
  } | null;
  sha256: string;
  error?: string;
}

export const fetchSimulationStatus = () =>
  api<SimulationRuntimeStatus>("/api/v1/simulations/status");

export const fetchSimulations = () =>
  api<{ simulations: SimulationRecord[]; total: number }>("/api/v1/simulations");

export const fetchSimulationRuns = (simulationId = "", limit = 100) => {
  const params = new URLSearchParams({ limit: String(limit) });
  if (simulationId) params.set("simulation_id", simulationId);
  return api<{ runs: SimulationRunRecord[]; total: number }>(
    `/api/v1/simulations/runs?${params.toString()}`,
  );
};

export const createSimulation = (request: SimulationCreateRequest) =>
  api<SimulationRecord>("/api/v1/simulations", {
    method: "POST",
    body: JSON.stringify(request),
  });

export const runSimulation = (simulationId: string, replayOf = "") =>
  api<SimulationRunRecord>(
    `/api/v1/simulations/${encodeURIComponent(simulationId)}/run`,
    {
      method: "POST",
      body: JSON.stringify(replayOf ? { replay_of: replayOf } : {}),
    },
  );

export const replaySimulation = (runId: string) =>
  api<SimulationRunRecord>(
    `/api/v1/simulations/runs/${encodeURIComponent(runId)}/replay`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const cancelSimulation = (simulationId: string) =>
  api<{ simulation_id: string; simulation_run_id: string; cancellation_requested: boolean }>(
    `/api/v1/simulations/${encodeURIComponent(simulationId)}/cancel`,
    { method: "POST", body: JSON.stringify({}) },
  );


export interface ScientificProviderStatus {
  available: boolean;
  version: string;
  capabilities: string[];
  error: string;
}

export interface ScientificRuntimeStatus {
  schema_version: string;
  analysis_contract: string;
  result_contract: string;
  workspace: string;
  analyses: number;
  completed: number;
  failed: number;
  providers: Record<string, ScientificProviderStatus>;
  reference_tasks: Array<{
    analysis_type: string;
    simulation_model: string;
    outputs: string[];
    execution_authority: string;
  }>;
  event_authority: string;
  artifact_authority: string;
  claim_authority: string;
  document_authority: string;
  defaults: Record<string, unknown>;
  evidence_level: string;
}

export interface ScientificCaseResult {
  case_id: number;
  parameters: Record<string, number>;
  peak_temperature_kelvin: number;
  final_temperature_kelvin: number;
  radiative_equilibrium_kelvin: number;
  mission_safety_margin_kelvin: number;
  maximum_reference_error_kelvin: number;
  reference_rmse_kelvin: number;
  within_reference_tolerance: boolean;
  safe_during_simulated_duration: boolean;
}

export interface ScientificAnalysisRecord {
  schema_version: string;
  analysis_id: string;
  analysis_type: string;
  simulation_id: string;
  simulation_run_id: string;
  event_run_id: string;
  state: "completed" | "failed" | "invalid";
  reference_tolerance_kelvin: number;
  reference_verified: boolean;
  maximum_reference_error_kelvin: number;
  safe_during_simulated_duration: boolean;
  case_count: number;
  cases: ScientificCaseResult[];
  environment_id: string;
  environment_state: string;
  provider_inventory: Record<string, ScientificProviderStatus>;
  artifacts: SimulationArtifact[];
  claim_ids: string[];
  document: {
    document_id: string;
    verified: boolean;
    outputs: Array<{
      format: "docx" | "pdf";
      artifact_id: string;
      location: string;
      sha256: string;
      size_bytes: number;
    }>;
  } | null;
  error: string;
  sha256: string;
}

export const fetchScientificStatus = () =>
  api<ScientificRuntimeStatus>("/api/v1/scientific/status");

export const fetchScientificAnalyses = () =>
  api<{ analyses: ScientificAnalysisRecord[]; total: number }>(
    "/api/v1/scientific/analyses",
  );

export const analyzeSimulationRun = (
  simulationRunId: string,
  referenceToleranceKelvin = 0.05,
) =>
  api<ScientificAnalysisRecord>("/api/v1/scientific/analyses", {
    method: "POST",
    body: JSON.stringify({
      simulation_run_id: simulationRunId,
      analysis_type: "spacecraft-thermal-analysis/v1",
      reference_solver: "scipy.solve_ivp",
      reference_tolerance_kelvin: referenceToleranceKelvin,
      report_formats: ["docx", "pdf"],
    }),
  });
