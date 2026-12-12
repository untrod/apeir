/**
 * Composer — Floating chat input with draft persistence, attachments, and constraints.
 *
 * Features:
 *   - Multi-line auto-growing textarea
 *   - Draft auto-save to localStorage per conversation
 *   - File/image/workspace attachments via drag-drop and paste
 *   - Stop waiting button (local request abort, not backend cancellation)
 *   - Model selector, node target, privacy level, budget constraint
 *   - Cmd+Enter to send, Shift+Enter for newline
 */

import React, { useState, useRef, useEffect, useCallback } from "react";
import { colors, typo, radius, shadow, space } from "../design";
import type { Model, Node } from "../store";
import { draftFingerprint } from "../lib/chatContinuity";


// Types


export interface ComposerAttachment {
  id: string;
  name: string;
  kind: "file" | "image" | "workspace";
  size_bytes?: number;
  preview_url?: string;
}

export interface ComposerConstraints {
  group_file_edits?: boolean;
  model_id?: string;
  node_id?: string;
  agent_mode?: "agent" | "read_only" | "chat";
  privacy_level?: "standard" | "sensitive" | "strict";
  budget_limit_usd?: number;
}

export interface ComposerProps {
  locale?: "en" | "zh";
  onSend: (text: string, attachments: ComposerAttachment[], constraints: ComposerConstraints) => boolean | void | Promise<boolean | void>;
  onRunWork?: (text: string, constraints: ComposerConstraints) => Promise<boolean>;
  confirmedDraft?: { fingerprint?: string };
  onStop: () => void;
  disabled: boolean;
  streaming: boolean;
  models: Model[];
  modelCatalogStatus?: "loading" | "ready" | "unavailable";
  nodes: Node[];
  conversationId?: string;
  defaultMode?: NonNullable<ComposerConstraints["agent_mode"]>;
  readOnly?: boolean;
  attachmentsSupported?: boolean;
  extendedConstraintsSupported?: boolean;
  stopLabel?: string;
  onDraftChange?: (dirty: boolean) => void;
}

export const CHAT_ATTACHMENTS_UNAVAILABLE = "File attachment delivery is unavailable. Select a saved file in Workspace instead; the Runtime checks permission before reading it.";
export const CHAT_CONSTRAINTS_UNAVAILABLE = "Node targeting, privacy and per-request budget controls are unavailable in this Chat path. Use the existing governed configuration before sending.";


// Draft persistence


function loadDraft(conversationId?: string): string {
  if (!conversationId) return "";
  try {
    return localStorage.getItem(`nous_draft_${conversationId}`) || "";
  } catch { return ""; }
}

function saveDraft(conversationId: string | undefined, text: string): void {
  if (!conversationId) return;
  try {
    if (text.trim()) {
      localStorage.setItem(`nous_draft_${conversationId}`, text);
    } else {
      localStorage.removeItem(`nous_draft_${conversationId}`);
    }
  } catch { /* quota exceeded — silent fail */ }
}


// Composer


export function Composer({
  locale = "en",
  onSend, onStop, disabled, streaming,
  models, nodes, conversationId, readOnly = false, modelCatalogStatus = "ready",
  attachmentsSupported = true, extendedConstraintsSupported = true,
  stopLabel = "Stop waiting", onDraftChange, onRunWork, confirmedDraft, defaultMode = "chat",
}: ComposerProps) {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const [text, setText] = useState(() => loadDraft(conversationId));
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [constraints, setConstraints] = useState<ComposerConstraints>({});
  const [groupFileEdits, setGroupFileEdits] = useState(false);
  const mode = readOnly ? "read_only" : constraints.agent_mode ?? defaultMode;
  const [showConstraints, setShowConstraints] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [admissionError, setAdmissionError] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const handledConfirmation = useRef<typeof confirmedDraft>();

  useEffect(() => { onDraftChange?.(!!text || attachments.length > 0); }, [text, attachments.length, onDraftChange]);
  useEffect(() => () => onDraftChange?.(false), [onDraftChange]);

  useEffect(() => {
    if (!confirmedDraft || handledConfirmation.current === confirmedDraft) return;
    handledConfirmation.current = confirmedDraft;
    if (!confirmedDraft.fingerprint || !text.trim()) return;
    let current = true;
    void draftFingerprint(text.trim()).then(fingerprint => {
      if (current && fingerprint === confirmedDraft.fingerprint) setText(value => value === text ? "" : value);
    });
    return () => { current = false; };
  }, [confirmedDraft, text]);

  useEffect(() => { saveDraft(conversationId, text); }, [conversationId, text]);

  // Auto-resize
  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 200) + "px"; }
  }, [text]);

  const submit = useCallback(async (asWork: boolean) => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || disabled || streaming || submitting.current) return;
    if (attachments.length > 0 && !attachmentsSupported) {
      setAdmissionError(CHAT_ATTACHMENTS_UNAVAILABLE);
      return;
    }
    if (!extendedConstraintsSupported && (constraints.node_id || (constraints.privacy_level && constraints.privacy_level !== "standard") || constraints.budget_limit_usd !== undefined)) {
      setAdmissionError(CHAT_CONSTRAINTS_UNAVAILABLE);
      return;
    }
    if (constraints.model_id && modelCatalogStatus === "ready" && !models.some(model => model.id === constraints.model_id && model.state === "enabled")) {
      setAdmissionError(locale === "zh" ? "所选模型已不可用。请选择其他模型或切换到自动选择。" : "The selected model is unavailable. Choose another model or Auto.");
      return;
    }
    setAdmissionError("");
    submitting.current = true;
    try {
      const submitted = {
        ...constraints, agent_mode: mode,
        ...(asWork && groupFileEdits && mode !== "read_only" ? { group_file_edits: true } : {}),
      };
      const admission = asWork ? onRunWork?.(trimmed, submitted) : onSend(trimmed, attachments, submitted);
      const confirmed = admission instanceof Promise ? await admission : admission;
      if (confirmed === false) return;
      // Typing a follow-up during the admitted request must keep that draft.
      setText(current => current === text ? "" : current);
      setAttachments(current => current === attachments ? [] : current);
    } catch (error) {
      setAdmissionError(error instanceof Error ? error.message : (locale === "zh" ? "请求未确认，已保留草稿。" : "Request unconfirmed. Your draft was kept."));
    } finally {
      submitting.current = false;
    }
  }, [text, attachments, constraints, mode, groupFileEdits, disabled, streaming, onSend, onRunWork, attachmentsSupported, extendedConstraintsSupported, modelCatalogStatus, models, locale]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit(false);
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit(false);
    }
  };

  // File handling
  const addFiles = useCallback((files: FileList | File[]) => {
    if (!attachmentsSupported) {
      setAdmissionError(CHAT_ATTACHMENTS_UNAVAILABLE);
      return;
    }
    const newAttachments: ComposerAttachment[] = Array.from(files).map((f) => ({
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: f.name,
      kind: f.type.startsWith("image/") ? "image" : "file",
      size_bytes: f.size,
      preview_url: f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined,
    }));
    setAttachments((prev) => [...prev, ...newAttachments]);
  }, [attachmentsSupported]);

  const handlePaste = (e: React.ClipboardEvent) => {
    if (e.clipboardData.files.length > 0) {
      e.preventDefault();
      addFiles(e.clipboardData.files);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const enabledModels = models.filter((m) => m.state === "enabled");
  const selectedMissing = !!constraints.model_id && !enabledModels.some(model => model.id === constraints.model_id);
  const onlineNodes = nodes.filter((n) => n.online);

  return (
    <div
      style={{
        padding: `${space.lg} ${space.xl}`,
        background: `linear-gradient(180deg, transparent 0%, ${colors.bg} 40%)`,
        position: "relative",
      }}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
      {dragOver && (
        <div style={{
          position: "absolute", inset: 0,
          background: `${colors.accentSoft}80`,
          border: `2px dashed ${colors.accent}`,
          borderRadius: radius.lg,
          display: "flex", alignItems: "center", justifyContent: "center",
          zIndex: 10, pointerEvents: "none",
        }}>
          <span style={{ fontSize: typo.md, color: colors.accent, fontWeight: typo.semibold }}>
            {attachmentsSupported ? "Drop files to attach" : "File attachment delivery is unavailable"}
          </span>
        </div>
      )}

      {/* Attachments preview */}
      {attachments.length > 0 && (
        <div style={{ display: "flex", gap: space.sm, flexWrap: "wrap", marginBottom: space.sm }}>
          {attachments.map((att) => (
            <div key={att.id} style={{
              display: "flex", alignItems: "center", gap: space.xs,
              padding: `${space.xs} ${space.sm}`,
              background: colors.surface, border: `1px solid ${colors.border}`,
              borderRadius: radius.md, fontSize: typo.xs,
            }}>
              <span style={{ color: colors.textTertiary }}>{att.kind.toUpperCase()}</span>
              <span style={{ maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {att.name}
              </span>
              <button onClick={() => removeAttachment(att.id)} style={{
                background: "none", border: "none", cursor: "pointer",
                color: colors.textTertiary, fontSize: typo.sm, padding: 0,
              }}>×</button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: space.sm, marginBottom: space.sm }}>
        <select
          aria-label={t("Model", "模型")}
          value={constraints.model_id || ""}
          disabled={streaming || modelCatalogStatus !== "ready"}
          onChange={event => { setConstraints(current => ({ ...current, model_id: event.target.value || undefined })); setAdmissionError(""); }}
          style={{ maxWidth: "100%", padding: `${space.xs} ${space.sm}`, fontSize: typo.xs, fontFamily: typo.font, color: colors.text, background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: radius.md }}
        >
          <option value="">{t("Auto model", "模型 · 自动选择")}</option>
          {selectedMissing && <option value={constraints.model_id} disabled>{constraints.model_id} · {t("unavailable", "不可用")}</option>}
          {enabledModels.map(model => <option key={model.id} value={model.id}>{model.display_name}</option>)}
        </select>
        <select
          value={mode}
          aria-label={t("Mode", "模式")}
          disabled={readOnly || streaming}
          onChange={(e) => setConstraints((c) => ({
            ...c,
            agent_mode: e.target.value as ComposerConstraints["agent_mode"],
          }))}
          style={{
            padding: `${space.xs} ${space.sm}`, fontSize: typo.xs,
            fontFamily: typo.font, color: colors.text,
            background: colors.surfaceHover, border: `1px solid ${colors.border}`,
            borderRadius: radius.sm,
          }}
        >
          <option value="agent">{t("Mode: Agent", "模式 · Agent")}</option>
          <option value="read_only">{t("Mode: Read only", "模式 · 只读")}</option>
          <option value="chat">{t("Mode: Chat only", "模式 · 仅对话")}</option>
        </select>
        {modelCatalogStatus !== "ready" && <span style={{ fontSize: typo.xs, color: colors.textSecondary }}>
          {modelCatalogStatus === "loading" ? t("Loading models…", "正在读取模型名单…") : t("Model list unavailable", "模型名单暂不可用")}
        </span>}
      </div>

      {/* Constraints bar */}
      {extendedConstraintsSupported && showConstraints && (
        <div style={{
          display: "flex", gap: space.sm, flexWrap: "wrap",
          marginBottom: space.sm, padding: space.sm,
          background: colors.surface, borderRadius: radius.md,
          border: `1px solid ${colors.border}`,
        }}>
          {/* Node target */}
          <select
            value={constraints.node_id || ""}
            aria-label="Node target"
            onChange={(e) => setConstraints((c) => ({ ...c, node_id: e.target.value || undefined }))}
            style={{
              padding: `${space.xs} ${space.sm}`, fontSize: typo.xs,
              fontFamily: typo.font, color: colors.text,
              background: colors.surfaceHover, border: `1px solid ${colors.border}`,
              borderRadius: radius.sm,
            }}
          >
            <option value="">Node: Auto</option>
            {onlineNodes.slice(0, 10).map((n) => (
              <option key={n.id} value={n.id}>{n.name}</option>
            ))}
          </select>

          {/* Privacy */}
          <select
            value={constraints.privacy_level || "standard"}
            aria-label="Privacy level"
            onChange={(e) => setConstraints((c) => ({ ...c, privacy_level: e.target.value as ComposerConstraints["privacy_level"] }))}
            style={{
              padding: `${space.xs} ${space.sm}`, fontSize: typo.xs,
              fontFamily: typo.font, color: colors.text,
              background: colors.surfaceHover, border: `1px solid ${colors.border}`,
              borderRadius: radius.sm,
            }}
          >
            <option value="standard">Privacy: Standard</option>
            <option value="sensitive">Privacy: Sensitive</option>
            <option value="strict">Privacy: Strict (local only)</option>
          </select>

          {/* Budget */}
          <input
            type="number"
            placeholder="Budget limit ($)"
            value={constraints.budget_limit_usd ?? ""}
            onChange={(e) => setConstraints((c) => ({ ...c, budget_limit_usd: e.target.value ? parseFloat(e.target.value) : undefined }))}
            style={{
              width: 110, padding: `${space.xs} ${space.sm}`, fontSize: typo.xs,
              fontFamily: typo.font, color: colors.text,
              background: colors.surfaceHover, border: `1px solid ${colors.border}`,
              borderRadius: radius.sm,
            }}
          />
        </div>
      )}

      {/* Input area */}
      <div style={{
        display: "flex", alignItems: "flex-end", gap: space.sm,
        background: colors.surface,
        borderRadius: radius.lg,
        border: `1px solid ${dragOver ? colors.accent : colors.border}`,
        padding: `${space.sm} ${space.sm} ${space.sm} ${space.lg}`,
        boxShadow: shadow.card,
        transition: "border-color 0.15s, box-shadow 0.15s",
      }}>
        <textarea
          ref={inputRef}
          aria-label="Message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={
            attachments.length > 0
              ? t("Add a message about these files...", "补充文件说明…")
              : t("Ask APEIR to plan, execute, or verify...", "描述你想完成的工作…")
          }
          disabled={disabled && !streaming}
          style={{
            flex: 1, border: "none", background: "transparent",
            fontSize: typo.base, fontFamily: typo.font,
            color: colors.text, resize: "none", outline: "none",
            minHeight: 24, maxHeight: 200, lineHeight: typo.relaxed,
            padding: `${space.xs} 0`,
          }}
          rows={1}
        />

        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          {attachmentsSupported && <>
            <button
              onClick={() => fileInputRef.current?.click()}
              title={t("Attach files", "添加文件")}
              style={iconBtnStyle}
            >+</button>
            <input
              ref={fileInputRef} type="file" multiple
              onChange={(e) => e.target.files && addFiles(e.target.files)}
              style={{ display: "none" }}
            />
          </>}

          {/* Constraints toggle */}
          {extendedConstraintsSupported && <button
            onClick={() => setShowConstraints(!showConstraints)}
            title={t("Constraints", "请求设置")}
            style={{
              ...iconBtnStyle,
              background: showConstraints ? colors.accentSoft : "transparent",
              color: showConstraints ? colors.accent : colors.textTertiary,
            }}
          >...</button>}

          {/* Stop / Send */}
          {streaming ? (
            <button
              onClick={onStop}
              title={stopLabel}
              aria-label={stopLabel}
              style={{
                ...iconBtnStyle,
                width: 36, height: 36,
                background: colors.danger, color: colors.textInverse,
                borderRadius: radius.md,
              }}
            >■</button>
          ) : (
            <button
              onClick={() => void submit(false)}
              disabled={disabled || (!text.trim() && attachments.length === 0)}
              title={t("Send (Enter)", "发送（Enter）")}
              style={{
                ...iconBtnStyle,
                width: 36, height: 36,
                background: (text.trim() || attachments.length > 0) ? colors.accent : colors.border,
                color: (text.trim() || attachments.length > 0) ? colors.textInverse : colors.textTertiary,
                borderRadius: radius.md,
                opacity: (text.trim() || attachments.length > 0) ? 1 : 0.5,
              }}
            >↑</button>
          )}
        </div>
      </div>

      {onRunWork && <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: space.md }}>
        <button style={{ ...iconBtnStyle, width: "auto", paddingInline: space.sm }} onClick={() => void submit(true)} disabled={disabled || streaming || !text.trim()}>
          {t("Run as Work", "作为任务执行")}
        </button>
        {mode !== "read_only" && <label style={{ display: "flex", alignItems: "center", gap: space.xs, color: colors.textSecondary, fontSize: typo.xs }}>
          <input type="checkbox" checked={groupFileEdits} disabled={disabled || streaming}
            onChange={event => setGroupFileEdits(event.target.checked)} />
          {t("Review files together", "合并审查文件")}
        </label>}
      </div>}
      {!attachmentsSupported && !admissionError && <details style={{ marginTop: space.sm, fontSize: typo.xs, color: colors.textSecondary }}><summary style={{ cursor: "pointer" }}>{t("File context", "文件上下文")}</summary><p>{t(CHAT_ATTACHMENTS_UNAVAILABLE, "请从项目中选择已保存的文件。发送前仍会检查读取与传输权限，不能直接上传附件。")}</p></details>}
      {admissionError && <div role="alert" style={{ marginTop: space.sm, fontSize: typo.xs, color: colors.danger }}>{admissionError}</div>}

      {/* Footer hint */}
      <div style={{
        textAlign: "center", marginTop: space.sm,
        fontSize: typo.xs, color: colors.textTertiary,
        display: "flex", justifyContent: "space-between",
      }}>
        <span>{t("Enter to send · Shift+Enter new line", "Enter 发送 · Shift+Enter 换行")}</span>
        <span>
          {constraints.budget_limit_usd && ` · Budget: $${constraints.budget_limit_usd}`}
          {constraints.privacy_level === "strict" && " · Privacy: Strict"}
          {constraints.privacy_level === "sensitive" && " · Privacy: Sensitive"}
        </span>
      </div>
    </div>
  );
}

const iconBtnStyle: React.CSSProperties = {
  width: 32, height: 32,
  border: "none", borderRadius: radius.sm,
  cursor: "pointer", fontSize: typo.md,
  display: "flex", alignItems: "center", justifyContent: "center",
  background: "transparent", color: colors.textTertiary,
  transition: "background 0.15s",
};
