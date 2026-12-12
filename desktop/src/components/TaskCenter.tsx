/**
 * TaskCenter — Complete task management page with timeline, actions, and export.
 *
 * Reads from EntityStore. Supports:
 *   - Filter by status
 *   - Pause / Cancel / Resume / Retry failed steps
 *   - View timeline of task events
 *   - Export task report
 *   - Navigate back to originating conversation
 */

import React, { useState, useMemo } from "react";
import { colors, typo, radius, space, card as cardStyle, btnSecondary, btnPrimary, statusColor } from "../design";
import { useTasks, useActiveTasks, useRuntimeConfigVersion, entityStore, type Task, type TaskStatus } from "../store";
import { ApiError, captureRuntimeConnection, taskAction } from "../lib/api";
import { toast } from "./Toast";
import { Skeleton } from "./Skeleton";
import { useTheme } from "../theme";


// TaskCenter


interface TaskCenterProps {
  onTaskClick: (taskId: string) => void;
  onWorkClick?: (runId: string) => void;
  onTraceClick: (traceId: string) => void;
  onConversationClick?: (conversationId: string) => void;
  onApprovalClick?: (requestId: string) => void;
  onOpenModels?: () => void;
}

export function TaskCenter(props: TaskCenterProps) {
  const version = useRuntimeConfigVersion();
  return <TaskCenterSession key={version} {...props} />;
}
function TaskCenterSession({ onTaskClick, onWorkClick, onTraceClick, onConversationClick, onApprovalClick, onOpenModels }: TaskCenterProps) {
  const { locale } = useTheme();
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const allTasks = useTasks();
  const [filter, setFilter] = useState<string>("all");

  const statusGroups: Record<string, string[]> = {
    running: ["running", "queued", "planned", "waiting", "dispatching", "planning", "verifying", "recovering", "waiting_for_model", "waiting_for_node"],
    needs_input: ["awaiting_approval", "waiting_user", "blocked"],
    completed: ["completed", "completed_with_warnings"],
    failed: ["failed", "failed_verification"],
  };
  const matches = (task: Task, key: string) => key === "all" || statusGroups[key]?.includes(task.status);
  const tabs = [
    { key: "all", label: t("All", "全部"), count: allTasks.length },
    { key: "running", label: t("Active", "进行中"), count: 0 },
    { key: "needs_input", label: t("Needs Input", "需要处理"), count: 0 },
    { key: "completed", label: t("Completed", "已完成"), count: 0 },
    { key: "failed", label: t("Failed", "失败"), count: 0 },
  ].map(tab => ({ ...tab, count: allTasks.filter(task => matches(task, tab.key)).length }));

  const filtered = allTasks.filter(task => matches(task, filter));

  return (
    <div role="region" aria-label={locale === "zh" ? "任务" : "Tasks"} style={{ height: "100%", display: "flex", flexDirection: "column", background: colors.bg }}>
      {/* Header + tabs */}
      <div style={{ padding: `${space.lg} ${space.xl}`, background: colors.surface, borderBottom: `1px solid ${colors.borderLight}` }}>
        <h1 style={{ fontSize: typo.lg, fontWeight: typo.semibold, color: colors.text, margin: 0 }}>{t("Tasks", "任务")}</h1>
        <div style={{ display: "flex", gap: space.sm, marginTop: space.md, flexWrap: "wrap" }}>
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setFilter(tab.key)}
              style={{
                padding: `${space.xs} ${space.md}`,
                borderRadius: radius.full,
                border: `1px solid ${filter === tab.key ? colors.accent : colors.border}`,
                background: filter === tab.key ? colors.accentSoft : "transparent",
                color: filter === tab.key ? colors.accent : colors.textSecondary,
                fontSize: typo.sm, fontWeight: typo.medium,
                fontFamily: typo.font, cursor: "pointer",
              }}
            >
              {tab.label} <span style={{ color: colors.textTertiary, fontWeight: typo.normal }}>{tab.count}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Task list */}
      <div style={{ flex: 1, overflowY: "auto", padding: space.xl }}>
        {allTasks.length === 0 ? (
          <div style={{ textAlign: "center", padding: space.xxxl, color: colors.textTertiary, fontSize: typo.md }}>
            {t("No tasks yet. Send a message in Chat to create one.", "尚无任务。可以从对话开始。")}
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ textAlign: "center", padding: space.xxxl, color: colors.textTertiary, fontSize: typo.md }}>
            {t("No tasks match the current filter.", "没有符合筛选条件的任务。")}
          </div>
        ) : (
          filtered.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              onTaskClick={task.task_kind === "work" && onWorkClick ? () => onWorkClick(task.run_id || task.id) : onTaskClick}
              onTraceClick={onTraceClick}
              onConversationClick={onConversationClick}
              onApprovalClick={onApprovalClick}
              onOpenModels={onOpenModels}
            />
          ))
        )}
      </div>
    </div>
  );
}


// Task Row


function TaskRow({ task, onTaskClick, onTraceClick, onConversationClick, onApprovalClick, onOpenModels }: {
  task: Task;
  onTaskClick: (id: string) => void;
  onTraceClick: (id: string) => void;
  onConversationClick?: (id: string) => void;
  onApprovalClick?: (requestId: string) => void;
  onOpenModels?: () => void;
}) {
  const { locale } = useTheme();
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const [expanded, setExpanded] = useState(false);
  const [acting, setActing] = useState(false);
  const [approvalRequest, setApprovalRequest] = useState("");
  const [current] = useState(captureRuntimeConnection);
  const st = statusColor(task.status);

  const handleAction = async (action: string) => {
    setActing(true);
    try {
      current();
      await taskAction(action, task.id);
      current();
      setApprovalRequest("");
      // Status changes arrive via runtime events — do NOT optimistically mutate local state.
      // entityStore.updateTaskStatus() removed per RC9 state ownership audit.
      toast.success(`Task ${action} requested`, `Task ${task.id.slice(0, 12)}... awaiting confirmation`);
    } catch (err) {
      try { current(); } catch { return; }
      if (err instanceof ApiError && err.code === "NOUS_APPROVAL_REQUIRED" && typeof err.details?.approval_request_id === "string") {
        setApprovalRequest(err.details.approval_request_id);
        return;
      }
      toast.error("Action failed", err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  };

  const awaitingWorkApproval = task.task_kind === "work" && task.status === "awaiting_approval";
  const canCancel = awaitingWorkApproval || ["created", "queued", "planning", "dispatching", "running", "waiting_for_model", "waiting_for_node", "waiting_user", "blocked", "recovering", "paused"].includes(task.status);
  const canPause = ["planning", "running", "dispatching", "recovering"].includes(task.status);
  const canResume = task.recoverable && (awaitingWorkApproval || task.status === "paused" || task.task_kind === "work" && task.status === "waiting_user");
  const canRetry = task.status === "failed" && task.recoverable && task.task_kind !== "work";
  const navigate = (action: () => void) => { try { current(); action(); } catch { /* The retired view cannot retarget a new Controller. */ } };

  return (
    <div style={{ ...cardStyle, marginBottom: space.md }}>
      {/* Main row */}
      <div role="button" tabIndex={0} aria-expanded={expanded}
        style={{ display: "flex", alignItems: "center", gap: space.md, cursor: "pointer" }}
        onClick={() => setExpanded(value => !value)}
        onKeyDown={event => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (!event.repeat) setExpanded(value => !value);
        }}>
        {/* Status dot */}
        <div style={{ width: 8, height: 8, borderRadius: "50%", background: st.dot, flexShrink: 0 }} />

        {/* Info */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: space.sm }}>
            <span style={{ fontSize: typo.base, fontWeight: typo.semibold, color: colors.text }}>
              {task.name || task.id.slice(0, 12)}
            </span>
            {task.task_kind === "work" && (
              <span style={{ fontSize: typo.xs, color: colors.accent }}>Work</span>
            )}
            <span style={{ padding: `1px ${space.sm}`, borderRadius: radius.full, fontSize: typo.xs, fontWeight: typo.medium, background: st.bg, color: st.text }}>
              {task.status}
            </span>
            {task.priority === "critical" && (
              <span style={{ fontSize: typo.xs, color: colors.danger }}>Critical</span>
            )}
          </div>
          <div style={{ fontSize: typo.xs, color: colors.textSecondary, marginTop: 2 }}>
            {task.model_id || "auto"} · {task.steps_reported === false ? "Steps UNKNOWN" : `${task.steps.length} steps`}
            {task.plan_revision ? ` · plan v${task.plan_revision}` : ""}
            {task.artifact_refs?.length ? ` · ${task.artifact_refs.length} artifacts` : ""}
            {` · ${task.created_at ? new Date(task.created_at).toLocaleString() : "Time UNKNOWN"}`}
            {task.conversation_id && " · from conversation"}
          </div>
        </div>

        {/* Progress */}
        <div style={{ width: 100 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: typo.xs, color: colors.textTertiary, marginBottom: 2 }}>
            <span>Progress</span><span>{task.progress_reported === false ? "UNKNOWN" : `${task.progress_pct}%`}</span>
          </div>
          <div style={{ height: 3, background: colors.borderLight, borderRadius: radius.full, overflow: "hidden" }}>
            {task.progress_reported !== false && <div style={{ height: "100%", width: `${task.progress_pct}%`, background: colors.accent, borderRadius: radius.full, transition: "width 0.3s" }} />}
          </div>
        </div>

        {/* Expand toggle */}
        <span style={{ fontSize: typo.xs, color: colors.textTertiary }}>{expanded ? "▲" : "▼"}</span>
      </div>

      {/* Expanded: steps + actions */}
      {expanded && (
        <div style={{ marginTop: space.md, paddingTop: space.md, borderTop: `1px solid ${colors.borderLight}` }}>
          {task.error && <div style={{ marginBottom: space.md }}>
            {task.task_kind === "work" && task.status === "waiting_user" && task.error.startsWith("MODEL_") ? <>
              <p role="status" style={{ color: colors.warning, fontSize: typo.sm }}>{t("Check the model settings or task instructions, then resume this task.", "请检查模型设置或任务说明，再恢复原任务。")}</p>
              {task.error.startsWith("MODEL_ROUTE_UNAVAILABLE:") && <p style={{ fontSize: typo.sm }}>
                {t("Check the selected model and limits. File and test actions also need tool calling and structured output.", "请核对所选模型和用量限制。修改文件和运行测试还需要工具调用与结构化输出。")}
              </p>}
              {onOpenModels && <button type="button" style={btnSecondary} onClick={() => navigate(onOpenModels)}>{t("Open Models", "打开模型管理")}</button>}
              <details><summary>{t("Technical details", "技术详情")}</summary><p style={{ fontSize: typo.xs, overflowWrap: "anywhere" }}>{task.error}</p></details>
            </> : <p role="alert" style={{ color: colors.danger, fontSize: typo.sm, overflowWrap: "anywhere" }}>{task.error}</p>}
          </div>}
          {/* Steps timeline */}
          {task.steps.length > 0 && (
            <div style={{ marginBottom: space.md }}>
              <div style={{ fontSize: typo.xs, fontWeight: typo.semibold, color: colors.textTertiary, textTransform: "uppercase", marginBottom: space.sm }}>
                Steps
              </div>
              <div style={{ borderLeft: `2px solid ${colors.border}`, marginLeft: 6, paddingLeft: space.md }}>
                {task.steps.map((step) => {
                  const sst = statusColor(step.status);
                  return (
                    <div key={step.step_id} style={{ padding: `${space.xs} 0`, display: "flex", gap: space.sm, alignItems: "flex-start" }}>
                      <div style={{ width: 8, height: 8, borderRadius: "50%", background: sst.dot, flexShrink: 0, marginTop: 3 }} />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: typo.sm, fontWeight: typo.medium, color: colors.text }}>{step.name}</div>
                        {step.error && <div style={{ fontSize: typo.xs, color: colors.danger, marginTop: 1 }}>{step.error}</div>}
                        <div style={{ fontSize: typo.xs, color: colors.textTertiary }}>
                          {step.status} · retries: {step.retry_count}/{step.max_retries}
                          {step.completed_at && ` · ${new Date(step.completed_at).toLocaleString()}`}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {task.current_step && (
            <div style={{ marginBottom: space.md, fontSize: typo.sm, color: colors.textSecondary }}>
              Current: <span style={{ color: colors.text }}>{task.current_step}</span>
            </div>
          )}

          {awaitingWorkApproval && <p style={{ fontSize: typo.sm, color: colors.textSecondary }}>
            {t("Open Work Activity to review the request. After your decision, resume this task to continue.", "打开任务动态审查请求。做出决定后，恢复原任务以继续。")}
          </p>}
          {/* Actions */}
          {approvalRequest && <div style={{ marginBottom: space.md }}>
            <p role="status" style={{ fontSize: typo.sm }}>{t("Review the requested approval, then repeat the task action. Nothing has been resumed automatically.", "请先核对并批准这次操作，再次点击任务操作；系统不会自动恢复执行。")}</p>
            <button disabled={!onApprovalClick || acting} onClick={() => navigate(() => onApprovalClick?.(approvalRequest))} style={btnSecondary}>{t("Review approval", "查看审批")}</button>
          </div>}
          <div style={{ display: "flex", gap: space.sm, flexWrap: "wrap" }}>
            <button onClick={() => navigate(() => onTaskClick(task.id))} style={{ ...btnSecondary, fontSize: typo.xs, padding: `${space.xs} ${space.md}` }}>
              {task.task_kind === "work" ? t("View Work Activity", "查看任务动态") : t("View Details", "查看详情")}
            </button>
            {task.trace_id && task.task_kind !== "work" && (
              <button onClick={() => navigate(() => onTraceClick(task.trace_id!))} style={{ ...btnSecondary, fontSize: typo.xs, padding: `${space.xs} ${space.md}` }}>
                {t("View Trace", "查看调用记录")}
              </button>
            )}
            {task.conversation_id && (
              <button disabled={!onConversationClick} title={onConversationClick ? "Open original conversation" : "Conversation navigation is not connected in this view."} onClick={() => navigate(() => onConversationClick?.(task.conversation_id!))} style={{ ...btnSecondary, fontSize: typo.xs, padding: `${space.xs} ${space.md}`, opacity: onConversationClick ? 1 : 0.5 }}>
                Open Conversation
              </button>
            )}
            {canCancel && (
              <button onClick={() => handleAction("cancel")} disabled={acting} style={{ ...btnSecondary, fontSize: typo.xs, padding: `${space.xs} ${space.md}`, color: colors.danger, borderColor: colors.danger }}>
                Cancel
              </button>
            )}
            {canPause && (
              <button onClick={() => handleAction("pause")} disabled={acting} style={{ ...btnSecondary, fontSize: typo.xs, padding: `${space.xs} ${space.md}` }}>
                Pause
              </button>
            )}
            {canResume && (
              <button onClick={() => handleAction("resume")} disabled={acting} style={{ ...btnPrimary, fontSize: typo.xs, padding: `${space.xs} ${space.md}` }}>
                {task.task_kind === "work" ? t("Resume original task", "恢复原任务") : "Resume"}
              </button>
            )}
            {canRetry && (
              <button onClick={() => handleAction("retry")} disabled={acting} style={{ ...btnPrimary, fontSize: typo.xs, padding: `${space.xs} ${space.md}` }}>
                Retry
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
