import React from "react";
import { btnSecondary, colors, radius, space, typo } from "../design";
import { runtimeActivityLabel, summarizeRuntimeActivity } from "../lib/runtimeActivity";
import { measuredUsage } from "../lib/usageAccounting";
import type { RunEventStatus } from "../lib/api";
import type { RuntimeEventEnvelope } from "../store";

export function RuntimeActivity({ runId, events, running, connection, locale = "en", inspect }: { runId: string; events: RuntimeEventEnvelope[]; running: boolean; connection: "connecting" | RunEventStatus; locale?: "en" | "zh"; inspect: () => void }) {
  const summary = summarizeRuntimeActivity(events, locale);
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const fields = ["provider_id", "model_id", "requested_model_id", "tool", "tool_call_id", "capability_id", "execution_scope", "agent_invocation_id", "usage_request_id", "receipt_id", "proposal_id", "approval_request_id"];
  const headline = connection === "unavailable" ? t("Activity unavailable for this session", "当前会话无法查看执行动态") : summary.current || (running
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
      <div style={{ color: colors.textSecondary, fontSize: typo.xs }}>{running && connection !== "unavailable" ? t("Live activity", "实时动态") : t("Activity", "执行动态")}</div>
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
