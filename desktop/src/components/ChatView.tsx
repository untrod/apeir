/**
 * ChatView — Chat-first interface consuming EntityStore and Composer.
 *
 * All state flows through the EntityStore:
 *   - Messages from store (via conversation)
 *   - Tasks, approvals, artifacts from store
 *   - Models, nodes from store
 *
 * No mocks. No local simulation. All real API + Runtime Events.
 */

import React, { useState, useRef, useEffect, useCallback } from "react";
import { btnSecondary, colors, typo, radius, space, fadeIn } from "../design";
import { entityStore } from "../store";
import { useMessages, useActiveTasks, useModelCatalogStatus, useModels, useNodes, useStoreHydrated, useRuntimeConfigVersion } from "../store";
import type { RuntimeEventEnvelope, Conversation, Message as MessageType } from "../store";
import {
  ApiError, approvalAction,
  captureRuntimeConnection,
  describeRuntimeFailure,
  fetchConversation, fetchOriginalChat,
  fetchRunEvents,
  getConfig,
  runPrompt, savedMemoryRequest, type MemorySuggestion,
  subscribeRunEvents, submitWork,
} from "../lib/api";
import {
  RuntimeCard, TaskCard, ApprovalCard, VerificationCard, ArtifactCard, PlanCard,
  type PlanStage,
} from "./RuntimeCard";
import { Markdown } from "./Markdown";
import { Composer, CHAT_ATTACHMENTS_UNAVAILABLE, CHAT_CONSTRAINTS_UNAVAILABLE, type ComposerAttachment, type ComposerConstraints } from "./Composer";
import { toast } from "./Toast";
import { runtimeActivityLabel, summarizeRuntimeActivity } from "../lib/runtimeActivity";
import { measuredUsage } from "../lib/usageAccounting";
import { ContextInspector } from "./ContextInspector";
import { draftFingerprint, readOriginalRequest, rememberOriginalRequest, type OriginalRequest } from "../lib/chatContinuity";


// Message Bubble


function MessageBubble({
  msg, onCardClick, onTraceClick, onContextClick, onActivityClick, onProposalClick, locale = "en",
}: {
  msg: { id: string; role: string; content: string; timestamp: string; traceId?: string; runId?: string; modelId?: string; providerId?: string; runtimeStatus?: string; proposalId?: string; cards?: RuntimeEventEnvelope[] };
  onCardClick: (event: RuntimeEventEnvelope) => void;
  onTraceClick: (traceId: string) => void;
  onContextClick: (runId: string) => void;
  onActivityClick: (runId: string) => void;
  onProposalClick?: (proposalId: string) => void;
  locale?: "en" | "zh";
}) {
  const isUser = msg.role === "user";
  const isSystem = msg.role === "system" || ["failed", "selected_input_rejected", "ask_approval", "deny", "approval_control_required"].includes(msg.runtimeStatus || "");

  if (isSystem) {
    return (
      <div style={{ textAlign: "center", padding: `${space.sm} 0`, fontSize: msg.runId ? typo.sm : typo.xs, color: msg.runId ? colors.textSecondary : colors.textTertiary, overflowWrap: "anywhere" }}>
        {msg.runtimeStatus === "failed" ? describeRuntimeFailure(msg.content, locale) : msg.content}
        {msg.runId && <div style={{ marginTop: space.sm }}>
          <code>{msg.runId}</code>{" "}
          <button onClick={() => onActivityClick(msg.runId!)} style={btnSecondary}>{locale === "zh" ? "执行记录" : "Execution activity"}</button>
        </div>}
      </div>
    );
  }

  return (
    <div style={{
      display: "flex", flexDirection: "column",
      alignItems: isUser ? "flex-end" : "flex-start",
      marginBottom: space.lg, ...fadeIn,
    }}>
      <div style={{ fontSize: typo.xs, fontWeight: typo.medium, color: colors.textTertiary, marginBottom: 4, paddingLeft: isUser ? 0 : space.sm, paddingRight: isUser ? space.sm : 0 }}>
        {isUser ? locale === "zh" ? "你" : "You" : "APEIR"}
        {msg.providerId && !isUser && !msg.modelId?.startsWith(msg.providerId + "/") && <span style={{ fontWeight: typo.normal }}>{" · "}{msg.providerId}</span>}
        {msg.modelId && !isUser && <span style={{ fontWeight: typo.normal }}>{" · "}{msg.modelId}</span>}
      </div>
      <div style={{
        maxWidth: "82%", padding: `${space.md} ${space.lg}`,
        borderRadius: radius.lg, fontSize: typo.base, lineHeight: typo.relaxed,
        background: isUser ? colors.accentSoft : colors.surface,
        border: `1px solid ${isUser ? "transparent" : colors.border}`,
        color: colors.text, wordBreak: "break-word",
      }}>
        {isUser ? <span style={{ whiteSpace: "pre-wrap" }}>{msg.content}</span> : <Markdown content={msg.content} />}
      </div>

      {msg.proposalId && onProposalClick && <button type="button" onClick={() => onProposalClick(msg.proposalId!)} style={{ ...btnSecondary, marginTop: space.sm }}>
        {locale === "zh" ? "审查修改" : "Review changes"}
      </button>}

      {msg.cards && msg.cards.length > 0 && (
        <div style={{ marginTop: space.sm, maxWidth: "82%", width: "100%" }}>
          {msg.cards.map((event) => (
            <div key={event.event_id} onClick={() => onCardClick(event)}>
              <RuntimeCardForEvent event={event} compact />
            </div>
          ))}
        </div>
      )}

      {msg.traceId && (
        <button type="button" onClick={() => onTraceClick(msg.traceId!)} style={{ marginTop: 4, fontSize: typo.xs, color: colors.accent, cursor: "pointer", textDecoration: "underline", paddingLeft: space.sm, background: "none", border: 0 }}>
          {locale === "zh" ? "查看调用详情" : "View trace →"}
        </button>
      )}
      {msg.runId && !isUser && <button onClick={() => onContextClick(msg.runId!)} style={{ ...btnSecondary, marginTop: space.sm }}>{locale === "zh" ? "检查模型输入" : "Inspect model input"}</button>}
      {msg.runId && !isUser && <button onClick={() => onActivityClick(msg.runId!)} style={{ ...btnSecondary, marginTop: space.sm }}>{locale === "zh" ? "执行记录" : "Execution activity"}</button>}
    </div>
  );
}

function RuntimeCardForEvent({ event, compact }: { event: RuntimeEventEnvelope; compact?: boolean }) {
  const type = event.event_type || "";
  const payload = event.payload || {};

  if (type.startsWith("task.") || type === "run.started" || type === "run.completed") {
    return <TaskCard event={event} title={String(payload.task_id || payload.run_id || "Task")} status={type.replace("task.", "").replace("run.", "")} detail={payload as Record<string, unknown>} compact={compact} />;
  }
  if (type.startsWith("approval.")) {
    return <ApprovalCard event={event} title={String(payload.request_id || "Approval")} status={type.replace("approval.", "")} compact={compact}>
      {type === "approval.requested" && <ApprovalActions key={String(payload.request_id || "")} requestId={String(payload.request_id || "")} />}
    </ApprovalCard>;
  }
  if (type.startsWith("artifact.")) {
    return <ArtifactCard event={event} title={String(payload.artifact_id || "Artifact")} status={type.replace("artifact.", "")} detail={payload as Record<string, unknown>} compact={compact} />;
  }
  if (type.startsWith("verification.")) {
    return <VerificationCard event={event} title={String(payload.capability_id || payload.task_id || "Verification")} status={type.replace("verification.", "")} detail={payload as Record<string, unknown>} compact={compact} />;
  }
  if (type.startsWith("plan.")) {
    const stages: PlanStage[] = Array.isArray(payload.stages) ? payload.stages as PlanStage[] : [];
    return <PlanCard event={event} title={String(payload.plan_id || "Plan")} status={type.replace("plan.", "")} planStages={stages.length > 0 ? stages : undefined} compact={compact} />;
  }
  return <RuntimeCard variant="event" event={event} title={type} compact={compact} />;
}

function ApprovalActions({ requestId }: { requestId: string }) {
  const [state, setState] = useState<"idle" | "loading" | "done">("idle");
  const [connection] = useState(captureRuntimeConnection);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const current = () => {
    connection();
    if (!active.current) throw new Error("Approval view closed; review the original request again");
  };
  const handle = async (action: "approve" | "deny") => {
    setState("loading");
    try {
      current();
      await approvalAction(requestId, action, current);
      current();
      setState("done");
      toast.success(action === "approve" ? "Approved" : "Denied", `Request ${requestId.slice(0, 12)}...`);
    } catch (err) {
      try { current(); } catch { return; }
      setState("idle");
      toast.error("Failed", err instanceof Error ? err.message : "Unknown");
    }
  };
  if (state === "done") return <div style={{ marginTop: space.sm, fontSize: typo.sm, color: colors.textTertiary }}>✓ Done</div>;
  return (
    <div style={{ marginTop: space.sm, display: "flex", gap: space.sm }}>
      <button onClick={(e) => { e.stopPropagation(); handle("approve"); }} disabled={state === "loading"} style={{ padding: `${space.xs} ${space.md}`, background: colors.success, color: colors.textInverse, border: "none", borderRadius: radius.md, fontSize: typo.sm, fontWeight: typo.medium, fontFamily: typo.font, cursor: "pointer", opacity: state === "loading" ? 0.6 : 1 }}>Approve</button>
      <button onClick={(e) => { e.stopPropagation(); handle("deny"); }} disabled={state === "loading"} style={{ padding: `${space.xs} ${space.md}`, background: "transparent", color: colors.danger, border: `1px solid ${colors.danger}`, borderRadius: radius.md, fontSize: typo.sm, fontFamily: typo.font, cursor: "pointer", opacity: state === "loading" ? 0.6 : 1 }}>Deny</button>
    </div>
  );
}


function RuntimeActivity({ runId, events, running, connection, locale = "en", inspect }: { runId: string; events: RuntimeEventEnvelope[]; running: boolean; connection: "connecting" | "live" | "reconnecting"; locale?: "en" | "zh"; inspect: () => void }) {
  const summary = summarizeRuntimeActivity(events, locale);
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const fields = ["provider_id", "model_id", "requested_model_id", "tool", "tool_call_id", "capability_id", "execution_scope", "agent_invocation_id", "usage_request_id", "receipt_id", "proposal_id", "approval_request_id"];
  const headline = summary.current || (running
    ? t("One sec. Waiting for the first event…", "先等一拍，正在等第一条执行记录…")
    : t("No recorded activity", "暂无执行记录"));

  return (
    <section aria-label={t("Run activity", "任务动态")} style={{
      marginBottom: space.lg,
      padding: `${space.md} ${space.lg}`,
      border: `1px solid ${colors.border}`,
      borderRadius: radius.lg,
      background: colors.surface,
      fontSize: typo.xs,
    }}>
      <div style={{ color: colors.textSecondary, fontSize: typo.xs }}>{running ? t("Live activity", "实时动态") : t("Activity", "执行动态")}</div>
      <div role={running ? "status" : undefined} style={{ display: "flex", alignItems: "baseline", gap: space.sm, marginTop: 4, overflowWrap: "anywhere" }}>
        <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: "50%", background: colors.accent, flexShrink: 0 }} />
        <strong style={{ color: colors.text }}>{headline}</strong>
      </div>
      {summary.recent.length > 1 && (
        <ol aria-label={t("Recent steps", "最近步骤")} style={{ margin: `${space.sm} 0 0 ${space.lg}`, paddingLeft: space.lg, display: "grid", gap: 4, color: colors.textSecondary, overflowWrap: "anywhere" }}>
          {summary.recent.slice(0, -1).reverse().map((label, index) => (
            <li key={`${index}-${label}`}>{label}</li>
          ))}
        </ol>
      )}
      {running && connection === "reconnecting" && <div role="status" style={{ marginTop: space.sm, color: colors.warning }}>
        {t("Event connection interrupted; reconnecting. The task may still be running.", "事件连接中断，正在重连；任务可能仍在运行。")}
      </div>}
      {events.length > 0 && <details style={{ marginTop: space.sm }}>
        <summary style={{ cursor: "pointer", color: colors.textSecondary }}>{t("Activity details", "处理详情")}</summary>
        <div style={{ marginTop: space.sm, display: "flex", flexWrap: "wrap", gap: space.sm, color: colors.textTertiary }}>
          <code title={runId}>{runId.slice(0, 8)}</code>
          {summary.completedTools > 0 && <span>{t(`${summary.completedTools} tools completed`, `${summary.completedTools} 次工具调用完成`)}</span>}
          {summary.failedTools > 0 && <span style={{ color: colors.danger }}>{t(`${summary.failedTools} failed`, `${summary.failedTools} 次失败`)}</span>}
          {summary.unknownTools > 0 && <span>{summary.unknownTools} UNKNOWN</span>}
          {summary.tokens !== null && <span>{t(`${summary.tokens.toLocaleString()} tokens in this record`, `此记录含 ${summary.tokens.toLocaleString()} Token`)}</span>}
        </div>
        <ol style={{ maxHeight: 240, overflowY: "auto", paddingLeft: space.lg }}>
          {events.map(event => <li key={event.event_id} style={{ marginTop: space.sm }}>
            <div>{runtimeActivityLabel(event, locale) || event.event_type}</div>
            {fields.map(field => {
              const value = event.payload?.[field];
              return typeof value === "string" && value ? <div key={field} style={{ color: colors.textTertiary, overflowWrap: "anywhere" }}>{field}: {value.slice(0, 240)}</div> : null;
            })}
            {event.event_type.startsWith("model.invocation.") && event.event_type !== "model.invocation.started" && <div style={{ color: colors.textTertiary }}>
              {t("Cost", "费用")}: {measuredUsage(event.payload?.cost_usd, event.payload?.cost_measurement, true)}
              {typeof event.payload?.latency_ms === "number" && Number.isFinite(event.payload.latency_ms) && event.payload.latency_ms >= 0 && <> · {event.payload.latency_ms} ms</>}
            </div>}
          </li>)}
        </ol>
        <button style={btnSecondary} onClick={inspect}>{t("Inspect model input", "检查模型输入")}</button>
      </details>}
    </section>
  );
}


// ChatView


type ChatViewProps = {
  locale?: "en" | "zh";
  conversationId?: string;
  onConversationCreated?: (conversationId: string) => void;
  onDraftChange?: (dirty: boolean) => void;
  onCardClick: (event: RuntimeEventEnvelope) => void;
  onTraceClick: (traceId: string) => void;
  workspaceFile?: { path: string; sha256: string; controller?: string };
  readOnly?: boolean;
  onProposalCreated?: (proposalId: string) => void;
  recoverOriginal?: boolean;
  onOpenWork?: (runId: string) => void;
  onWorkApproval?: (requestId: string) => void;
  onClearWorkspaceFile?: () => void;
  onOpenPanel?: (panel: "models" | "editor" | "workflow") => void;
};

export function ChatView(props: ChatViewProps) {
  const connectionVersion = useRuntimeConfigVersion();
  const opened = useRef<{ version: number; id: string } | null>(null);
  const { conversationId, onConversationCreated } = props;
  const onCreated = useCallback((id: string) => {
    if (!conversationId) opened.current = { version: connectionVersion, id };
    onConversationCreated?.(id);
  }, [conversationId, connectionVersion, onConversationCreated]);
  // The server's first conversation ID is assigned to the same composer.
  const isFirstConversation = opened.current?.version === connectionVersion && opened.current.id === conversationId;
  return <ChatSession key={JSON.stringify([connectionVersion, isFirstConversation ? "" : conversationId || ""])} {...props} onConversationCreated={onCreated} />;
}

function ChatSession({
  conversationId, onConversationCreated, onCardClick, onTraceClick,
  workspaceFile, onDraftChange, readOnly = false, onClearWorkspaceFile, onProposalCreated, onOpenPanel, locale = "en",
  recoverOriginal = false, onOpenWork, onWorkApproval,
}: ChatViewProps) {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  // All state from EntityStore
  const messages = useMessages(conversationId || "");
  const activeTasks = useActiveTasks();
  const models = useModels();
  const modelCatalogStatus = useModelCatalogStatus();
  const needsModel = modelCatalogStatus === "ready" && !models.some(model => model.state === "enabled");
  const nodes = useNodes();
  const hydrated = useStoreHydrated();

  const [localMessages, setLocalMessages] = useState<Array<{
    id: string; role: string; content: string; timestamp: string; traceId?: string; runId?: string; modelId?: string; providerId?: string; runtimeStatus?: string; proposalId?: string; cards?: RuntimeEventEnvelope[];
  }>>([]);
  const [loading, setLoading] = useState(false);
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [temporaryMemory, setTemporaryMemory] = useState(false);
  const [memorySuggestion, setMemorySuggestion] = useState<MemorySuggestion | null>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [composerDraft, setComposerDraft] = useState(false);
  const [memoryNotice, setMemoryNotice] = useState("");
  const hasDraft = composerDraft || memorySuggestion !== null;
  useEffect(() => { onDraftChange?.(hasDraft); }, [hasDraft, onDraftChange]);
  useEffect(() => () => onDraftChange?.(false), [onDraftChange]);
  const [streaming, setStreaming] = useState(false);
  const [liveEvents, setLiveEvents] = useState<RuntimeEventEnvelope[]>([]);
  const [activeRunId, setActiveRunId] = useState("");
  // Persist only the request handle and a draft fingerprint for this original tab.
  const [chatStorageKey] = useState(() => recoverOriginal
    ? JSON.stringify(["apeir.chat.original", getConfig().url, conversationId ?? "new"]) : undefined);
  const workStorageKey = chatStorageKey && `${chatStorageKey}:work`;
  const [pendingChat, setPendingChat] = useState(() => readOriginalRequest(chatStorageKey));
  const [confirmedDraft, setConfirmedDraft] = useState<OriginalRequest>();
  const [lookingUp, setLookingUp] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [workResult, setWorkResult] = useState<{ id?: string; approvalId?: string; message: string }>();
  const workSubmission = useRef<OriginalRequest | null>(null);
  const workBusy = useRef(false);
  const recoveryInFlight = useRef(false);
  const [eventConnection, setEventConnection] = useState<"connecting" | "live" | "reconnecting">("connecting");
  const [activityHistory, setActivityHistory] = useState<{ runId: string; events: RuntimeEventEnvelope[]; loading: boolean; error: boolean } | null>(null);
  const historyRequest = useRef(0);
  const [contextView, setContextView] = useState<{ runId: string; controller: string } | null>(null);
  const inspectContext = (runId: string) => setContextView({ runId, controller: getConfig().url });
  const messagesRef = useRef<HTMLDivElement>(null);
  const followMessages = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const subscriptionRef = useRef<ReturnType<typeof subscribeRunEvents> | null>(null);
  const active = useRef(true);
  const [connection] = useState(captureRuntimeConnection);
  const currentView = useCallback(() => {
    try { connection(); return active.current; } catch { return false; }
  }, [connection]);
  const recordStoppedWait = useCallback((runId: string) => {
    if (!runId) return;
    setLocalMessages((prev) => prev.some(message => message.id === `stopped_wait_${runId}`) ? prev : [...prev, {
      id: `stopped_wait_${runId}`,
      role: "system",
      content: locale === "zh"
        ? "已停止等待。尚未确认 Runtime 取消，原始请求可能仍在执行或产生费用。再次提交前，请先查看原始执行记录。"
        : "Stopped waiting. Runtime cancellation is unconfirmed; the original request may still be running or incur cost. Inspect its recorded activity before submitting it again.",
      timestamp: new Date().toISOString(),
      runId,
    }]);
  }, [locale]);
  const inspectActivity = async (runId: string) => {
    if (!currentView()) return;
    const request = ++historyRequest.current;
    setActivityHistory({ runId, events: [], loading: true, error: false });
    try {
      const page = await fetchRunEvents(runId, 0);
      if (!currentView() || request !== historyRequest.current) return;
      setActivityHistory({ runId, events: page.events as RuntimeEventEnvelope[], loading: false, error: false });
    } catch {
      if (currentView() && request === historyRequest.current) setActivityHistory({ runId, events: [], loading: false, error: true });
    }
  };
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      abortRef.current?.abort();
      subscriptionRef.current?.close();
    };
  }, []);

  useEffect(() => {
    if (!conversationId) {
      setLocalMessages([]);
      return;
    }
    let cancelled = false;
    fetchConversation(conversationId)
      .then((conversation) => {
        if (cancelled || !currentView()) return;
        const { messages: history, next_before_sequence, ...summary } = conversation;
        setHistoryCursor(next_before_sequence ?? null);
        if (summary.temporary_memory) setTemporaryMemory(true);
        entityStore.upsertConversations([summary]);
        entityStore.upsertMessages(history || []);
        setLocalMessages([]);
      })
      .catch((error) => {
        if (!cancelled && currentView()) {
          toast.error(
            "Conversation could not be loaded",
            error instanceof Error ? error.message : "Unknown error",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, currentView]);

  async function loadEarlierMessages() {
    if (!conversationId || !historyCursor || loadingHistory || !currentView()) return;
    setLoadingHistory(true);
    try {
      const page = await fetchConversation(conversationId, historyCursor);
      if (!currentView()) return;
      followMessages.current = false;
      entityStore.upsertMessages(page.messages || []);
      setHistoryCursor(page.next_before_sequence ?? null);
    } catch (error) {
      if (currentView()) toast.error(t("Earlier messages could not be loaded", "无法加载更早的消息"), error instanceof Error ? error.message : undefined);
    } finally {
      if (currentView()) setLoadingHistory(false);
    }
  }

  const terminalChat = useCallback((result: Awaited<ReturnType<typeof runPrompt>>, requestId: string, events: RuntimeEventEnvelope[]) => {
    const failed = result.status === "failed" || result.status === "selected_input_rejected";
    const content = failed ? describeRuntimeFailure(result.message || "", locale) : result.message || (locale === "zh" ? "运行已结束，未返回正文。" : "Runtime completed without a text response.");
    const runId = result.run_id || requestId;
    setLocalMessages(previous => [...previous.filter(item => item.id !== `a_${requestId}`), {
      id: `a_${requestId}`, role: "assistant", content, timestamp: new Date().toISOString(),
      traceId: result.trace_id, runId, modelId: result.model_id, providerId: result.provider_id, runtimeStatus: result.status,
      proposalId: result.result?.proposal_id,
      cards: events.filter(event => event.event_type.startsWith("approval.") || event.event_type.startsWith("artifact.") || event.event_type === "run.failed"),
    }]);
    if (!recoverOriginal && result.status === "waiting_approval" && result.result?.proposal_id) onProposalCreated?.(result.result.proposal_id);
    if (result.conversation_id && result.conversation_id !== conversationId) onConversationCreated?.(result.conversation_id);
  }, [locale, conversationId, onConversationCreated, recoverOriginal, onProposalCreated]);

  const recoverChat = useCallback(async (original: OriginalRequest) => {
    if (!currentView() || recoveryInFlight.current) return;
    recoveryInFlight.current = true;
    setLookingUp(true);
    setRecoveryError("");
    try {
      const result = await fetchOriginalChat(original.id);
      if (!currentView()) return;
      setActiveRunId(result.run_id || original.id);
      if (result.status === "pending") return;
      terminalChat(result, original.id, []);
      rememberOriginalRequest(chatStorageKey, null);
      setPendingChat(null);
      setConfirmedDraft(original);
      if (result.conversation_id === conversationId && conversationId) {
        const { messages: history, ...summary } = await fetchConversation(conversationId);
        if (!currentView()) return;
        entityStore.upsertConversations([summary]);
        entityStore.upsertMessages(history || []);
      }
    } catch (error) {
      if (!currentView()) return;
      setRecoveryError(error instanceof ApiError && error.code === "NOUS_NOT_FOUND"
        ? (locale === "zh" ? "原始请求尚未被确认。可再次查询，或明确重试同一份草稿。" : "The original request is unconfirmed. Check again or explicitly retry the same draft.")
        : (locale === "zh" ? "暂时无法查询原始请求。" : "Could not read the original request yet."));
    } finally {
      recoveryInFlight.current = false;
      if (currentView()) setLookingUp(false);
    }
  }, [chatStorageKey, conversationId, currentView, locale, terminalChat]);

  // On a fresh mount reattach through a read. A transport failure never causes an automatic POST.
  const didRecover = useRef(false);
  useEffect(() => {
    if (didRecover.current || !pendingChat) return;
    didRecover.current = true;
    void recoverChat(pendingChat);
  }, [pendingChat, recoverChat]);

  // Merge store messages with local ephemeral messages
  const persistedReplyRuns = new Set(messages.filter(message => message.role === "assistant").map(message => message.run_id));
  const allMessages = [
    ...messages.map((m) => ({
      id: m.id, role: m.role, content: m.content,
      timestamp: m.created_at, traceId: m.trace_id,
      modelId: m.model_id, providerId: m.provider_id, runtimeStatus: m.runtime_status, runId: m.run_id, proposalId: m.proposal_id, cards: m.cards,
    })),
    ...localMessages.filter(message => message.role !== "assistant" || !message.runId || !persistedReplyRuns.has(message.runId)),
  ].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  // Unrelated Runtime snapshots must not move a reader's chat position.
  const latestMessage = allMessages[allMessages.length - 1];
  const latestEventId = liveEvents.at(-1)?.event_id;
  useEffect(() => {
    const box = messagesRef.current;
    if (box && followMessages.current) box.scrollTop = box.scrollHeight;
  }, [latestMessage?.id, latestMessage?.content, latestMessage?.cards?.length, loading, latestEventId]);


  // Send handler — calls real API, stores real data


  const handleSend = useCallback(async (text: string, attachments: ComposerAttachment[], constraints: ComposerConstraints) => {
    if (!currentView()) return false;
    const unsupported = attachments.length > 0 ? CHAT_ATTACHMENTS_UNAVAILABLE
      : constraints.node_id || (constraints.privacy_level && constraints.privacy_level !== "standard") || constraints.budget_limit_usd !== undefined
        ? CHAT_CONSTRAINTS_UNAVAILABLE : "";
    if (unsupported) {
      setLocalMessages(prev => [...prev, { id: `e_${Date.now()}`, role: "system", content: unsupported, timestamp: new Date().toISOString() }]);
      return false;
    }
    if (workspaceFile?.controller && workspaceFile.controller !== getConfig().url) {
      setLocalMessages(prev => [...prev, { id: `e_${Date.now()}`, role: "system", content: "Controller changed; remove the original file reference before continuing.", timestamp: new Date().toISOString() }]);
      return false;
    }
    const refs = workspaceFile ? [{ path: workspaceFile.path, sha256: workspaceFile.sha256 }] : undefined;
    const mode = readOnly ? "read_only" : constraints.agent_mode ?? (workspaceFile ? "read_only" : "chat");
    const binding = recoverOriginal ? await draftFingerprint(JSON.stringify([text, constraints.model_id, conversationId, mode, refs, temporaryMemory])) : undefined;
    const fingerprint = recoverOriginal ? await draftFingerprint(text) : undefined;
    if (!currentView()) return false;
    if (pendingChat && (!binding || binding !== pendingChat.binding)) {
      setRecoveryError(locale === "zh" ? "请先查询原请求，或按原草稿、模型和文件引用重试。" : "Check the original request or retry with its original draft, model and file reference.");
      return false;
    }
    if (abortRef.current && !abortRef.current.signal.aborted) recordStoppedWait(activeRunId);
    followMessages.current = true;
    const original = pendingChat ?? { id: crypto.randomUUID(), fingerprint, binding };
    const requestId = original.id;
    if (recoverOriginal) {
      didRecover.current = true;
      rememberOriginalRequest(chatStorageKey, original);
      setPendingChat(original);
      setRecoveryError("");
    }
    const userMsg = { id: `u_${requestId}`, role: "user", content: text, timestamp: new Date().toISOString() };
    setLocalMessages(prev => [...prev.filter(item => item.id !== userMsg.id), userMsg]);
    setLoading(true);
    setStreaming(true);
    setLiveEvents([]);
    setEventConnection("connecting");
    setActiveRunId(requestId);

    abortRef.current?.abort();
    subscriptionRef.current?.close();
    const controller = new AbortController();
    abortRef.current = controller;
    const isCurrent = () => currentView() && abortRef.current === controller && !controller.signal.aborted;
    const appendEvent = (event: RuntimeEventEnvelope) => {
      if (!isCurrent()) return;
      setLiveEvents(current => {
        if (current.some(item => item.event_id === event.event_id)) return current;
        return [...current, event].sort((a, b) => a.sequence - b.sequence).slice(-80);
      });
    };
    const subscription = subscribeRunEvents(requestId, event => appendEvent(event as RuntimeEventEnvelope), {
      intervalMs: 500, onStatus: status => { if (isCurrent()) setEventConnection(status); },
    });
    subscriptionRef.current = subscription;

    try {
      const result = await runPrompt(text, constraints.model_id, conversationId, mode,
        controller.signal, requestId, refs, ...(temporaryMemory ? [true] as const : []));
      if (!isCurrent()) return false;
      if (result.status === "pending") return false;
      if (result.status === "memory_suggestion" && result.data?.memory_suggestion) {
        if (recoverOriginal) {
          rememberOriginalRequest(chatStorageKey, null);
          setPendingChat(null);
        }
        setLocalMessages(prev => prev.filter(item => item.id !== userMsg.id));
        setActiveRunId("");
        setMemoryNotice("");
        setMemorySuggestion(result.data.memory_suggestion);
        return true;
      }
      let terminalEvents: RuntimeEventEnvelope[] = [];
      try {
        const page = await fetchRunEvents(requestId, 0);
        if (!isCurrent()) return false;
        terminalEvents = page.events as RuntimeEventEnvelope[];
        terminalEvents.forEach(appendEvent);
      } catch {
        // The response remains authoritative if telemetry replay is unavailable.
      }
      if (!isCurrent()) return false;
      terminalChat(result, requestId, terminalEvents);
      if (recoverOriginal) {
        rememberOriginalRequest(chatStorageKey, null);
        setPendingChat(null);
      }
      return result.status !== "selected_input_rejected";
    } catch (err: unknown) {
      if (!isCurrent() || (err instanceof Error && err.name === "AbortError")) return false;
      if (recoverOriginal && err instanceof ApiError && ["NOUS_UNAUTHENTICATED", "NOUS_FORBIDDEN", "NOUS_UNAUTHORIZED"].includes(err.code)) {
        rememberOriginalRequest(chatStorageKey, null);
        setPendingChat(null);
      }
      setLocalMessages(prev => [...prev, {
        id: `e_${Date.now()}`, role: "system",
        content: (locale === "zh" ? "请求失败 · " : "Error: ") + describeRuntimeFailure(err instanceof Error ? err.message : "", locale),
        runId: requestId, timestamp: new Date().toISOString(),
      }]);
      return false;
    } finally {
      subscription.close();
      if (subscriptionRef.current === subscription) subscriptionRef.current = null;
      if (abortRef.current === controller) {
        abortRef.current = null;
        if (currentView()) { setLoading(false); setStreaming(false); }
      }
    }
  }, [conversationId, workspaceFile, readOnly, currentView, activeRunId, recordStoppedWait, locale, temporaryMemory, recoverOriginal, pendingChat, chatStorageKey, terminalChat]);

  async function handleRunWork(text: string, constraints: ComposerConstraints) {
    if (!currentView() || loading || workBusy.current) return false;
    if (pendingChat) {
      setWorkResult({ message: t("Check the original Chat request before starting Work.", "请先查询原始对话请求，再启动任务。") });
      return false;
    }
    if (workspaceFile) {
      setWorkResult({ message: t("Remove the selected file reference to start Work. Work uses its own governed workspace tools.", "请先移除所选文件引用。任务通过各自受治理的工作区工具读取文件。") });
      return false;
    }
    workBusy.current = true;
    setLoading(true);
    try {
      const payload = {
        objective: text, preferred_model: constraints.model_id,
        read_only: readOnly || constraints.agent_mode === "read_only",
        conversation_id: conversationId,
      };
      const fingerprint = await draftFingerprint(JSON.stringify(payload));
      if (!currentView()) return false;
      const remembered = workSubmission.current ?? readOriginalRequest(workStorageKey);
      if (remembered && (!fingerprint || remembered.fingerprint !== fingerprint)) {
        setWorkResult({ message: t("An original Work request is unconfirmed. Return to its draft to continue it.", "有一个原始任务尚未确认，请恢复原草稿以继续。") });
        return false;
      }
      const original = remembered ?? { id: crypto.randomUUID(), fingerprint };
      workSubmission.current = original;
      rememberOriginalRequest(workStorageKey, original);
      const result = await submitWork({ ...payload, idempotency_key: original.id });
      if (!currentView()) return false;
      if (typeof result.work?.run_id !== "string" || !result.work.run_id) throw new Error(t("Runtime did not return an original Work ID.", "运行时没有返回原始任务编号。"));
      workSubmission.current = null;
      rememberOriginalRequest(workStorageKey, null);
      setWorkResult({ id: result.work.run_id, message: t("Work submitted.", "任务已提交。") });
      return true;
    } catch (error) {
      if (!currentView()) return false;
      const message = error instanceof Error ? error.message : "";
      const approvalId = error instanceof ApiError && error.code === "NOUS_APPROVAL_REQUIRED" && typeof error.details?.approval_request_id === "string"
        ? error.details.approval_request_id : undefined;
      if (error instanceof ApiError && ["NOUS_INVALID_REQUEST", "NOUS_UNAUTHENTICATED", "NOUS_UNAUTHORIZED", "NOUS_FORBIDDEN"].includes(error.code)) {
        workSubmission.current = null;
        rememberOriginalRequest(workStorageKey, null);
      }
      setWorkResult({
        approvalId,
        message: approvalId
          ? t("Review the approval. Then choose Run as Work again to continue the same request.", "请审查审批请求，然后再次选择「作为任务执行」来继续同一请求。")
          : message || t("Work submission was not confirmed.", "任务提交尚未确认。"),
      });
      return false;
    } finally {
      workBusy.current = false;
      if (currentView()) setLoading(false);
    }
  }

  async function saveSuggestedMemory() {
    if (!currentView() || !memorySuggestion || memoryBusy) return;
    setMemoryBusy(true); setMemoryNotice("");
    try {
      await savedMemoryRequest({
        action: "save", ...memorySuggestion, scope: "personal", pinned: false,
      });
      if (!currentView()) return;
      setMemorySuggestion(null);
      setMemoryNotice(t("Saved to Remember me.", "已保存到「记住我」。"));
    } catch (cause) {
      if (currentView()) setMemoryNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (currentView()) setMemoryBusy(false);
    }
  }

  const handleStop = useCallback(() => {
    if (!currentView() || !abortRef.current || abortRef.current.signal.aborted) return;
    abortRef.current.abort();
    subscriptionRef.current?.close();
    recordStoppedWait(activeRunId);
    setStreaming(false);
    setLoading(false);
  }, [activeRunId, currentView, recordStoppedWait]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: colors.bg }}>
      {/* Header */}
      <div style={{
        padding: `${space.md} ${space.xl}`, borderBottom: `1px solid ${colors.borderLight}`,
        background: colors.surface, display: "flex", alignItems: "center", gap: space.md,
      }}>
        <h1 style={{ fontSize: typo.lg, fontWeight: typo.semibold, color: colors.text, margin: 0 }}>APEIR</h1>
        {(!conversationId || temporaryMemory) &&
          <label style={{ fontSize: typo.xs, color: colors.textSecondary }} title={t("This conversation still appears in history.", "对话仍会保存在会话历史中。")}>
            <input type="checkbox" checked={temporaryMemory} disabled={loading || !!conversationId} onChange={event => setTemporaryMemory(event.target.checked)} />
            {t("Skip saved memory", "不使用长期记忆")}
          </label>}
        {readOnly && <span style={{ fontSize: typo.xs, color: colors.textSecondary }}>{t("Read-only collaboration", "只读协作")}</span>}
        {needsModel && !loading && allMessages.length > 0 && onOpenPanel &&
          <button style={btnSecondary} onClick={() => onOpenPanel("models")}>{t("Connect a model", "连接模型")}</button>}
        {activeRunId && <button onClick={() => inspectContext(activeRunId)} style={btnSecondary}>{t("Inspect active input", "查看当前输入")}</button>}
      </div>
      {contextView && <ContextInspector locale={locale} {...contextView} onClose={() => setContextView(null)} />}
      {workspaceFile && <div aria-label="Selected workspace reference" style={{ padding: space.md, overflowWrap: "anywhere", fontSize: typo.xs }}>
        <strong>{workspaceFile.path}</strong>
        <button onClick={onClearWorkspaceFile} style={{ marginLeft: space.sm }}>{t("Remove reference", "移除引用")}</button>
        <details><summary>{t("File reference details", "文件引用详情")}</summary>
          <code>SHA-256 {workspaceFile.sha256}</code><p>{t("File content is not automatically sent. Send uses the saved version and requires current read and transfer permission.", "发送时使用已保存的文件版本，并检查当前读取与传输权限。")}</p>
        </details>
      </div>}

      {/* Messages */}
      <div ref={messagesRef} aria-label={t("Conversation messages", "对话消息")} onScroll={event => { const box = event.currentTarget; followMessages.current = box.scrollHeight - box.scrollTop - box.clientHeight < 48; }} style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: `${space.xl} ${space.xl} 0` }}>
        {historyCursor !== null && <button type="button" style={btnSecondary} disabled={loadingHistory} onClick={() => void loadEarlierMessages()}>
          {loadingHistory ? t("Loading earlier messages…", "正在加载更早的消息…") : t("Load earlier messages", "加载更早的消息")}
        </button>}
        {!hydrated && !readOnly ? (
          <div style={{ padding: space.xl, color: colors.textTertiary, fontSize: typo.sm }}>
            {t("Loading conversation…", "正在加载对话…")}
          </div>
        ) : allMessages.length === 0 ? (
          <div style={{ display: "grid", placeContent: "center", minHeight: "45%", padding: space.xl, textAlign: "center", gap: space.sm }}>
            <h2 style={{ fontSize: typo.xl, fontWeight: typo.medium, color: colors.text }}>{t("What would you like to work on?", "今天想完成什么？")}</h2>
            <p style={{ fontSize: typo.sm, color: colors.textSecondary }}>{needsModel ? t("Connect a model to start a conversation.", "连接模型后即可开始对话。") : readOnly ? t("Ask about a saved project file.", "分析已保存的项目文件。") : t("Ask a question or describe a task.", "提出问题，或描述你的任务。")}</p>
            {!readOnly && onOpenPanel && <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: space.sm }}>
              {needsModel && <button style={btnSecondary} onClick={() => onOpenPanel("models")}>{t("Connect a model", "连接模型")}</button>}
              <button style={btnSecondary} onClick={() => onOpenPanel("editor")}>{t("Open project files", "打开项目文件")}</button>
              <button style={btnSecondary} onClick={() => onOpenPanel("workflow")}>{t("Open Workflow", "打开工作流")}</button>
            </div>}
          </div>
        ) : (
          allMessages.map((msg) => (
            <MessageBubble key={msg.id} msg={msg} onCardClick={onCardClick} onTraceClick={onTraceClick} onContextClick={inspectContext} onActivityClick={inspectActivity} onProposalClick={recoverOriginal ? onProposalCreated : undefined} locale={locale} />
          ))
        )}

        {(loading || (liveEvents.length > 0 && activityHistory?.runId !== activeRunId)) && <RuntimeActivity runId={activeRunId} events={liveEvents} running={loading} connection={eventConnection} locale={locale} inspect={() => inspectContext(activeRunId)} />}
        {activityHistory && <section aria-label={t("Recorded execution activity", "原始执行记录")}>
          <button style={btnSecondary} onClick={() => { historyRequest.current += 1; setActivityHistory(null); }}>{t("Close activity", "关闭记录")}</button>
          {activityHistory.loading ? <p role="status">{t("Loading recorded events…", "正在读取执行记录…")}</p> : activityHistory.error ? <p role="alert">{t("Recorded activity unavailable. The task has not been resubmitted.", "执行记录暂不可读取；未重新提交任务。")}</p> : <>
            <RuntimeActivity runId={activityHistory.runId} events={activityHistory.events} running={false} connection="live" locale={locale} inspect={() => inspectContext(activityHistory.runId)} />
            {!activityHistory.events.length && <p>{t("No recorded events returned.", "未返回执行记录。")}</p>}
            {activityHistory.events.length >= 200 && <p>{t("Showing the first 200 recorded events; use the original Run inspector for further evidence.", "显示前 200 条记录；更多证据请查看原始运行。")}</p>}
          </>}
        </section>}

        {/* Active task cards */}
        {activeTasks.length > 0 && (
          <div style={{ marginBottom: space.lg }}>
            <div style={{ fontSize: typo.xs, fontWeight: typo.semibold, color: colors.textTertiary, textTransform: "uppercase", marginBottom: space.sm }}>Active Tasks</div>
            {activeTasks.slice(0, 5).map((t) => (
              <TaskCard key={t.id} title={t.name || t.id} status={t.status}
                subtitle={`${t.model_id || "auto"} · ${t.steps_reported === false ? "Steps UNKNOWN" : `${t.steps.length} steps`}`}
                progress={t.progress_reported === false ? undefined : t.progress_pct} compact
              />
            ))}
          </div>
        )}


      </div>

      {memorySuggestion && <section aria-label={t("Memory preview", "记忆预览")} style={{ borderTop: `1px solid ${colors.borderLight}`, padding: space.md, overflowWrap: "anywhere" }}>
        <strong>{t("Save this memory?", "保存这条记忆？")}</strong>
        <p>{memorySuggestion.content}</p>
        <button style={btnSecondary} onClick={() => void saveSuggestedMemory()} disabled={memoryBusy}>{t("Save memory", "保存记忆")}</button>{" "}
        <button style={btnSecondary} disabled={memoryBusy} onClick={() => { setMemorySuggestion(null); setMemoryNotice(""); }}>{t("Discard", "放弃")}</button>
      </section>}
      {memoryNotice && <p role="status" style={{ paddingInline: space.md }}>{memoryNotice}</p>}
      {pendingChat && !loading && <div style={{ paddingInline: space.md }}>
        <p role="status">{recoveryError || t("The original response is unconfirmed.", "原始回复尚未确认。")}</p>
        <button type="button" style={btnSecondary} disabled={lookingUp} onClick={() => void recoverChat(pendingChat)}>{t("Check original response", "查询原始回复")}</button>
      </div>}
      {workResult && <div style={{ paddingInline: space.md }}>
        <p role="status">{workResult.message}</p>
        {workResult.id && <button type="button" style={btnSecondary} onClick={() => onOpenWork?.(workResult.id!)}>{t("Open original Work", "打开原始任务")}</button>}
        {workResult.approvalId && <button type="button" style={btnSecondary} onClick={() => onWorkApproval?.(workResult.approvalId!)}>{t("Review Work approval", "审查任务审批")}</button>}
      </div>}
      {/* Composer */}
      <Composer
        locale={locale}
        onDraftChange={setComposerDraft}
        onSend={handleSend}
        onRunWork={onOpenWork ? handleRunWork : undefined}
        confirmedDraft={confirmedDraft}
        onStop={handleStop}
        disabled={(loading && !streaming) || !!memorySuggestion}
        streaming={streaming}
        stopLabel={t("Stop waiting", "停止等待")}
        models={models}
        modelCatalogStatus={modelCatalogStatus}
        nodes={nodes}
        conversationId={conversationId}
        defaultMode={workspaceFile ? "read_only" : "chat"}
        readOnly={readOnly}
        attachmentsSupported={false}
        extendedConstraintsSupported={false}
      />
    </div>
  );
}
