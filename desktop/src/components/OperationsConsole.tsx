/** Real runtime operations; every mutation returns to the existing Governance gate. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, captureRuntimeConnection, getConfig, getRuntimeConfigVersion, humanMutation, setConfig, subscribeRuntimeConfig } from "../lib/api";
import { DeveloperWorkbench, type WorkbenchDraft } from "./DeveloperWorkbench";
import { AutomationInspector } from "./AutomationInspector";
import { DeveloperPlatform } from "./DeveloperPlatform";
import { EnvironmentInspector } from "./EnvironmentInspector";
import { useTheme } from "../theme";
import "./OperationsConsole.css";

type Row = Record<string, unknown>;
type Collection = "agents" | "works" | "workflows" | "nodes" | "pairings" | "skills" | "devices" | "approvals" | "grants" | "credential_leases" | "artifacts" | "evidence" | "activity" | "incidents";
export type OperationsSnapshot = Record<Exclude<Collection, "pairings" | "skills">, Row[]> & {
  pairings?: Row[]; skills?: Row[]; skill_diagnostics?: Row[]; skill_catalogs?: Row[]; controller_public_key?: string;
  health: { degraded: boolean; components: Row[] };
  controls: { actions: string[] };
};
type View = Collection | "environments" | "workspace" | "usage" | "automations";
type Human = { subject_id: string; expires_at: number };
const collections: View[] = ["works", "workspace", "usage", "environments", "automations", "nodes", "pairings", "devices", "skills", "approvals", "evidence", "incidents", "agents", "workflows", "grants", "credential_leases", "artifacts", "activity"];
const label = (value: string) => value === "usage" ? "Model Lab / Usage" : value.replaceAll("_", " ");
const text = (row: Row, keys: string[]) => String(keys.map(key => row[key]).find(value => value !== undefined && value !== null) ?? "UNKNOWN");
const rowId = (row: Row) => text(row, ["skill_key", "request_id", "work_id", "node_id", "device_id", "session_id", "grant_id", "lease_id", "run_id", "digest", "incident_id", "sequence"]);
const pkceKey = "apeir.human.pkce";
const record = (value: unknown): Row => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const refs = (value: unknown) => Array.isArray(value) && value.length ? value.map(String).join("\n") : "Not recorded";

// Only presentation preferences belong in Web Storage, never Runtime records or identity.
const layoutKey = "apeir.operations.layout.v1";
type Layout = { tabs: View[]; active: View; inspectorWidth: number; activityOpen: boolean; locale: "en" | "zh" };
const defaultLayout: Layout = { tabs: ["works"], active: "works", inspectorWidth: 380, activityOpen: false, locale: "en" };
function loadLayout(): Layout {
  try {
    const value = record(JSON.parse(localStorage.getItem(layoutKey) || "null"));
    const tabs = Array.isArray(value.tabs) ? [...new Set(value.tabs.filter((item): item is View => collections.includes(item as View)))] : ["works" as View];
    if (!tabs.length) tabs.push("works");
    return { tabs, active: tabs.includes(value.active as View) ? value.active as View : tabs[0], inspectorWidth: typeof value.inspectorWidth === "number" && Number.isFinite(value.inspectorWidth) ? Math.max(280, Math.min(640, value.inspectorWidth)) : 380, activityOpen: value.activityOpen === true, locale: value.locale === "zh" ? "zh" : "en" };
  } catch { return defaultLayout; }
}
const translations: Record<string, string> = {
  "Service session token": "服务会话令牌", "Use a Runtime session, never a Provider API key. Blank keeps the session only for the same address.": "请使用 Runtime 会话令牌，不要输入模型 API 密钥。留空仅保留相同地址的已有会话。",
  "Conflicting installed Skill identities require a reviewed migration. Management is blocked.": "已安装技能存在身份冲突，需要审查迁移方案。管理操作已阻止。",
  automations: "自动化", workspace: "开发者面板", usage: "模型实验室 / 用量", environments: "开发环境", skills: "技能", "Review package": "审查技能包", "Install reviewed package": "安装已审查包", "Load instructions": "读取说明", "Enable": "启用", "Disable": "禁用", "Uninstall": "卸载",
  works: "任务", nodes: "节点", pairings: "节点配对", "Add Node": "添加节点", "Create one-time invitation": "创建一次性邀请", "Confirm Controller identity": "确认 Controller 身份", "Trust this Node once": "信任此节点", devices: "设备", approvals: "审批", evidence: "证据", incidents: "事件处置", agents: "智能体", workflows: "工作流", grants: "授权", credential_leases: "凭据租约", artifacts: "工件", activity: "活动",
  "Workspace resources": "工作区资源", "Search records": "搜索记录", "Refresh": "刷新", "Execution & reality": "执行与现实", "Observe state, inspect evidence, govern the next action.": "观察状态、检查证据、治理下一步动作。", "Sign in as human": "以用户身份登录", "Renew human session": "续期用户会话", "Sign out": "退出登录", "Controller connection": "Controller 连接", "Connect": "连接", "Close details": "关闭详情", "Evidence details": "证据详情", "Activity panel": "活动面板", "Hide activity": "收起活动", "Show activity": "展开活动", "No activity recorded.": "暂无活动记录。", "Waiting for authoritative runtime data.": "等待 Runtime 权威数据。", "No matching records.": "没有匹配的记录。", "Approve Once": "批准一次", "Deny": "拒绝", "Interrupt": "中断", "Reconcile": "核对恢复", "Resume original workflow": "恢复原工作流", "Revoke": "撤销", "Trust": "信任", "Connection": "连接状态", "Resize evidence inspector": "调整证据面板宽度", "System health": "系统健康", "Work": "任务", "Nodes": "节点", "Devices": "设备", "Pending approvals": "待审批", "Raw backend record and diagnostics": "后端原始记录与诊断", "Observe mode · human authentication required for actions": "观察模式 · 操作需要用户认证", "UNKNOWN requires reconciliation. Interrupt prevents future admission; an existing physical effect may still require observation.": "UNKNOWN 需要核对恢复。中断阻止后续准入；已经发生的物理效果仍可能需要观测。",
};

function SkillReview({ skill, enabled, onAction, t }: { skill: Row; enabled: boolean; onAction: (action: string) => void; t: (value: string) => string }) {
  const [reviewed, setReviewed] = useState(false);
  const identityBlocked = skill.identity_status === "AMBIGUOUS";
  const canManage = enabled && !identityBlocked;
  return <section aria-label="Skill package review"><h2>{String(skill.name)}</h2><p>{String(skill.description)}</p><dl className="operations-work-chain"><dt>Source / version</dt><dd>{String(skill.source)} · {String(skill.version)}</dd><dt>Registered catalog</dt><dd>{String(skill.catalog_source || "Not a catalog entry")}</dd><dt>Reviewed package URL / path</dt><dd>{String(skill.package_source || skill.source)}</dd><dt>Content digest</dt><dd>{String(skill.digest)}</dd><dt>Risk / trust</dt><dd>{String(skill.risk)} / {String(skill.trust)}</dd><dt>Requested capabilities</dt><dd>{refs(skill.requested_capabilities)}</dd><dt>Compatibility / dependencies</dt><dd>{String(skill.compatibility)} / {refs(skill.dependencies)}</dd><dt>Artifact evidence</dt><dd>{String(skill.artifact_ref || "Not installed")}</dd></dl><p>Installation and enabled state grant no execution permission. Loading reads instructions only; scripts remain unexecuted. Requested capabilities still need Runtime authorization.</p>
    {identityBlocked && <p role="status">{t("Conflicting installed Skill identities require a reviewed migration. Management is blocked.")}</p>}
    {skill.provider === "catalog" ? <><label><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} /> I reviewed this exact catalog, package source, version, digest and capability request.</label><button disabled={!canManage || !reviewed || !skill.installable} onClick={() => onAction("install")}>{t("Install reviewed package")}</button></> : <div className="operations-controls"><button disabled={!canManage || !skill.enabled} onClick={() => onAction("load")}>{t("Load instructions")}</button><button disabled={!canManage} onClick={() => onAction(skill.enabled ? "disable" : "enable")}>{t(skill.enabled ? "Disable" : "Enable")}</button>{skill.provider === "installed" && <button disabled={!canManage} onClick={() => onAction("remove")}>{t("Uninstall")}</button>}</div>}
  </section>;
}

function SkillCatalogs({ catalogs, enabled, onAction }: { catalogs: Row[]; enabled: boolean; onAction: (action: string, source: string) => void }) {
  const [source, setSource] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  return <section aria-label="Skill catalogs" className="operations-demo"><h2>Skill catalogs</h2><p>Catalogs provide review metadata. Add and refresh acquire only the exact HTTPS catalog URL with your current network permission.</p><form onSubmit={event => { event.preventDefault(); if (confirmed && source) onAction("catalog_add", source); }}><label>Catalog HTTPS URL <input aria-label="Catalog HTTPS URL" type="url" value={source} onChange={event => { setSource(event.target.value); setConfirmed(false); }} required /></label><label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I confirm this exact catalog URL.</label><button disabled={!enabled || !confirmed || !source}>Add catalog</button></form>{catalogs.map(catalog => <div key={String(catalog.source)}><p>{String(catalog.source)}</p><div className="operations-controls">{catalog.remote === true && <button disabled={!enabled} onClick={() => onAction("catalog_refresh", String(catalog.source))}>Refresh catalog</button>}<button disabled={!enabled} onClick={() => onAction("catalog_remove", String(catalog.source))}>Remove catalog</button></div></div>)}</section>;
}

function WorkEvidence({ work }: { work: Row }) {
  const provenance = record(work.provenance);
  const receipt = record(record(work.result_summary).remote_execution_receipt);
  const verification = record(work.effect_verification);
  const fields = [
    ["Goal / intent", text(work, ["intent"])],
    ["AgentSession", text(provenance, ["agent_session_id"])],
    ["Plan", text(provenance, ["plan_id"])],
    ["Workflow", text(provenance, ["workflow_run_id"])],
    ["Authorization", text(record(work.execution_arguments), ["authorization_id"])],
    ["Operation", text(provenance, ["operation_id"])],
    ["Capability", text(work, ["execution_capability"])],
    ["Target resource", text(work, ["target_resource_id"])],
    ["Assigned Node", text(work, ["assigned_node"])],
    ["Receipt operation", text(receipt, ["operation_id"])],
    ["Independent observation IDs", refs(verification.observation_ids)],
    ["Effect verification", text(verification, ["verdict"])],
    ["Work state", text(work, ["state"])],
    ["Input artifacts", refs(work.input_artifacts)],
    ["Output artifacts", refs(work.output_artifacts)],
    ["Evidence references", refs(work.evidence_refs)],
  ];
  return <section className="operations-work-chain" aria-label="Work execution chain"><h2>Work execution chain</h2><p>Values from the selected backend record. Receipt and observation are separate evidence; missing values remain UNKNOWN.</p><dl>{fields.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl></section>;
}

export function OperationsConsole({ onOpenStudio, studioLocale, onDraftChange, onDraftSnapshot }: {
  onOpenStudio?: () => void;
  studioLocale?: Layout["locale"];
  onDraftChange?: (dirty: boolean) => void;
  onDraftSnapshot?: (drafts: WorkbenchDraft[]) => void;
} = {}) {
  const root = useRef<HTMLElement>(null);
  const [savedLayout, setLayout] = useState(loadLayout);
  const layout = useMemo(() => studioLocale ? { ...savedLayout, locale: studioLocale } : savedLayout, [savedLayout, studioLocale]);
  const { resolved, toggle } = useTheme();
  const t = (value: string) => layout.locale === "zh" ? translations[value] ?? value : value;
  const [snapshot, setSnapshot] = useState<OperationsSnapshot | null>(null);
  const collection = layout.active;
  const [workspaceOpened, setWorkspaceOpened] = useState(layout.tabs.includes("workspace"));
  const [connectionEpoch, setConnectionEpoch] = useState(getRuntimeConfigVersion);
  const [automationsOpened, setAutomationsOpened] = useState(layout.tabs.includes("automations"));
  const [workspaceDraft, setWorkspaceDraft] = useState(false);
  useEffect(() => { onDraftChange?.(workspaceDraft); }, [onDraftChange, workspaceDraft]);
  const [query, setQuery] = useState("");
  const [human, setHuman] = useState<Human | null>(null);
  const liveHuman = useRef<Human | null>(null);
  const active = useRef(true);
  const updateHuman = useCallback((value: Human | null) => { liveHuman.current = value; setHuman(value); }, []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState<Row | null>(null);
  const [skillContent, setSkillContent] = useState<Row | null>(null);
  const [nodeForm, setNodeForm] = useState(false);
  const [relayAddress, setRelayAddress] = useState("");
  const [controllerConfirmed, setControllerConfirmed] = useState(false);
  const [invitation, setInvitation] = useState<Row | null>(null);
  const [endpoint, setEndpoint] = useState(getConfig().url);
  const [sessionToken, setSessionToken] = useState("");
  const callbackHandled = useRef(false);
  const sequence = useRef(0);
  const refreshSequence = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectedId = useRef<string | null>(null);
  useEffect(() => { try { localStorage.setItem(layoutKey, JSON.stringify(savedLayout)); } catch { /* Storage restrictions do not block observation. */ } }, [savedLayout]);
  function selectCollection(key: View) {
    if (key === "workspace") setWorkspaceOpened(true);
    if (key === "automations") setAutomationsOpened(true);
    setLayout(current => ({ ...current, active: key, tabs: current.tabs.includes(key) ? current.tabs : [...current.tabs, key] }));
    setDetails(null); setSkillContent(null); selectedId.current = null; setQuery("");
  }
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (studioLocale && (!(event.target instanceof Node) || !root.current?.contains(event.target))) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") { event.preventDefault(); searchRef.current?.focus(); }
      if (event.key === "Escape") { setDetails(null); selectedId.current = null; }
      if ((event.ctrlKey || event.metaKey) && event.key === "`") { event.preventDefault(); setLayout(current => ({ ...current, activityOpen: !current.activityOpen })); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [studioLocale]);
  const reload = useCallback(async () => {
    const request = ++refreshSequence.current;
    const connection = captureRuntimeConnection();
    try { const value = await api<OperationsSnapshot>("/api/v1/control/operations"); connection(); if (request === refreshSequence.current) { setSnapshot(value); setError(""); } }
    catch (err) { if (request === refreshSequence.current) { setSnapshot(null); setDetails(null); setSkillContent(null); setError(err instanceof Error ? err.message : "Runtime unavailable"); } }
  }, []);
  // A details view must track the latest authoritative record, including deletion.
  useEffect(() => {
    if (selectedId.current) setDetails((collection === "environments" || collection === "workspace" || collection === "usage" || collection === "automations") ? null : snapshot?.[collection]?.find(row => rowId(row) === selectedId.current) ?? null);
  }, [snapshot, collection]);
  useEffect(() => { void reload(); const timer = setInterval(() => { void reload(); }, 10000); return () => clearInterval(timer); }, [reload]);
  useEffect(() => {
    if (callbackHandled.current) return;
    const query = new URLSearchParams(window.location.search);
    if (query.has("error")) {
      callbackHandled.current = true;
      sessionStorage.removeItem(pkceKey);
      window.history.replaceState({}, "", window.location.pathname);
      setError("Human authentication was rejected by the identity provider");
      return;
    }
    const code = query.get("code");
    if (!code) {
      const connection = captureRuntimeConnection();
      let active = true;
      void api<Human>("/api/v1/control/human/session")
        .then(value => {
          connection(); if (active && typeof value.subject_id === "string" && Number.isFinite(value.expires_at) && value.expires_at * 1000 > Date.now()) updateHuman(value);
        })
        .catch(() => { if (active) updateHuman(null); });
      return () => { active = false; };
    }
    callbackHandled.current = true;
    const saved = sessionStorage.getItem(pkceKey);
    sessionStorage.removeItem(pkceKey);
    window.history.replaceState({}, "", window.location.pathname);
    try {
      const pending = JSON.parse(saved || "null") as { state: string; verifier: string; endpoint: string } | null;
      if (!pending || query.get("state") !== pending.state || pending.endpoint !== getConfig().url) throw new Error("Authentication state mismatch");
      void api<Human>("/api/v1/control/human/session", { method: "POST", body: JSON.stringify({ challenge_id: pending.state, code, code_verifier: pending.verifier }) })
        .then(value => { updateHuman(value); void reload(); })
        .catch(err => setError(err instanceof Error ? err.message : "Authentication failed"));
    } catch (err) { setError(err instanceof Error ? err.message : "Authentication failed"); }
  }, [reload, updateHuman]);
  useEffect(() => {
    if (!human) return;
    // SSE carries durable monotonic transition evidence, then refreshes real state.
    const source = new EventSource(`${getConfig().url}/api/v1/control/events?since=${sequence.current}`, { withCredentials: true });
    source.addEventListener("control.state.changed", (event: MessageEvent<string>) => {
      const value = JSON.parse(event.data) as { sequence: number };
      sequence.current = Math.max(sequence.current, value.sequence);
      void reload();
    });
    const timer = setTimeout(() => { updateHuman(null); source.close(); }, Math.max(0, human.expires_at * 1000 - Date.now()));
    return () => { clearTimeout(timer); source.close(); };
  }, [human, reload, updateHuman]);
  async function signIn() {
    setBusy(true);
    try {
      const bytes = crypto.getRandomValues(new Uint8Array(48));
      const verifier = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      const challenge = btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const result = await api<{ challenge_id: string; authorization_url: string }>("/api/v1/control/human/challenge", { method: "POST", body: JSON.stringify({ code_challenge: challenge }) });
      sessionStorage.setItem(pkceKey, JSON.stringify({ state: result.challenge_id, verifier, endpoint: getConfig().url }));
      window.location.assign(result.authorization_url);
    } catch (err) { setError(err instanceof Error ? err.message : "Authentication unavailable"); }
    finally { setBusy(false); }
  }
  async function action(kind: string, actionName: string, target: string, extra: Row = {}) {
    const original = liveHuman.current;
    const connection = captureRuntimeConnection();
    const guard = () => {
      connection();
      if (!active.current || !original || liveHuman.current !== original || original.expires_at * 1000 <= Date.now()) throw new Error("Human session changed or expired; action outcome is unconfirmed.");
    };
    setBusy(true);
    try {
      const path = "/api/v1/control/operations/actions";
      const body = { ...extra, kind, action: actionName, target_id: target };
      const result = await humanMutation<Row>(path, body, guard);
      guard();
      if (kind === "pairings" && actionName === "create") setInvitation(result);
      if (kind === "skills") setSkillContent(actionName === "load" ? record(record(result.skill).skill) : null);
      await reload();
      guard();
    } catch (err) { if (active.current) setError(`Action not confirmed. ${err instanceof Error ? err.message : "Governed action rejected"}. Inspect the original Controller evidence before submitting another action.`); }
    finally { if (active.current) setBusy(false); }
  }
  async function signOut() {
    const connection = captureRuntimeConnection();
    updateHuman(null);
    setInvitation(null);
    setSkillContent(null);
    setBusy(true);
    try {
      const path = "/api/v1/control/human/logout";
      await humanMutation(path, {}, () => {
        connection();
        if (!active.current || liveHuman.current !== null) throw new Error("Human session changed; sign out could not be confirmed.");
      });
      setError("");
    } catch (err) { if (active.current) setError(`Sign out could not be confirmed. ${err instanceof Error ? err.message : "Inspect the original Controller session."}`); }
    finally { if (active.current) setBusy(false); }
  }
  useEffect(() => {
    active.current = true;
    const unsubscribe = subscribeRuntimeConfig(() => { setConnectionEpoch(getRuntimeConfigVersion()); setEndpoint(getConfig().url); setSessionToken(""); refreshSequence.current++; updateHuman(null); setSnapshot(null); setDetails(null); setSkillContent(null); setInvitation(null); sequence.current = 0; });
    return () => { active.current = false; liveHuman.current = null; unsubscribe(); };
  }, [updateHuman]);
  const enabled = !!human && human.expires_at * 1000 > Date.now() && !busy;
  const simulatedDevices = new Set((snapshot?.devices ?? []).filter(row => record(row.metadata).simulation === true && typeof row.device_id === "string" && row.device_id.length > 0).map(row => String(row.device_id)));
  const rows = (collection === "environments" || collection === "workspace" || collection === "usage" || collection === "automations") ? [] : snapshot?.[collection]?.filter(row => !query.trim() || JSON.stringify(row).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [];
  return <main ref={root} className={studioLocale ? "operations-console embedded-operations" : "operations-console"} aria-label="Operations console" lang={layout.locale === "zh" ? "zh-CN" : "en"}>
    <header className="operations-header">{!studioLocale && <div><p className="operations-eyebrow">APEIR / OPERATIONS</p><h1>{t("Execution & reality")}</h1><p>{t("Observe state, inspect evidence, govern the next action.")}</p>{onOpenStudio && <button onClick={onOpenStudio}>APEIR Studio · {layout.locale === "zh" ? "打开工作台" : "Open workspace"}</button>}</div>}
      <div className="operations-controls">
        {studioLocale && <select aria-label={t("Workspace resources")} value={collection}
          onChange={event => selectCollection(event.target.value as View)}>
          {collections.map(key => <option key={key} value={key}>
            {studioLocale === "zh" ? t(key) : label(key)}
            {key === "environments" || key === "workspace" || key === "usage" || key === "automations" ? "" : ` · ${snapshot?.[key]?.length ?? "—"}`}
          </option>)}
        </select>}
        <button onClick={() => void reload()} disabled={busy}>{t("Refresh")}</button><button onClick={() => void signIn()} disabled={busy}>{t(human ? "Renew human session" : "Sign in as human")}</button>{human && <button onClick={() => void signOut()}>{t("Sign out")}</button>}{!studioLocale && <><button onClick={toggle} aria-label="Toggle theme">{resolved === "dark" ? "☀" : "☾"}</button><button onClick={() => setLayout(current => ({ ...current, locale: current.locale === "en" ? "zh" : "en" }))} aria-label="Change language">{layout.locale === "en" ? "中文" : "English"}</button></>}</div>
    </header>
    <details className="operations-demo"><summary>{layout.locale === "zh" ? "模拟演示" : "Run the verified simulated demo"}</summary><p>Start with the source Quick Start. Run these CLI commands in an empty dedicated workspace; results and evidence come from the existing Runtime. Approval here is an explicit local OS-user action.</p><pre>apeir demo --workspace ./demo-match --phase prepare --json{"\n"}apeir demo --workspace ./demo-match --phase resume --approve-once --json</pre><p>SIMULATED · Runtime-service · Kernel not traversed. No physical or remote-human qualification.</p><a href="https://github.com/untrod/apeir/blob/main/examples/hello_runtime/README.md" target="_blank" rel="noreferrer">Failure scenarios and evidence guide</a></details>
    <details><summary>{t("Controller connection")}</summary><form onSubmit={event => {
      event.preventDefault();
      try {
        const address = new URL(endpoint);
        if (address.username || address.password || address.search || address.hash || !(address.protocol === "https:" || (address.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname)))) throw new Error("Controller requires HTTPS or loopback HTTP without credentials, query or fragment");
        const url = address.href.replace(/\/$/, "");
        setConfig({ url, token: sessionToken || (url === getConfig().url ? getConfig().token : "") });
        updateHuman(null); setInvitation(null); setControllerConfirmed(false); setSnapshot(null); setDetails(null); setSkillContent(null); selectedId.current = null; sequence.current = 0;
        void reload();
      } catch (err) { setError(err instanceof Error ? err.message : "Invalid controller URL"); }
      finally { setSessionToken(""); }
    }}>
      <label>API URL <input aria-label="API URL" value={endpoint} onChange={event => { setEndpoint(event.target.value); setSessionToken(""); }} /></label>
      <label>{t("Service session token")} <input type="password" aria-label={t("Service session token")} value={sessionToken} onChange={event => setSessionToken(event.target.value)} autoComplete="off" spellCheck={false} maxLength={4096} /></label>
      <p>{t("Use a Runtime session, never a Provider API key. Blank keeps the session only for the same address.")}</p>
      <button>{t("Connect")}</button>
    </form></details>
    {(!studioLocale || collection === "nodes" || collection === "pairings" || nodeForm) && <section aria-label="Secure Node onboarding" className="operations-demo"><button disabled={!snapshot || busy} onClick={() => { setNodeForm(current => !current); setControllerConfirmed(false); }}>{t("Add Node")}</button>{nodeForm && <form onSubmit={event => { event.preventDefault(); if (snapshot?.controller_public_key && controllerConfirmed) void action("pairings", "create", snapshot.controller_public_key, { relay_url: relayAddress }); }}><p>Pairing establishes identity trust only. Work execution still requires Governance. Verify this Controller key through a trusted channel before inviting a Node.</p><label>Controller public key <output>{snapshot?.controller_public_key || "UNKNOWN"}</output></label><label>Relay URL <input aria-label="Relay URL" placeholder="wss://controller.example:9771" value={relayAddress} onChange={event => setRelayAddress(event.target.value)} required /></label><label><input type="checkbox" checked={controllerConfirmed} onChange={event => setControllerConfirmed(event.target.checked)} />{t("Confirm Controller identity")}</label><button disabled={!enabled || !controllerConfirmed || !snapshot?.controller_public_key}>{t("Create one-time invitation")}</button><p>Remote connections require verified WSS/TLS. No default route or DNS changes.</p></form>}{invitation && <div aria-label="One-time Node invitation"><p>Enter this code on your Node. It is not saved in browser storage or an execution credential.</p><strong>{Number(invitation.expires_at) * 1000 > Date.now() ? String(invitation.pairing_code) : "EXPIRED"}</strong><p>Request: {String(invitation.request_id)} · Expires: {new Date(Number(invitation.expires_at) * 1000).toISOString()}</p><pre>{JSON.stringify(["apeir-node", "pair", "--request-id", invitation.request_id, "--relay-url", invitation.relay_url, "--server-public-key", invitation.controller_public_key])}</pre><p>Run the shown arguments in the Node terminal; the code is prompted privately. Inspect its exact public key in the pairings view before approving. After approval or response loss, query the same request with --status.</p><button onClick={() => { setInvitation(null); setNodeForm(false); setControllerConfirmed(false); selectCollection("pairings"); }}>Hide code and inspect pairing</button></div>}</section>}
    {error && <p role="alert" className="operations-error">{error}</p>}
    <section className="operations-health" aria-label="System health"><div><span className={`operations-badge ${!snapshot || snapshot.health.degraded ? "uncertain" : "healthy"}`}>{!snapshot ? "UNKNOWN" : snapshot.health.degraded ? "DEGRADED" : "HEALTHY"}</span><p>{human ? `Human: ${human.subject_id}` : t("Observe mode · human authentication required for actions")}</p></div>
      <div><strong>{snapshot?.works.length ?? "—"}</strong><span>{t("Work")}</span></div><div><strong>{snapshot?.nodes.length ?? "—"}</strong><span>{t("Nodes")}</span></div><div><strong>{snapshot?.devices.length ?? "—"}</strong><span>{t("Devices")}</span></div><div><strong>{snapshot?.approvals.filter(row => row.status === "PENDING").length ?? "—"}</strong><span>{t("Pending approvals")}</span></div>
    </section>
    <div className="operations-workbench">
    {!studioLocale && <nav className="operations-resources" aria-label="Runtime collections"><h2>{t("Workspace resources")}</h2>{collections.map(key => <button key={key} aria-pressed={collection === key} aria-label={layout.locale === "zh" ? t(key) : label(key)} onClick={() => selectCollection(key)}><span>{layout.locale === "zh" ? t(key) : label(key)}</span><small>{(key === "environments" || key === "workspace" || key === "usage" || key === "automations") ? "↗" : snapshot?.[key]?.length ?? "—"}</small></button>)}</nav>}
    <div className="operations-center">
    {!studioLocale && <div className="operations-tabs" role="tablist" aria-label="Open views">{layout.tabs.map(key => <div key={key}><button role="tab" tabIndex={collection === key ? 0 : -1} aria-selected={collection === key} aria-controls="operations-records" onClick={() => selectCollection(key)} onKeyDown={event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); const index = event.key === "Home" ? 0 : event.key === "End" ? layout.tabs.length - 1 : (layout.tabs.indexOf(key) + (event.key === "ArrowRight" ? 1 : layout.tabs.length - 1)) % layout.tabs.length; selectCollection(layout.tabs[index]); (event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index])?.focus(); } }}>{layout.locale === "zh" ? t(key) : label(key)}</button>{layout.tabs.length > 1 && <button aria-label={`Close ${label(key)} view`} disabled={key === "workspace" && workspaceDraft} onClick={() => { if (key === "workspace") setWorkspaceOpened(false); const tabs = layout.tabs.filter(item => item !== key); setLayout(current => ({ ...current, tabs, active: current.active === key ? tabs[0] : current.active })); if (collection === key) { setDetails(null); setSkillContent(null); selectedId.current = null; setQuery(""); } }}>×</button>}</div>)}</div>}
    {collection !== "environments" && collection !== "workspace" && collection !== "usage" && collection !== "automations" && <label className="operations-search">{t("Search records")}<input ref={searchRef} aria-label="Search records" value={query} onChange={event => setQuery(event.target.value)} placeholder="Ctrl / ⌘ F" /></label>}
    <section id="operations-records" role={studioLocale ? "region" : "tabpanel"} aria-label={layout.locale === "zh" ? t(collection) : label(collection)} className="operations-records">
      {workspaceOpened && <div hidden={collection !== "workspace"}><DeveloperWorkbench key={connectionEpoch} locale={layout.locale} onDraftChange={setWorkspaceDraft} onDraftSnapshot={onDraftSnapshot} onOpenEnvironments={() => selectCollection("environments")} /></div>}
      {automationsOpened && <div hidden={collection !== "automations"}><AutomationInspector human={human} approvals={snapshot?.approvals ?? []} /></div>}
      {collection === "workspace" || collection === "automations" ? null : collection === "usage" ? <DeveloperPlatform modelsOnly locale={layout.locale} /> : collection === "environments" ? <EnvironmentInspector key={getConfig().url} /> : !snapshot ? <p>{t("Waiting for authoritative runtime data.")}</p> : (snapshot[collection]?.length ?? 0) === 0 ? <p>{layout.locale === "zh" ? `暂无${t(collection)}记录。` : `No ${label(collection)} recorded.`}</p> : rows.length === 0 ? <p>{t("No matching records.")}</p> : rows.map((row, index) => {
        const id = rowId(row);
        const status = collection === "skills" ? row.provider === "catalog" ? "AVAILABLE" : row.enabled ? "ENABLED" : "DISABLED" : text(row, ["effective_status", "state", "status", "lifecycle", "connectivity_state", "event_type", "integrity"]);
        const simulated = record(row.metadata).simulation === true || simulatedDevices.has(typeof row.target_resource_id === "string" ? row.target_resource_id : "");
        return <article key={`${id}-${index}`}><div><button className="operations-identity" onClick={() => { selectedId.current = id; setDetails(row); setSkillContent(null); }}>{id}</button><p>{text(row, ["objective", "execution_capability", "capability_id", "message", "name", "node_name", "target_ref", "resource_id"])}</p>{["works", "devices"].includes(collection) && <small>{simulated ? "SIMULATED" : "Execution scope not recorded"}</small>}{collection === "nodes" && <dl className="operations-node-state"><dt>{t("Trust")}</dt><dd>{text(row, ["trust_state", "trust_status"])}</dd><dt>{t("Connection")}</dt><dd>{text(row, ["connectivity_state", "connection_phase", "connectivity", "state"])}</dd></dl>}</div><span className="operations-badge">{status}</span><div className="operations-controls">
          {collection === "skills" && <button onClick={() => { selectedId.current = id; setDetails(row); setSkillContent(null); }}>{t("Review package")}</button>}
          {collection === "pairings" && row.status === "PENDING" && <><span>Node: {String(row.node_id)} · Public key: {String(row.public_key)}</span><button disabled={!enabled} onClick={() => void action(collection, "approve_once", id, { node_id: row.node_id, public_key: row.public_key })}>{t("Trust this Node once")}</button><button disabled={!enabled} onClick={() => void action(collection, "deny", id, { node_id: row.node_id, public_key: row.public_key })}>{t("Deny")}</button></>}
          {collection === "nodes" && row.trust_status === "TRUSTED" && <button disabled={!enabled} onClick={() => void action(collection, "revoke", id)}>{t("Revoke")}</button>}
          {collection === "approvals" && row.status === "PENDING" && <><button disabled={!enabled} onClick={() => void action(collection, "approve_once", id)}>{t("Approve Once")}</button><button disabled={!enabled} onClick={() => void action(collection, "deny", id)}>{t("Deny")}</button></>}
          {collection === "works" && <><button disabled={!enabled} onClick={() => void action(collection, "interrupt", id)}>{t("Interrupt")}</button><button disabled={!enabled} onClick={() => void action(collection, "reconcile", id)}>{t("Reconcile")}</button>{snapshot.controls.actions.includes("resume") && <button disabled={!enabled} onClick={() => void action(collection, "resume", id)}>{t("Resume original workflow")}</button>}</>}
          {collection === "incidents" && <button disabled={!enabled || !!row.acknowledged} onClick={() => void action(collection, "acknowledge", id)}>{row.acknowledged ? "Acknowledged" : "Acknowledge"}</button>}
          {["grants", "credential_leases", "devices"].includes(collection) && <button disabled={!enabled} onClick={() => void action(collection, "revoke", id)}>{t("Revoke")}</button>}
        </div></article>;
      })}
    </section>
    {collection === "skills" && <><SkillCatalogs key={getConfig().url} catalogs={snapshot?.skill_catalogs ?? []} enabled={enabled} onAction={(name, source) => void action("skills", name, source, { catalog_source: source })} /><p>Package installation requires current permission for both the registered catalog and the exact reviewed package URL. Installation does not execute a Skill.</p>{snapshot?.skill_diagnostics?.map((item, index) => <p role="status" key={index}>{String(item.source)}: {String(item.error)}</p>)}</>}
    </div>
    {details && <aside className="operations-evidence" aria-label="Evidence details" style={{ width: layout.inspectorWidth }}><header><h2>{t("Evidence details")}</h2><button onClick={() => { selectedId.current = null; setDetails(null); }}>{t("Close details")}</button></header><label className="operations-resize">{t("Resize evidence inspector")}<input aria-label="Resize evidence inspector" type="range" min="280" max="640" step="20" value={layout.inspectorWidth} onChange={event => setLayout(current => ({ ...current, inspectorWidth: Number(event.target.value) }))} /></label>{collection === "works" && <WorkEvidence work={details} />}{collection === "skills" && <SkillReview key={`${rowId(details)}-${String(details.digest)}-${String(details.version)}-${String(details.catalog_source)}-${String(details.package_source)}`} skill={details} enabled={enabled} t={t} onAction={name => void action("skills", name, rowId(details), { version: details.version, digest: details.digest, catalog_source: details.catalog_source, package_source: details.package_source })} />}{collection === "skills" && details.enabled === true && skillContent?.digest === details.digest && <section aria-label="Loaded Skill instructions"><h2>Instructions · no scripts executed</h2><pre>{String(skillContent?.instructions)}</pre></section>}<details open={collection !== "works" && collection !== "skills"}><summary>{t("Raw backend record and diagnostics")}</summary><pre>{JSON.stringify(details, null, 2)}</pre></details></aside>}
    </div>
    <section className="operations-activity" aria-label="Activity panel"><button aria-expanded={layout.activityOpen} onClick={() => setLayout(current => ({ ...current, activityOpen: !current.activityOpen }))}>{t(layout.activityOpen ? "Hide activity" : "Show activity")} · {snapshot?.activity.length ?? "—"}</button>{layout.activityOpen && <div>{!snapshot ? <p>{t("Waiting for authoritative runtime data.")}</p> : snapshot.activity.length ? snapshot.activity.slice(-50).map((row, index) => <pre key={index}>{JSON.stringify(row)}</pre>) : <p>{t("No activity recorded.")}</p>}</div>}</section>
    <footer>{t("UNKNOWN requires reconciliation. Interrupt prevents future admission; an existing physical effect may still require observation.")}</footer>
  </main>;
}
