import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { colors, typo, radius, shadow, space, btnPrimary, btnSecondary } from "../design";
import {
  approvalAction,
  captureRuntimeConnection,
  fetchApprovals,
  fetchArtifact,
  fetchModelObservations,
  fetchNodes,
  fetchTasks,
  fetchTaskTimeline,
  fetchTaskVerification,
  fetchTrace,
  fetchTraceTimeline,
  getConfig,
  getRuntimeConfigVersion,
  inspectWork,
  subscribeRunEvents,
  testModel,
  type RunEventStatus,
} from "../lib/api";
import { useRuntimeConfigVersion, type RuntimeEventEnvelope } from "../store";
import { mergeRecentActivity } from "../lib/runtimeActivity";
import { WorkFileReview } from "./WorkFileReview";
import { RuntimeActivity } from "./RuntimeActivity";
import { ContextInspector } from "./ContextInspector";
import { toast } from "./Toast";
import { useTheme } from "../theme";

export type DrawerView =
  | null
  | { kind: "task"; taskId: string }
  | { kind: "work"; runId: string }
  | { kind: "trace"; traceId: string }
  | { kind: "run"; runId: string }
  | { kind: "node"; nodeId: string }
  | { kind: "approval"; requestId: string }
  | { kind: "artifact"; artifactId: string }
  | { kind: "verification"; taskId: string }
  | { kind: "model-observations"; modelId: string };

interface DetailDrawerProps {
  view: DrawerView;
  onClose: () => void;
  onNavigate?: (view: DrawerView) => void;
  presentation?: "overlay" | "docked";
  suspended?: boolean;
}

export function DetailDrawer({ view, onClose, onNavigate, presentation = "overlay", suspended = false }: DetailDrawerProps) {
  const { locale } = useTheme();
  const docked = presentation === "docked";
  const version = useRuntimeConfigVersion();
  const owner = useMemo(() => ({ view, version: getRuntimeConfigVersion(), current: captureRuntimeConnection() }), [view]);
  const active = owner.version === version;
  useLayoutEffect(() => {
    if (view && !active) onClose();
  }, [view, active, onClose]);
  if (!view || !active) return null;

  return (
    <>
      {!docked && <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 88 }} />}
      <aside
        aria-label={locale === "zh" ? "详情检查器" : "Detail inspector"}
        style={{
          position: docked ? "relative" : "fixed",
          top: docked ? undefined : 44,
          right: 0,
          bottom: docked ? undefined : 104,
          width: docked ? "100%" : 360,
          height: docked ? "100%" : undefined,
          maxWidth: docked ? undefined : "calc(100vw - 48px)",
          background: colors.surface,
          borderLeft: `1px solid ${colors.border}`,
          boxShadow: docked ? undefined : shadow.drawer,
          zIndex: docked ? undefined : 89,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: `${space.lg} ${space.xl}`, borderBottom: `1px solid ${colors.borderLight}` }}>
          <div>
            <div style={{ fontSize: typo.xs, color: colors.textTertiary, textTransform: "uppercase" }}>{locale === "zh" ? "检查器" : "Inspector"}</div>
            <h2 style={{ margin: 0, fontSize: typo.lg, color: colors.text }}>{titleFor(view, locale)}</h2>
          </div>
          <button onClick={onClose} aria-label={locale === "zh" ? "关闭详情" : "Close inspector"} style={{ ...btnSecondary, padding: `${space.xs} ${space.sm}` }}>{locale === "zh" ? "关闭" : "Close"}</button>
        </div>
        <div key={JSON.stringify(view)} style={{ flex: 1, overflowY: "auto", padding: space.xl }}>
          {view.kind === "task" && <TaskDetails taskId={view.taskId} />}
          {view.kind === "work" && <WorkDetails runId={view.runId} suspended={suspended} onNavigate={onNavigate} />}
          {view.kind === "trace" && <TraceDetails traceId={view.traceId} />}
          {view.kind === "run" && <TaskTimelineDetails taskId={view.runId} />}
          {view.kind === "node" && <NodeDetails nodeId={view.nodeId} />}
          {view.kind === "approval" && <ApprovalDetails requestId={view.requestId} current={owner.current} />}
          {view.kind === "artifact" && <ArtifactDetails artifactId={view.artifactId} />}
          {view.kind === "verification" && <VerificationDetails taskId={view.taskId} />}
          {view.kind === "model-observations" && <ModelObservationDetails modelId={view.modelId} current={owner.current} />}
        </div>
      </aside>
    </>
  );
}

function titleFor(view: Exclude<DrawerView, null>, locale: "en" | "zh"): string {
  if (locale === "zh") return ({ task: "任务详情", work: "原始任务", trace: "执行时间线", run: "原始运行记录", node: "节点详情", approval: "审批请求", artifact: "制品", verification: "效果核验", "model-observations": "模型观测" })[view.kind];
  switch (view.kind) {
    case "task": return "Task Details";
    case "work": return "Original Work";
    case "trace": return "Trace Timeline";
    case "run": return "Persisted Run Activity";
    case "node": return "Node Details";
    case "approval": return "Approval Request";
    case "artifact": return "Artifact";
    case "verification": return "Verification";
    case "model-observations": return "Model Observations";
  }
}

function TaskDetails({ taskId }: { taskId: string }) {
  const loader = useCallback(async () => {
    const response = await fetchTasks("", 200);
    return response.tasks?.find((task: any) => task.id === taskId || task.task_id === taskId) || null;
  }, [taskId]);
  const { data, loading, error } = useAsync(loader);

  if (loading) return <LoadingView />;
  if (error) return <ErrorView text={error} />;
  if (!data) return <EmptyView text="Task not found in current runtime window." />;

  return <>
    <ObjectPanel data={data as unknown as Record<string, unknown>} preferred={["id", "task_id", "name", "status", "priority", "model_id", "node_id", "progress_pct", "created_at", "updated_at"]} />
    <h3>Recorded effect verification</h3>
    <VerificationDetails taskId={taskId} />
    <h3>Persisted activity</h3>
    <TaskTimelineDetails taskId={taskId} />
  </>;
}

function WorkDetails({ runId, suspended, onNavigate }: { runId: string; suspended: boolean; onNavigate?: DetailDrawerProps["onNavigate"] }) {
  const { locale } = useTheme();
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const loader = useCallback(async () => {
    const result = await inspectWork(runId);
    if (result.work?.run_id !== runId) throw new Error("Original Work identity mismatch");
    return result;
  }, [runId]);
  const { data, loading, error, reload } = useAsync(loader);
  const [events, setEvents] = useState<RuntimeEventEnvelope[]>([]);
  const [connection, setConnection] = useState<"connecting" | RunEventStatus>("connecting");
  const [finished, setFinished] = useState(false);
  const [technical, setTechnical] = useState(false);
  const [context, setContext] = useState(false);
  const cursor = useRef(0);
  const [controller] = useState(() => getConfig().url);
  const available = !!data?.work;
  const pending = data?.work?.pending_action as Record<string, unknown> | undefined;
  const snapshotApproval = data?.work.state === "WAITING_FOR_APPROVAL" ? pending?.approval_request_id : undefined;
  const recordedTerminal = ["COMPLETED", "FAILED", "CANCELLED"].includes(String(data?.work?.state));

  useEffect(() => {
    if (!available || finished || suspended) return;
    const subscription = subscribeRunEvents(runId, page => {
      setEvents(current => mergeRecentActivity(current, page));
      cursor.current = page[page.length - 1].sequence;
      if (page.some(event => (event.event_type === "work.completed" && event.payload.state === "COMPLETED")
        || (event.event_type === "run.failed" && event.payload.state === "FAILED")
        || (event.event_type === "run.cancelled" && event.payload.state === "CANCELLED"))) {
        subscription.close();
        setFinished(true);
        if (!recordedTerminal) reload();
      } else if (!recordedTerminal && page.some(event => event.event_type === "work.waiting_approval" &&
        (event.payload.proposal_id || event.payload.tool === "run_project_tests") && event.payload.approval_request_id !== snapshotApproval)) {
        reload();
      }
    }, {
      afterSequence: cursor.current, follow: !recordedTerminal, waitForCreation: false,
      onStatus: status => {
        setConnection(status);
        if (status === "unavailable") { cursor.current = 0; setEvents([]); }
      },
    });
    return () => subscription.close();
  }, [available, finished, recordedTerminal, reload, runId, snapshotApproval, suspended]);

  const goal = data?.work?.goal as { objective?: unknown } | undefined;
  const lastWorkState = events.findLast(event => (event.event_type.startsWith("work.") || event.event_type.startsWith("run.")) && typeof event.payload.state === "string");
  const waiting = !suspended && !finished && !recordedTerminal && connection !== "unavailable" &&
    (lastWorkState?.payload.state ?? data?.work.state) === "WAITING_FOR_APPROVAL";
  const approvalId = lastWorkState?.payload.approval_request_id ?? snapshotApproval;
  const fileReview = pending?.recovery_policy === "workspace_proposal" || !!lastWorkState?.payload.proposal_id;
  const testArgs = pending?.tool === "run_project_tests" && pending.approval_request_id === approvalId
    ? pending.arguments as Record<string, unknown> | undefined : undefined;
  const running = !finished && !recordedTerminal && !suspended;
  const observations = data?.work.observations;
  const lastTest = Array.isArray(observations) ? observations.findLast(row =>
    row?.kind === "tool" && row.tool === "run_project_tests") : undefined;
  const receipt = lastTest?.result;
  const outcome = receipt?.test_outcome === "PASS" && lastTest?.ok === true && receipt.exit_code === 0 &&
    receipt.security_grade === "strong_vm" && /^sha256:[a-f0-9]{64}$/.test(receipt.artifact_digest) &&
    /^[a-f0-9]{64}$/.test(receipt.input_snapshot_sha256)
    ? "PASS" : receipt?.test_outcome === "FAIL" ? "FAIL" : "UNKNOWN";
  return <>
    {typeof goal?.objective === "string" && <p style={{ marginTop: 0, overflowWrap: "anywhere" }}>{goal.objective}</p>}
    {loading && events.length === 0 ? <LoadingView /> : error ? <ErrorView text={error} /> : null}
    {(available || events.length > 0) && <RuntimeActivity runId={runId} events={events} connection={connection} running={running} locale={locale} inspect={() => setContext(true)} />}
    {waiting && fileReview && pending?.recovery_policy === "workspace_proposal" && approvalId === snapshotApproval &&
      <WorkFileReview key={String(snapshotApproval)} runId={runId} pending={pending} planId={(data?.work.plan as { plan_id?: string })?.plan_id} />}
    {waiting && testArgs && <p style={{ overflowWrap: "anywhere" }}>{t("Project tests", "项目测试")} · {String(testArgs.profile ?? "UNKNOWN")} · {String(testArgs.target ?? ".")}</p>}
    {waiting && !fileReview && typeof approvalId === "string" && approvalId && onNavigate && <button type="button" style={btnSecondary} onClick={() => onNavigate({ kind: "approval", requestId: approvalId })}>{t("Review approval", "查看审批")}</button>}
    {typeof receipt?.run_id === "string" && receipt.run_id && <section aria-label={t("Recorded test run", "测试运行记录")} style={{ fontSize: typo.sm, overflowWrap: "anywhere", marginBlock: space.md }}>
      <strong>{t("Last recorded test", "上次测试")} · {outcome}</strong>
      <p>{String(receipt.profile ?? "UNKNOWN")} · {String(receipt.target ?? "UNKNOWN")} · {t("Exit", "退出码")} {String(receipt.exit_code ?? "UNKNOWN")}</p>
      <details>
        <summary>{t("Test evidence", "测试证据")}</summary>
        <p>{receipt.run_id}</p>
        <p>{t("Input snapshot", "输入快照")} · {String(receipt.input_snapshot_sha256 ?? "UNKNOWN")}</p>
        <p>{t("Artifact", "制品")} · {String(receipt.artifact_digest ?? "UNKNOWN")}</p>
        {onNavigate && typeof receipt.artifact_digest === "string" && /^sha256:[a-f0-9]{64}$/.test(receipt.artifact_digest) &&
          <button type="button" style={btnSecondary} onClick={() => onNavigate({ kind: "artifact", artifactId: receipt.artifact_digest })}>{t("Check artifact", "核对制品")}</button>}
      </details>
    </section>}
    {context && <ContextInspector runId={runId} controller={controller} locale={locale} onClose={() => setContext(false)} />}
    <details onToggle={event => setTechnical(event.currentTarget.open)}>
      <summary>{t("Original record", "原始记录")}</summary>
      <button type="button" style={btnSecondary} onClick={reload} disabled={loading}>{t("Refresh original Work", "刷新原始任务")}</button>
      {technical && <>
        {data?.work && <ObjectPanel data={data.work} preferred={["run_id", "state", "goal", "result", "last_error"]} />}
        <VerificationDetails taskId={runId} />
        <TaskTimelineDetails taskId={runId} />
      </>}
    </details>
  </>;
}

function TraceDetails({ traceId }: { traceId: string }) {
  const loader = useCallback(async () => {
    const [trace, timeline] = await Promise.allSettled([fetchTrace(traceId), fetchTraceTimeline(traceId)]);
    return {
      trace: trace.status === "fulfilled" ? trace.value : null,
      timeline: timeline.status === "fulfilled" ? timeline.value : null,
      errors: [trace, timeline].flatMap(result => result.status === "rejected" ? [String(result.reason)] : []),
    };
  }, [traceId]);
  const { data, loading, error } = useAsync(loader);

  if (loading) return <LoadingView />;
  if (error) return <ErrorView text={error} />;
  return <ObjectPanel data={{ trace_id: traceId, ...(data || {}) }} />;
}

function NodeDetails({ nodeId }: { nodeId: string }) {
  const loader = useCallback(async () => {
    const response = await fetchNodes();
    return response.find((node: any) => node.id === nodeId || node.node_id === nodeId) || null;
  }, [nodeId]);
  const { data, loading, error } = useAsync(loader);

  if (loading) return <LoadingView />;
  if (error) return <ErrorView text={error} />;
  if (!data) return <EmptyView text="Node not found in current runtime window." />;
  return <ObjectPanel data={data as unknown as Record<string, unknown>} preferred={["id", "node_id", "name", "platform", "arch", "role", "online", "status", "last_seen"]} />;
}

function originalConnection(current: () => void) {
  try { current(); return true; } catch { return false; }
}

function ApprovalDetails({ requestId, current }: { requestId: string; current: () => void }) {
  const [busy, setBusy] = useState(false);
  const loader = useCallback(async () => {
    const response = await fetchApprovals();
    return response.approvals?.find((approval: any) => approval.id === requestId || approval.request_id === requestId) || null;
  }, [requestId]);
  const { data, loading, error, reload } = useAsync(loader);

  const submit = async (action: "approve" | "deny") => {
    if (!originalConnection(current)) return;
    setBusy(true);
    try {
      await approvalAction(requestId, action, current);
      if (!originalConnection(current)) return;
      toast.success(action === "approve" ? "Approved" : "Denied", requestId);
      reload();
    } catch (error) {
      if (!originalConnection(current)) return;
      toast.error("Approval failed", error instanceof Error ? error.message : "Unknown error");
    } finally {
      if (originalConnection(current)) setBusy(false);
    }
  };

  return (
    <div>
      {loading ? <LoadingView /> : error ? <ErrorView text={error} /> : data ? <ObjectPanel data={data as unknown as Record<string, unknown>} /> : <EmptyView text="Approval not found." />}
      <div style={{ display: "flex", gap: space.sm, marginTop: space.lg }}>
        <button disabled={busy || loading || !!error || !data} onClick={() => submit("approve")} style={{ ...btnPrimary, flex: 1, justifyContent: "center", background: colors.success }}>Approve Once</button>
        <button disabled={busy || loading || !!error || !data} onClick={() => submit("deny")} style={{ ...btnSecondary, flex: 1, justifyContent: "center", color: colors.danger, borderColor: colors.danger }}>Deny</button>
      </div>
    </div>
  );
}

function ModelObservationDetails({ modelId, current }: { modelId: string; current: () => void }) {
  const loader = useCallback(() => fetchModelObservations(modelId), [modelId]);
  const { data, loading, error } = useAsync(loader);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<Record<string, unknown> | null>(null);
  const runTest = async () => {
    if (!originalConnection(current)) return;
    setTesting(true);
    try {
      const result = await testModel(modelId);
      if (!originalConnection(current)) return;
      setTestResult(result as unknown as Record<string, unknown>);
      if (result.healthy) toast.success("Model test completed", modelId);
      else toast.error("Model connection failed", result.error || modelId);
    } catch (error) {
      if (!originalConnection(current)) return;
      const message = error instanceof Error ? error.message : "Unknown error";
      setTestResult({ healthy: false, error: message });
      toast.error("Model connection failed", message);
    } finally {
      if (originalConnection(current)) setTesting(false);
    }
  };
  if (loading) return <LoadingView />;
  if (error) return <ErrorView text={error} />;
  return (
    <div>
      <button
        type="button"
        disabled={testing}
        onClick={() => void runTest()}
        style={{ ...btnPrimary, width: "100%", justifyContent: "center", marginBottom: space.lg }}
      >
        {testing ? "Testing..." : "Test Connection"}
      </button>
      {testResult && (
        <div style={{ marginBottom: space.lg }}>
          <ObjectPanel data={testResult} />
        </div>
      )}
      <ObjectPanel data={{ model_id: modelId, ...(data || {}) }} />
    </div>
  );
}

function ArtifactDetails({ artifactId }: { artifactId: string }) {
  const loader = useCallback(() => fetchArtifact(artifactId), [artifactId]);
  const { data, loading, error } = useAsync(loader);
  if (loading) return <LoadingView />;
  if (error) return <ErrorView text={error} />;
  return <ObjectPanel data={data || {}} />;
}

function VerificationDetails({ taskId }: { taskId: string }) {
  const loader = useCallback(() => fetchTaskVerification(taskId), [taskId]);
  const { data, loading, error } = useAsync(loader);
  if (loading) return <LoadingView />;
  if (error) return <ErrorView text={error} />;
  return <>
    <p style={{ color: colors.textSecondary, fontSize: typo.sm }}>Recorded Runtime-service evidence. Evaluation scores and receipts do not establish a physical effect. This view does not acquire a new observation.</p>
    <ObjectPanel data={data || {}} preferred={["verdict", "verified", "committed", "scope", "effect_verification"]} />
  </>;
}

function TaskTimelineDetails({ taskId }: { taskId: string }) {
  const loader = useCallback(() => fetchTaskTimeline(taskId), [taskId]);
  const { data, loading, error } = useAsync(loader);
  if (loading) return <LoadingView />;
  if (error) return <ErrorView text={error} />;
  return <ObjectPanel data={data || {}} />;
}

function ObjectPanel({ data, preferred = [] }: { data: Record<string, unknown>; preferred?: string[] }) {
  const entries = useMemo(() => {
    const keys = [...preferred.filter((key) => key in data), ...Object.keys(data).filter((key) => !preferred.includes(key))];
    return keys.map((key) => [key, data[key]] as const);
  }, [data, preferred]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: space.sm }}>
      {entries.map(([key, value]) => <Field key={key} label={key.replace(/_/g, " ")} value={formatValue(value)} />)}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ border: `1px solid ${colors.borderLight}`, borderRadius: radius.md, padding: space.md, background: colors.bg }}>
      <div style={{ fontSize: typo.xs, color: colors.textTertiary, textTransform: "uppercase", marginBottom: 3 }}>{label}</div>
      <div style={{ fontSize: typo.sm, color: colors.text, wordBreak: "break-word", whiteSpace: "pre-wrap" }}>{value}</div>
    </div>
  );
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function LoadingView() {
  return <div style={{ color: colors.textTertiary, fontSize: typo.sm }}>Loading...</div>;
}

function EmptyView({ text }: { text: string }) {
  return <div style={{ color: colors.textTertiary, fontSize: typo.sm }}>{text}</div>;
}

function ErrorView({ text }: { text: string }) {
  return <div role="alert" style={{ color: colors.danger, fontSize: typo.sm }}>{text}</div>;
}

function useAsync<T>(loader: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setData(null);
    setError(null);
    loader()
      .then((value) => { if (active) setData(value); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loader, revision]);

  return { data, loading, error, reload };
}
