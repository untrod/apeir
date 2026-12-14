import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { btnPrimary, btnSecondary, colors, radius, space, typo } from "../design";
import {
  ApiError, approvalAction, captureRuntimeConnection, fetchApprovals, getConfig, fetchDeveloperRuns, fetchRunEvents,
  type DeveloperRun,
  fetchCapabilityAvailability,
  fetchWorkbenchFile,
  fetchWorkbenchFiles,
  previewWorkbenchWrite,
  runWorkbenchProfile,
  searchWorkbench,
  writeWorkbenchFile,
  type CapabilityAvailability,
  type WorkbenchFileEntry,
  type WorkbenchListing,
  type WorkbenchPreview,
  type WorkbenchRunResult,
  type WorkbenchWriteResult,
} from "../lib/api";
import { errorMessage } from "../lib/format";
import { ChatView } from "./ChatView";
import { ContextInspector } from "./ContextInspector";
import { DetailDrawer } from "./DetailDrawer";
import { WorkspaceProposals } from "./WorkspaceProposals";
import type { WorkspaceProposal } from "../lib/api";
import type { RuntimeEventEnvelope } from "../store";
import "./DeveloperWorkbench.css";

type PanelPreferences = { fontSize: number; conversation: boolean; activity: boolean };
const preferenceKey = "apeir.developer.panel.v1";
function preferences(): PanelPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) || "null");
    return { fontSize: [12, 14, 16, 18].includes(saved?.fontSize) ? saved.fontSize : 14,
      conversation: saved?.conversation !== false, activity: saved?.activity !== false };
  } catch { return { fontSize: 14, conversation: true, activity: true }; }
}
type PendingAction = { approvalId: string; controller: string } & (
  { kind: "save"; path: string; content: string; sha256: string }
  | { kind: "run"; profile: string; target: string }
);
type EditorTab = {
  id: number; controller: string; path: string; content: string;
  loadedPath: string; loadedContent: string; sha256: string;
  preview: WorkbenchPreview | null; writeResult: WorkbenchWriteResult | null;
};
const maxEditorTabs = 12;
const tabIsDirty = (tab: EditorTab) => tab.path !== tab.loadedPath || tab.content !== tab.loadedContent;

const panel: React.CSSProperties = {
  background: colors.surface,
  border: `1px solid ${colors.border}`,
  borderRadius: radius.lg,
};

const input: React.CSSProperties = {
  border: `1px solid ${colors.border}`,
  borderRadius: radius.md,
  padding: `${space.sm} ${space.md}`,
  background: colors.surface,
  color: colors.text,
  fontFamily: typo.font,
  fontSize: typo.sm,
};

export type WorkbenchDraft = { path: string; content: string; originalSha256: string };
export function DeveloperWorkbench({ navigation, onOpenEnvironments, onDraftChange, onDraftSnapshot, embeddedConversation = true, onDiscussSavedFile, locale = "en" }: {
  onDiscussSavedFile?: (reference: { path: string; sha256: string; controller: string }) => void; onOpenEnvironments?: () => void; onDraftChange?: (protectedDraft: boolean) => void;
  navigation?: { requestId: string; filePath?: string; newFilePath?: string; proposalId?: string };
  onDraftSnapshot?: (drafts: WorkbenchDraft[]) => void; embeddedConversation?: boolean; locale?: "en" | "zh";
}) {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const [connection] = useState(captureRuntimeConnection);
  const active = useRef(true);
  const assertConnection = useCallback(() => {
    connection();
    if (!active.current) throw new Error("Workspace closed; inspect the original operation before continuing.");
  }, [connection]);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const [listing, setListing] = useState<WorkbenchListing | null>(null);
  const [capabilities, setCapabilities] = useState<CapabilityAvailability | null>(null);
  const [filePath, setFilePath] = useState("");
  const [content, setContent] = useState("");
  const [loadedContent, setLoadedContent] = useState("");
  const [loadedPath, setLoadedPath] = useState("");
  const [loadedSha256, setLoadedSha256] = useState("");
  const [preview, setPreview] = useState<WorkbenchPreview | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Array<{ path: string; line: number; text: string }>>([]);
  const [profile, setProfile] = useState("pytest");
  const [runTarget, setRunTarget] = useState("tests");
  const [runResult, setRunResult] = useState<WorkbenchRunResult | null>(null);
  const [writeResult, setWriteResult] = useState<WorkbenchWriteResult | null>(null);
  const [operationBusy, setBusy] = useState(false);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [collaborationMode, setCollaborationMode] = useState<"ask" | "edit">("ask");
  const [focusProposalId, setFocusProposalId] = useState("");
  const busy = operationBusy || proposalBusy;
  const [error, setError] = useState("");
  const [layout, setLayout] = useState(preferences);
  const [filesOpen, setFilesOpen] = useState(true);
  const editorId = React.useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const review = useRef<HTMLDivElement>(null);
  const folders = useMemo(() => {
    const groups = new Map<string, WorkbenchFileEntry[]>();
    for (const item of listing?.files ?? []) {
      const folder = item.path.slice(0, item.path.lastIndexOf("/") + 1);
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder)!.push(item);
    }
    return groups;
  }, [listing]);
  const columns = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbar.current?.contains(event.target)) toolbar.current?.querySelectorAll("details[open]").forEach(node => { (node as HTMLDetailsElement).open = false; });
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, []);
  const onePopover = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (event.currentTarget.open) toolbar.current?.querySelectorAll("details[open]").forEach(node => { if (node !== event.currentTarget) (node as HTMLDetailsElement).open = false; });
  };
  const [runs, setRuns] = useState<DeveloperRun[]>([]);
  const [contextRuns, setContextRuns] = useState<DeveloperRun[]>([]);
  const [runController, setRunController] = useState(getConfig().url);
  const [contextView, setContextView] = useState<{ runId: string; controller: string } | null>(null);
  const [traceView, setTraceView] = useState<{ traceId: string; controller: string } | null>(null);
  const [events, setEvents] = useState<Partial<RuntimeEventEnvelope>[]>([]);
  const [selectedRun, setSelectedRun] = useState("");
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [reference, setReference] = useState<{ path: string; sha256: string; controller: string }>();
  const [loadedController, setLoadedController] = useState(getConfig().url);
  const eventRead = useRef(0);
  const [conversationId, setConversationId] = useState<string>();
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTab, setActiveTab] = useState<number | null>(null);
  const tabSequence = useRef(0);
  const [closeTarget, setCloseTarget] = useState<number | null>(null);
  useEffect(() => { try { localStorage.setItem(preferenceKey, JSON.stringify(layout)); } catch { /* Preferences are optional. */ } }, [layout]);

  const refresh = useCallback(async () => {
    assertConnection();
    const controller = getConfig().url;
    const [filesResult, capabilityResult, runRecords] = await Promise.allSettled([
      fetchWorkbenchFiles(),
      fetchCapabilityAvailability(), fetchDeveloperRuns(),
    ]);
    assertConnection();
    if (controller !== getConfig().url) throw new Error("Controller changed; reopen the original workspace.");
    if (runRecords.status === "fulfilled") {
      setRuns(runRecords.value.runs.filter(item => item.run_id.startsWith("workbench-")));
      setContextRuns(runRecords.value.runs); setRunController(controller);
    } else setContextRuns([]);
    if (filesResult.status === "fulfilled") setListing(filesResult.value);
    if (capabilityResult.status === "fulfilled") setCapabilities(capabilityResult.value);
    const failure = [filesResult, capabilityResult, runRecords].find((item) => item.status === "rejected");
    if (failure?.status === "rejected") setError(errorMessage(failure.reason, "Workbench data is unavailable."));
  }, [assertConnection]);

  useEffect(() => { void refresh().catch(cause => setError(errorMessage(cause, "Workspace unavailable."))); }, [refresh]);

  // A changed path creates a copy. Never reuse the original version to overwrite another file.
  const writeVersion = filePath.trim() === loadedPath ? loadedSha256 : "";
  const metadata = filePath.trim().toLowerCase() === "workspace.json";
  const dirty = content !== loadedContent || filePath !== loadedPath;
  const protectedDraft = dirty || tabs.some(tab => tab.id !== activeTab && tabIsDirty(tab));
  useEffect(() => { onDraftChange?.(protectedDraft || !!pending || proposalBusy); }, [protectedDraft, pending, proposalBusy, onDraftChange]);
  useEffect(() => {
    onDraftSnapshot?.([
      ...tabs.filter(tab => tab.id !== activeTab && tabIsDirty(tab)).map(tab => ({ path: tab.path, content: tab.content, originalSha256: tab.path.trim() === tab.loadedPath ? tab.sha256 : "" })),
      ...(dirty ? [{ path: filePath, content, originalSha256: writeVersion }] : []),
    ]);
  }, [tabs, activeTab, dirty, filePath, content, writeVersion, onDraftSnapshot]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (protectedDraft || pending || proposalBusy) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [protectedDraft, pending, proposalBusy]);
  const availableProfiles = useMemo(
    () => (listing?.profiles || []).filter((item) => item.available),
    [listing],
  );

  const showEvents = async (runId: string) => {
    const read = ++eventRead.current;
    const controller = getConfig().url; setSelectedRun(runId); setEvents([]);
    try {
      assertConnection();
      const result = await fetchRunEvents(runId, 0, undefined, "include");
      assertConnection();
      if (controller !== getConfig().url) throw new Error("Controller changed; reopen original evidence.");
      if (read === eventRead.current) setEvents(result.events);
    } catch (cause) { if (read === eventRead.current) setError(errorMessage(cause, "Persisted activity is unavailable.")); }
  };

  const showTrace = (traceId: string) => {
    if (loadedController !== getConfig().url) {
      setError("Controller changed; review the original Trace again.");
      return;
    }
    setTraceView({ traceId, controller: loadedController });
  };

  const currentTab = (): EditorTab => ({ id: activeTab ?? 0, controller: loadedController,
    path: filePath, content, loadedPath, loadedContent, sha256: loadedSha256, preview, writeResult });

  const rememberTab = (next: EditorTab) => {
    const original = activeTab === null ? null : currentTab();
    setTabs(value => {
      const retained = value.map(tab => tab.id === original?.id ? original : tab);
      return retained.some(tab => tab.id === next.id) ? retained : [...retained, next];
    });
    setActiveTab(next.id);
  };

  const restoreTab = (tab: EditorTab) => {
    setFilePath(tab.path); setLoadedPath(tab.loadedPath); setContent(tab.content);
    setLoadedContent(tab.loadedContent); setLoadedSha256(tab.sha256);
    setLoadedController(tab.controller); setPreview(tab.preview); setWriteResult(tab.writeResult);
    setReference(undefined); setError("");
    const width = columns.current?.getBoundingClientRect().width || 0;
    if (width > 0 && width < 600) setFilesOpen(false);
    if (profile === "python" || profile === "python-compile" || profile === "node") setRunTarget(tab.path);
  };

  const switchTab = (id: number) => {
    if (busy || pending || closeTarget !== null || id === activeTab) return;
    const tab = tabs.find(item => item.id === id);
    if (!tab) return;
    if (tab.controller !== getConfig().url) { setError("Controller changed; reopen the original file tab."); return; }
    rememberTab(tab); restoreTab(tab);
  };

  const loadFile = async (path: string) => {
    if (!path || busy || pending || closeTarget !== null) return;
    const existing = tabs.map(tab => tab.id === activeTab ? currentTab() : tab).find(tab => tab.controller === getConfig().url && (tab.path === path || tab.loadedPath === path));
    if (existing) { switchTab(existing.id); return; }
    if (tabs.length >= maxEditorTabs) { setError("Close a file tab before opening another; the editor is limited to 12 tabs."); return; }
    const controller = getConfig().url;
    setBusy(true); setError("");
    try {
      assertConnection();
      const file = await fetchWorkbenchFile(path);
      assertConnection();
      if (controller !== getConfig().url) throw new Error("Controller changed; reload the original file.");
      const tab: EditorTab = { id: ++tabSequence.current, controller, path: file.path,
        content: file.content, loadedPath: file.path, loadedContent: file.content,
        sha256: file.sha256, preview: null, writeResult: null };
      rememberTab(tab); restoreTab(tab);
    } catch (cause) {
      setError(errorMessage(cause, "File could not be loaded."));
    } finally { setBusy(false); }
  };

  const newFile = (path?: string) => {
    if (busy || pending || closeTarget !== null) return;
    const existing = path && tabs.find(tab => tab.controller === getConfig().url && (tab.path === path || tab.loadedPath === path));
    if (existing) { switchTab(existing.id); return; }
    if (tabs.length >= maxEditorTabs) { setError("Close a file tab before opening another; the editor is limited to 12 tabs."); return; }
    const taken = new Set([filePath, ...tabs.map(tab => tab.path), ...(listing?.files ?? []).map(item => item.path)]);
    let id = ++tabSequence.current;
    while (!path && taken.has(`untitled-${id}.py`)) id = ++tabSequence.current;
    const tab: EditorTab = { id, controller: getConfig().url, path: path ?? `untitled-${id}.py`,
      content: "", loadedPath: "", loadedContent: "", sha256: "", preview: null, writeResult: null };
    rememberTab(tab); restoreTab(tab);
  };

  useEffect(() => {
    if (activeTab !== null && globalThis.document.activeElement?.getAttribute("role") !== "tab") editor.current?.focus();
  }, [activeTab]);

  const navigationHandled = useRef<string>();
  useEffect(() => {
    if (!navigation || (!navigation.filePath && !navigation.newFilePath) || navigationHandled.current === navigation.requestId || busy || pending || closeTarget !== null) return;
    navigationHandled.current = navigation.requestId;
    if (navigation.filePath) void loadFile(navigation.filePath);
    else newFile(navigation.newFilePath);
  });

  const selectFile = (path: string) => {
    if (path) void loadFile(path); else newFile();
  };

  const closeTab = (id: number, discard = false) => {
    if (busy || pending) return;
    const tab = id === activeTab ? currentTab() : tabs.find(item => item.id === id);
    if (!tab) return;
    if (!discard && tabIsDirty(tab)) { setCloseTarget(id); return; }
    const remaining = tabs.filter(item => item.id !== id);
    setTabs(remaining); setCloseTarget(null);
    if (id === activeTab) {
      const next = [...remaining].reverse().find(tab => tab.controller === getConfig().url);
      setActiveTab(next?.id ?? null);
      restoreTab(next || { id: 0, controller: getConfig().url, path: "", content: "",
        loadedPath: "", loadedContent: "", sha256: "", preview: null, writeResult: null });
    }
  };

  const tabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, id: number) => {
    const index = tabs.findIndex(tab => tab.id === id);
    const nextIndex = event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "ArrowRight" ? (index + 1) % tabs.length
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (nextIndex < 0) return;
    event.preventDefault(); switchTab(tabs[nextIndex].id);
    if (!busy && !pending && closeTarget === null && tabs[nextIndex].controller === getConfig().url) {
      document.getElementById(`${editorId}-tab-${tabs[nextIndex].id}`)?.focus();
    }
  };

  const showPreview = async () => {
    if (!filePath.trim() || metadata || busy || pending || closeTarget !== null) return;
    const controller = getConfig().url;
    setBusy(true); setError("");
    try {
      if (controller !== loadedController) throw new Error("Controller changed; reload the original file.");
      assertConnection();
      const result = await previewWorkbenchWrite(filePath.trim(), content, writeVersion);
      assertConnection();
      if (controller !== getConfig().url) throw new Error("Controller changed; discard this preview.");
      setWriteResult(null); setPreview(result);
    }
    catch (cause) { setError(errorMessage(cause, "Diff preview could not be created.")); }
    finally { setBusy(false); }
  };

  const captureApproval = (cause: unknown, action: PendingAction) => {
    try { assertConnection(); } catch { return false; }
    if (cause instanceof ApiError && cause.code === "NOUS_APPROVAL_REQUIRED" && cause.details?.approval_request_id && action.controller === getConfig().url) {
      setPending({ ...action, approvalId: String(cause.details.approval_request_id) }); return true;
    }
    return false;
  };

  const save = async (reviewed?: Extract<PendingAction, { kind: "save" }>) => {
    if (busy || metadata || !filePath.trim() || !preview || !dirty || closeTarget !== null) return;
    const action = reviewed || { kind: "save" as const, path: filePath.trim(), content, sha256: writeVersion, approvalId: "", controller: loadedController };
    if (action.controller !== getConfig().url) { setError("Controller changed; review the original file again."); return; }
    setBusy(true); setError("");
    try {
      assertConnection();
      const result = await writeWorkbenchFile(action.path, action.content, action.sha256);
      assertConnection();
      if (action.controller !== getConfig().url) throw new Error("Controller changed; inspect the original save outcome.");
      setPreview(null); setFilePath(action.path); setLoadedPath(action.path); setLoadedContent(action.content); setLoadedSha256(result.after_sha256); setPending(null); setReference(undefined);
      setWriteResult(result);
      try { await refresh(); }
      catch { setError(t("File saved. Refresh the project list to see it.", "文件已保存，请刷新项目文件列表。")); }
      await showEvents(result.run_id);
    } catch (cause) {
      if (!captureApproval(cause, action)) setError(`${errorMessage(cause, "Save could not be confirmed.")} Reload original state before repeating; no automatic retry.`);
    } finally { setBusy(false); }
  };

  // A decision can also be made by the workspace owner outside this window.
  // Leaving the pending list proves neither approval nor a successful write.
  const checkPendingSave = async () => {
    if (pending?.kind !== "save" || busy) return;
    setBusy(true); setError("");
    try {
      assertConnection();
      const { approvals } = await fetchApprovals();
      assertConnection();
      const valid = (row: unknown): row is { request_id: string } =>
        !!row && typeof row === "object" && "request_id" in row && typeof row.request_id === "string" && !!row.request_id;
      if (!Array.isArray(approvals) || !approvals.every(valid)) {
        throw new Error(t("Could not verify pending requests.", "无法核实待审批请求。"));
      }
      if (approvals.some(row => row.request_id === pending.approvalId)) {
        setError(t("Still waiting for a human decision. No changes written.", "仍在等待用户审批，文件尚未写入。"));
        return;
      }
      setPending(null); setPreview(null);
      setError(t("This request is no longer pending. Verify the decision and review the draft again before saving.",
        "原请求已不在待审批列表中。请核实审批结果，再重新核对并保存草稿。"));
    } catch (cause) { setError(errorMessage(cause, t("Could not check the original request.", "无法检查原请求。"))); }
    finally { setBusy(false); }
  };

  const decide = async (decision: "approve" | "deny") => {
    if (!pending || busy) return;
    const action = pending; setBusy(true); setError("");
    try {
      if (action.controller !== getConfig().url) throw new Error("Controller changed; review original request again.");
      assertConnection();
      await approvalAction(action.approvalId, decision, assertConnection);
      assertConnection(); setPending(null);
      if (action.controller !== getConfig().url) throw new Error("Controller changed; original request was not resumed.");
      setBusy(false);
      if (decision === "deny" && action.kind === "save") setPreview(null);
      if (decision === "approve") {
        if (action.kind === "save") await save(action); else await run(action);
      }
    } catch (cause) {
      if (cause instanceof ApiError && ["NOUS_FORBIDDEN", "NOUS_UNAUTHENTICATED", "NOUS_HUMAN_APPROVAL_REQUIRED"].includes(cause.code)) {
        setError(t("Approval needs an authorized human session. Keep a copy of your draft before signing in through Operations Console. Check the original request before continuing.",
          "审批需要有权限的用户会话。请先复制保存草稿，再到操作控制台登录。继续前请核对原请求。"));
      } else setError(errorMessage(cause, "Decision could not be confirmed."));
    }
    finally { setBusy(false); }
  };

  const search = async () => {
    if (searchQuery.trim().length < 2 || busy) return;
    setBusy(true); setError("");
    const controller = getConfig().url;
    try {
      assertConnection();
      const result = await searchWorkbench(searchQuery.trim());
      assertConnection();
      if (controller !== getConfig().url) throw new Error("Controller changed; discard original search results.");
      setSearchResults(result.matches);
    }
    catch (cause) { setError(errorMessage(cause, "Workspace search failed.")); }
    finally { setBusy(false); }
  };

  const run = async (reviewed?: Extract<PendingAction, { kind: "run" }>) => {
    if (!profile || busy || !availableProfiles.some(item => item.name === profile)) return;
    const action = reviewed || { kind: "run" as const, profile, target: profile === "cargo-test" ? "" : runTarget.trim(), approvalId: "", controller: loadedController };
    if (action.controller !== getConfig().url) { setError("Controller changed; review original execution again."); return; }
    setBusy(true); setError(""); setRunResult(null);
    try {
      assertConnection();
      const result = await runWorkbenchProfile(action.profile, action.target, 120);
      assertConnection();
      if (action.controller !== getConfig().url) throw new Error("Controller changed; inspect original execution.");
      setRunResult(result); setPending(null); await refresh(); await showEvents(result.run_id);
    } catch (cause) {
      if (!captureApproval(cause, action)) setError(`${errorMessage(cause, "Execution outcome is unavailable.")} Outcome may be UNKNOWN; inspect original events before another execution.`);
    } finally { setBusy(false); }
  };

  const selectProfile = (value: string) => {
    setProfile(value);
    if (value === "pytest" || value === "python-unittest") setRunTarget("tests");
    else if (value === "vitest") setRunTarget(".");
    else if (value === "cargo-test") setRunTarget("");
    else if (filePath) setRunTarget(filePath);
  };

  const proposalDrafts = activeTab === null ? [] : [currentTab(), ...tabs.filter(tab => tab.id !== activeTab)]
    .filter(tab => tab.controller === getConfig().url && tabIsDirty(tab))
    .map(tab => ({ path: tab.path, content: tab.content, expected_sha256: tab.path.trim() === tab.loadedPath ? tab.sha256 : "",
      expected_exists: !!tab.loadedPath && tab.path.trim() === tab.loadedPath }));

  const refreshAppliedFiles = async (proposal: WorkspaceProposal) => {
    const controller = getConfig().url;
    setBusy(true);
    try {
      assertConnection();
      const files = await Promise.all(proposal.files.map(file => fetchWorkbenchFile(file.path)));
      assertConnection();
      if (controller !== getConfig().url) throw new Error("Controller changed; inspect the original file evidence.");
      if (files.some(file => proposal.files.find(item => item.path === file.path)?.after_sha256 !== file.sha256)) {
        throw new Error("Files changed after the verified proposal; reload and review current versions.");
      }
      const original = activeTab === null ? null : currentTab();
      const refreshed = tabs.map(tab => {
        const cached = tab.id === original?.id ? original : tab;
        const file = files.find(item => item.path === cached.path);
        if (!file || cached.controller !== controller || (tabIsDirty(cached) && cached.content !== file.content)) return cached;
        return { ...cached, content: file.content, loadedContent: file.content,
          loadedPath: file.path, sha256: file.sha256, preview: null, writeResult: null };
      });
      setTabs(refreshed);
      const active = refreshed.find(tab => tab.id === activeTab);
      if (active) restoreTab(active);
      await refresh(); await showEvents(proposal.proposal_id);
    } catch (cause) { setError(errorMessage(cause, "Applied files could not be reloaded. Original evidence remains inspectable.")); }
    finally { setBusy(false); }
  };

  const fileButton = (item: WorkbenchFileEntry | typeof searchResults[number], index: number) => (
    <button key={`${item.path}-${index}`} title={item.path} onClick={() => selectFile(item.path)}
      className="project-file" aria-current={item.path === loadedPath ? "page" : undefined} disabled={busy || !!pending}>
      {"line" in item ? `${item.path}:${item.line}` : item.path.split("/").at(-1)}
      {"text" in item && <small>{item.text}</small>}
    </button>
  );

  useEffect(() => {
    if (pending?.kind === "save") review.current?.querySelector<HTMLElement>(".editor-approval")?.focus();
    else if (preview && dirty) review.current?.focus();
  }, [preview, dirty, pending]);

  const approval = pending && <section aria-label="Workbench approval" tabIndex={-1} className="editor-approval">
    <strong>{t("Explicit approval required", "需要独立审批")} · {pending.kind === "save" ? pending.path : `${pending.profile} ${pending.target}`}</strong>
    <details><summary>{t("Request ID", "请求编号")}</summary><code>{pending.approvalId}</code>
      {pending.kind === "save" && <p>{t("If reviewed outside Studio, check the request again before saving.",
        "若已在其他地方处理审批，请刷新审批状态，再核对保存。")}</p>}
    </details>
    <button disabled={busy} style={btnPrimary} onClick={() => void decide("approve")}>
      {t(`Approve once and ${pending.kind}`, pending.kind === "save" ? "批准一次并保存" : "批准一次并运行")}
    </button>
    <button disabled={busy} style={btnSecondary} onClick={() => void decide("deny")}>{t("Deny original request", "拒绝原始请求")}</button>
    {pending.kind === "save" && <button disabled={busy} style={btnSecondary} onClick={() => void checkPendingSave()}>
      {t("Check approval", "刷新审批状态")}
    </button>}
  </section>;

  return <div className={`developer-panel ${embeddedConversation ? "" : "developer-focused"}`}>
    <header className="developer-toolbar" ref={toolbar} onKeyDown={event => {
      if (event.key !== "Escape") return;
      const opened = toolbar.current?.querySelector<HTMLDetailsElement>("details[open]");
      if (opened) { event.preventDefault(); event.stopPropagation(); opened.open = false; opened.querySelector("summary")?.focus(); }
    }}>
      <strong className="developer-project-name">{listing?.workspace.split(/[\\/]/).filter(Boolean).at(-1) || t("Project", "项目")}</strong>
      <details className="developer-popover" onToggle={onePopover}>
        <summary style={{ cursor: "pointer" }}>{t("Project details", "项目详情")}</summary>
        <div className="developer-project-details"><p>{listing?.workspace || t("Loading workspace…", "正在读取项目…")}</p>
        <p>{t("Catalog availability", "能力目录可用项")}: {capabilities ? `${capabilities.summary.available}/${capabilities.summary.registered}` : t("checking…", "正在检查…")}</p>
        <p>{t("File versions and permissions are rechecked before writes. Test execution requires its qualified sandbox.", "写入前重新检查文件版本与权限；测试执行需要合格的隔离环境。")}</p>
      </div></details>
    <details className="developer-popover" onToggle={onePopover}><summary>{t("View", "视图")}</summary><div className="developer-settings">
      <label>{t("Editor size", "编辑器字号")} <select aria-label="Editor font size" value={layout.fontSize} onChange={event => setLayout(value => ({ ...value, fontSize: Number(event.target.value) }))}>{[12, 14, 16, 18].map(size => <option key={size}>{size}</option>)}</select></label>
      {embeddedConversation && <label><input type="checkbox" checked={layout.conversation} onChange={event => setLayout(value => ({ ...value, conversation: event.target.checked }))} />{t(" Collaboration panel", " 协作面板")}</label>}
      <label><input type="checkbox" checked={layout.activity} onChange={event => setLayout(value => ({ ...value, activity: event.target.checked }))} />{t(" Persisted activity", " 历史活动")}</label>
      {onOpenEnvironments && <button onClick={() => { if (protectedDraft || pending) setError("Save or explicitly discard the original drafts before leaving this panel."); else onOpenEnvironments(); }} disabled={busy} style={btnSecondary}>{t("Open environments", "查看环境")}</button>}
      <p>{t("Layout settings grant no permissions. Files stay in the configured workspace; code and containers still require admission and qualified isolation.", "布局设置不授予权限。文件位于当前工作区，执行仍需授权与合格的隔离环境。")}</p>
    </div></details>
    <details className="developer-context" onToggle={onePopover} aria-label="Recorded model input" open={contextView ? true : undefined} style={{ ...panel, padding: space.md }}>
      <summary style={{ cursor: "pointer" }}>{t("Inspect model input", "查看模型输入")}</summary>
      <div className="developer-context-details"><label>{t("Inspect recorded Run", "查看原始运行")} <select aria-label="Recorded input Run" style={{ ...input, maxWidth: "100%" }} value={contextView?.runId || ""} onChange={event => setContextView(event.target.value ? { runId: event.target.value, controller: runController } : null)}>
        <option value="">{t("Select a persisted Run", "选择已保存的运行")}</option>
        {contextRuns.map(item => <option key={item.run_id} value={item.run_id}>{item.run_id} · {item.state}</option>)}
      </select></label>
      <p>{t("Recent canonical Runtime Runs. Non-model or legacy Runs may have no input manifest; missing evidence remains UNKNOWN.", "显示原始运行记录。非模型或旧版运行可能没有输入清单；缺失证据保持 UNKNOWN。")}</p>
      {contextView && <ContextInspector locale={locale} {...contextView} onClose={() => setContextView(null)} />}
      </div>
    </details>

    </header>

    {error && <section role="alert" style={{ ...panel, padding: space.md, color: colors.danger, background: colors.dangerSoft }}>{error}</section>}

    <div ref={columns} className={`developer-columns ${embeddedConversation && layout.conversation ? "with-collaboration" : ""}`}>
      <aside className="developer-file-browser" style={{ ...panel, overflow: "hidden" }}>
        <details open={filesOpen} onToggle={event => setFilesOpen(event.currentTarget.open)}><summary>{t("Project files", "项目文件")}</summary>
        <div style={{ padding: space.md, borderBottom: `1px solid ${colors.borderLight}` }}>
          <div style={{ display: "flex", gap: space.xs }}>
            <input aria-label="Search workspace" value={searchQuery} onChange={(event) => { setSearchQuery(event.target.value); setSearchResults([]); }} onKeyDown={(event) => { if (event.key === "Enter") void search(); }} placeholder={t("Search files", "搜索文件")} style={{ ...input, minWidth: 0, flex: 1 }} />
            <button onClick={() => void search()} disabled={busy || searchQuery.trim().length < 2} style={btnSecondary}>{t("Find", "查找")}</button>
          </div>
          <div style={{ display: "flex", gap: space.xs, marginTop: space.sm }}>
            <button onClick={() => selectFile("")} disabled={busy || !!pending} style={btnSecondary}>{t("New file", "新建文件")}</button>
            <button onClick={() => void refresh().catch(cause => setError(errorMessage(cause, "Refresh failed.")))} disabled={busy} style={btnSecondary}>{t("Refresh", "刷新")}</button>
          </div>
        </div>
        <div style={{ maxHeight: 520, overflow: "auto" }}>
          {searchResults.length ? searchResults.map((item, index) => fileButton(item, index)) : <>
            {folders.get("")?.filter(file => file.path !== "workspace.json").map(fileButton)}
            {[...folders].map(([folder, files]) => folder && <details className="project-folder" key={folder}>
              <summary>{folder} · {files.length}</summary>
              {files.map(fileButton)}
            </details>)}
            {folders.get("")?.some(file => file.path === "workspace.json") && <details className="project-folder">
              <summary>{t("Workspace settings · read-only", "工作区配置 · 只读")}</summary>
              {folders.get("")?.filter(file => file.path === "workspace.json").map(fileButton)}
            </details>}
          </>}
          {!listing?.files.length && <div style={{ padding: space.md, color: colors.textTertiary, fontSize: typo.sm }}>{t("No editable files found.", "暂无可编辑文件。")}</div>}
        </div>
        </details>
      </aside>

      <main className="developer-editor-area" onKeyDown={event => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
        event.preventDefault();
        if (event.repeat || !dirty || pending || busy) return;
        if (preview) review.current?.focus();
        else void showPreview();
      }} style={{ display: "grid", gap: space.md, minWidth: 0 }}>
        <section className="developer-editor-surface" style={{ ...panel, overflow: "hidden" }}>
          <div role="tablist" aria-label="Open workspace files" className="developer-file-tabs">
            {tabs.map(tab => <div key={tab.id} className="developer-file-tab">
              <button id={`${editorId}-tab-${tab.id}`} role="tab" aria-label={tab.id === activeTab ? filePath : tab.path}
                aria-controls={editorId} aria-selected={tab.id === activeTab} tabIndex={tab.id === activeTab ? 0 : -1}
                disabled={busy || !!pending || closeTarget !== null} onClick={() => switchTab(tab.id)} onKeyDown={event => tabKeyDown(event, tab.id)}
                style={{ ...btnSecondary, background: tab.id === activeTab ? colors.accentSoft : colors.surface }}>
                {tab.id === activeTab ? filePath : tab.path}{(tab.id === activeTab ? dirty : tabIsDirty(tab)) ? " •" : ""}
              </button>
              <button aria-label={`Close ${tab.id === activeTab ? filePath : tab.path}`} disabled={busy || !!pending || closeTarget !== null}
                onClick={() => closeTab(tab.id)} style={btnSecondary}>×</button>
            </div>)}
          </div>
          <div role="tabpanel" id={editorId} aria-labelledby={activeTab === null ? undefined : `${editorId}-tab-${activeTab}`}>
          {activeTab === null && <div className="editor-start">
            <span>{t("Choose a project file or create one.", "打开项目文件，或新建一个文件。")}</span>
            <button style={btnPrimary} disabled={busy || !!pending} onClick={() => newFile()}>{t("Create file", "开始新建")}</button>
          </div>}
          <div className="developer-editor-actions" style={{ padding: space.md, borderBottom: `1px solid ${colors.borderLight}`, display: "flex", gap: space.sm, alignItems: "center", flexWrap: "wrap" }}>
            <input disabled={busy || !!pending || activeTab === null} aria-label="Workspace file path" value={filePath} onChange={(event) => { setFilePath(event.target.value); setWriteResult(null); setPreview(null); setReference(undefined); }} placeholder={t("Open or create a file", "打开或新建文件")} style={{ ...input, flex: "1 1 180px", minWidth: 0, fontFamily: typo.mono }} />
            <button onClick={() => { const saved = { path: filePath, sha256: loadedSha256, controller: loadedController }; if (onDiscussSavedFile) onDiscussSavedFile(saved); else { setReference(saved); setLayout(value => ({ ...value, conversation: true })); } }} disabled={busy || !!pending || dirty || !loadedSha256} style={btnSecondary}>{t("Discuss saved file", "讨论已保存文件")}</button>
            <span role="status" style={{ color: dirty ? colors.warning : colors.textTertiary, fontSize: typo.xs }}>{metadata ? t("Read-only · change path to copy", "只读 · 修改路径可另存") : dirty ? t("Unsaved", "未保存") : loadedSha256 ? t("Saved", "已保存") : t("No file selected", "未选择文件")}</span>
            {dirty && !preview && !metadata && <button onClick={() => void showPreview()}
              disabled={busy || !!pending || !filePath.trim()} title={t("Preview diff · Ctrl/⌘ S", "预览差异 · Ctrl/⌘ S")}
              style={btnPrimary}>{writeVersion || !loadedPath ? t("Save…", "保存…") : t("Save as…", "另存为…")}</button>}
          </div>
          {preview && dirty && <div className="editor-review" ref={review} tabIndex={-1}>
            <strong>{t("Review changes", "核对修改")} · {filePath.trim()}</strong>
            <details><summary>{t("File versions", "文件版本")}</summary>
              {preview.before_sha256 || t("New file", "新文件")} → {preview.after_sha256}
            </details>
            <pre>{preview.diff || t("No line differences. Check file versions.", "没有行差异，请核对文件版本。")}</pre>
            {pending?.kind === "save" ? approval : <div style={{ display: "flex", gap: space.sm, flexWrap: "wrap" }}>
              <button onClick={() => void save()} disabled={busy || !!pending} style={btnPrimary}>{t("Save atomically", "确认保存")}</button>
              <button disabled={busy || !!pending} onClick={() => { setPreview(null); editor.current?.focus(); }} style={btnSecondary}>{t("Back to editor", "返回编辑")}</button>
            </div>}
          </div>}
          <textarea ref={editor} readOnly={metadata || !!pending} disabled={busy || activeTab === null} aria-label="Code editor" value={content} onChange={(event) => { setContent(event.target.value); setWriteResult(null); setPreview(null); setReference(undefined); }} spellCheck={false} style={{ width: "100%", minHeight: 420, resize: "vertical", border: "none", outline: "none", padding: space.lg, boxSizing: "border-box", background: colors.surface, color: colors.text, fontFamily: typo.mono, fontSize: layout.fontSize, lineHeight: 1.55 }} />
          </div>
        </section>

        {writeResult && <details><summary>{t("Saved", "已保存")} {writeResult.path}</summary>
          <p style={{ overflowWrap: "anywhere" }}>{t("Write run", "写入记录")} {writeResult.run_id}{writeResult.backup_path && ` · Backup: ${writeResult.backup_path}`}</p>
        </details>}

        <section style={{ ...panel, padding: space.md }}><WorkspaceProposals drafts={proposalDrafts}
          disabled={operationBusy || !!pending} onBusyChange={setProposalBusy}
          focusProposalId={navigation?.proposalId || focusProposalId} onApplied={refreshAppliedFiles} /></section>

        <section style={{ ...panel, padding: space.md }}>
          <div style={{ color: colors.text, fontWeight: typo.semibold, marginBottom: space.sm }}>Strict execution</div>
          <div style={{ display: "flex", gap: space.sm, flexWrap: "wrap" }}>
            <select disabled={busy || !!pending} aria-label="Execution profile" value={profile} onChange={(event) => selectProfile(event.target.value)} style={input}>
              {availableProfiles.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
            <input aria-label="Execution target" value={runTarget} onChange={(event) => setRunTarget(event.target.value)} disabled={busy || !!pending || profile === "cargo-test"} placeholder={t("workspace-relative target", "相对于工作区的目标")} style={{ ...input, flex: 1, minWidth: 0, fontFamily: typo.mono }} />
            <button onClick={() => void run()} disabled={busy || !!pending || protectedDraft || !availableProfiles.some(item => item.name === profile) || (profile !== "cargo-test" && !runTarget.trim())} style={btnPrimary}>{t("Run in sandbox", "在沙箱中运行")}</button>
          </div>
          <div style={{ color: colors.textTertiary, fontSize: typo.xs, marginTop: space.sm }}>{t("Installed profiles are not authorization or proof of isolation. Fixed profiles only, network disabled; missing strict sandbox fails closed. Save changes before running.", "运行前请保存修改。仅使用已授权的固定配置并禁用网络；没有合格的强隔离环境时拒绝执行。")}</div>
          {runResult && <pre style={{ margin: `${space.md} 0 0`, maxHeight: 300, overflow: "auto", padding: space.md, borderRadius: radius.md, background: colors.bg, color: runResult.ok ? colors.text : colors.danger, fontFamily: typo.mono, fontSize: typo.xs, whiteSpace: "pre-wrap" }}>{`run ${runResult.run_id}\nexit ${runResult.exit_code}\n${runResult.test_outcome ? `tests ${runResult.test_outcome}\n` : ""}${runResult.artifact_id ? `artifact ${runResult.artifact_id}\n` : ""}${runResult.stdout}${runResult.stderr ? `\n${runResult.stderr}` : ""}`}</pre>}
        </section>
      </main>
      {embeddedConversation && <aside hidden={!layout.conversation} className="developer-collaboration" aria-label="Workspace collaboration"><div className="developer-activity"><button style={btnSecondary} aria-pressed={collaborationMode === "ask"} disabled={busy} onClick={() => setCollaborationMode("ask")}>{t("Ask", "只读分析")}</button><button style={btnSecondary} aria-pressed={collaborationMode === "edit"} disabled={busy} onClick={() => setCollaborationMode("edit")}>{t("Edit", "审查提案")}</button></div><p>{t("File references grant no authority. Edit prepares proposals for human review; execution and tests still require their own admission and backend.", "编辑模式只生成待审查的提案，不授予文件写入或测试执行权限。")}</p><ChatView locale={locale} conversationId={conversationId} onConversationCreated={setConversationId} workspaceFile={reference} onClearWorkspaceFile={() => setReference(undefined)} readOnly={collaborationMode === "ask"} onProposalCreated={setFocusProposalId} onCardClick={event => { const runId = String(event.payload?.run_id || event.metadata?.run_id || ""); if (runId) void showEvents(runId); }} onTraceClick={showTrace} /></aside>}
    </div>
    {closeTarget !== null && <section role="alert" style={{ ...panel, padding: space.md }}><p>Unsaved changes in {closeTarget === activeTab ? filePath : tabs.find(tab => tab.id === closeTarget)?.path}. Keep editing or explicitly discard this draft before closing.</p><button style={btnSecondary} onClick={() => setCloseTarget(null)}>{t("Keep editing", "继续编辑")}</button><button style={btnSecondary} onClick={() => closeTab(closeTarget, true)}>{t("Discard draft and close", "放弃草稿并关闭")}</button></section>}
    {pending?.kind === "run" && approval}
    {layout.activity && <details className="developer-history" open={embeddedConversation || !!selectedRun}><summary>{t("Workspace activity", "工作区活动")}</summary><section aria-label="Workspace persisted activity" style={{ ...panel, padding: space.md }}><h3>{t("Workspace activity", "工作区活动")}</h3><p>{t("Actual EventStream file changes and executions, not keystrokes or monitoring of other applications. File content is not automatically sent to a model.", "显示已记录的文件变更与执行事件；不记录按键、不监控其他应用，也不自动发送文件内容。")}</p><div className="developer-activity">{runs.length ? runs.map(item => <button key={item.run_id} onClick={() => void showEvents(item.run_id)} style={btnSecondary}>{item.task_id} · {item.state}</button>) : <p>{t("No persisted workspace operations.", "尚无工作区操作记录。")}</p>}</div>{selectedRun && <p>Run {selectedRun}</p>}{events.map((event, index) => <details key={event.event_id || index}><summary>{event.sequence} · {event.event_type} · {event.timestamp}</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(event.payload, null, 2)}</pre></details>)}</section></details>}
    {traceView && traceView.controller === getConfig().url && <DetailDrawer view={{ kind: "trace", traceId: traceView.traceId }} onClose={() => setTraceView(null)} />}
  </div>;
}
