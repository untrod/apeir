import { lazy, Suspense } from "react";
const StudioWorkflow = lazy(() => import("./StudioWorkflow").then(module => ({ default: module.StudioWorkflow })));
import { StudioChat } from "./StudioChat";
import type { WorkbenchDraft } from "../DeveloperWorkbench";
import type { OperationsSnapshot } from "../OperationsConsole";
const DeveloperWorkbench = lazy(() => import("../DeveloperWorkbench").then(module => ({ default: module.DeveloperWorkbench })));
const DeveloperPlatform = lazy(() => import("../DeveloperPlatform").then(module => ({ default: module.DeveloperPlatform })));
const EnvironmentInspector = lazy(() => import("../EnvironmentInspector").then(module => ({ default: module.EnvironmentInspector })));
const DocumentWorkbench = lazy(() => import("../DocumentWorkbench").then(module => ({ default: module.DocumentWorkbench })));
const SimulationWorkbench = lazy(() => import("../SimulationWorkbench").then(module => ({ default: module.SimulationWorkbench })));
const TaskCenter = lazy(() => import("../TaskCenter").then(module => ({ default: module.TaskCenter })));
const OperationsConsole = lazy(() => import("../OperationsConsole").then(module => ({ default: module.OperationsConsole })));
import { useStudioSnapshot } from "./StudioData";
export { StudioSnapshot } from "./StudioData";
import { StudioExtensionView } from "./StudioExtensionView";
const StudioExtensions = lazy(() => import("./StudioExtensions").then(module => ({ default: module.StudioExtensions })));
import { availableContributions } from "../../lib/studioExtensions";
const StudioDashboard = lazy(() => import("./StudioDashboard").then(module => ({ default: module.StudioDashboard })));
const StudioUsage = lazy(() => import("./StudioDashboard").then(module => ({ default: module.StudioUsage })));
import { ErrorBoundary } from "../ErrorBoundary";
import { CredentialSettings } from "../CredentialSettings";
import type { DrawerView } from "../DetailDrawer";

export type PanelContribution = {
  type: string; en: string; zh: string; owner: string;
  preferredDock?: "bottom";
  render: (props: PanelProps) => React.ReactNode;
};
export type PanelNavigation = { requestId: string; credentialProviderId?: string; workflowRunId?: string; conversationId?: string; proposalId?: string; filePath?: string; newFilePath?: string; workspaceFile?: { path: string; sha256: string; controller?: string } };
export type PanelProps = { navigation?: PanelNavigation; config?: unknown; updateConfig: (config: unknown) => void; saveLayout: () => void; isVisible: () => boolean; locale: "en" | "zh"; onDraftChange: (dirty: boolean) => void; onDraftSnapshot: (drafts: WorkbenchDraft[]) => void; hasOtherDrafts?: () => boolean; open: (type: string, navigation?: PanelNavigation) => void; inspect: (view: DrawerView) => void };
export const PANEL_GROUPS = [
  { id: "overview", en: "Overview", zh: "概览", icon: "dashboard", primary: "dashboard", types: ["dashboard", "usage"] },
  { id: "develop", en: "Develop", zh: "开发", icon: "chat", primary: "chat", types: ["chat", "files", "editor", "terminal"] },
  { id: "workflow", en: "Workflow", zh: "工作流", icon: "workflow", primary: "workflow", types: ["workflow"] },
  { id: "inspect", en: "Run", zh: "运行", icon: "tasks", primary: "tasks", types: ["tasks", "evidence", "activity", "diagnostics", "inspector", "operations"] },
  { id: "resources", en: "Resources", zh: "资源", icon: "node", primary: "models", types: ["models", "nodes", "devices", "environment"] },
  { id: "extend", en: "Tools", zh: "工具", icon: "extensions", primary: "extensions", types: ["extensions", "documents", "simulation"] },
] as const;
function Projection({ collection }: { collection: keyof OperationsSnapshot | "runtime" }) {
  const { data, loading, error, refresh } = useStudioSnapshot();
  const value = collection === "runtime" ? data?.health : data?.[collection];
  return <section className="studio-projection" aria-label={`${collection} Runtime records`}>
    <header><strong>{collection}</strong><button onClick={() => refresh(["operations"])}>Refresh / 刷新</button></header>
    {loading ? <p role="status">LOADING · Runtime</p> : error ? <p role="alert">UNAVAILABLE · {error}</p> : value === undefined ? <p role="status">UNKNOWN · No source reported.</p> : Array.isArray(value) ? value.length ? value.slice(0, 200).map((row, i) => <details key={i}><summary>{String((row as Record<string, unknown>).node_id ?? (row as Record<string, unknown>).device_id ?? (row as Record<string, unknown>).work_id ?? (row as Record<string, unknown>).digest ?? (row as Record<string, unknown>).sequence ?? `Record ${i + 1}`)}</summary><pre>{JSON.stringify(row, null, 2)}</pre></details>) : <p>No records reported / 暂无记录</p> : <pre>{JSON.stringify(value, null, 2)}</pre>}
    <details className="studio-card-details"><summary>Source / 来源</summary>Runtime projection · Receipt ≠ Observation · UNKNOWN remains unknown.</details>
  </section>;
}

// This registry owns presentation only. Contributions cannot create Capability grants.
export const STUDIO_PANELS: readonly PanelContribution[] = [
  { type: "extensions", en: "Extensions", zh: "扩展", owner: "ExtensionRegistry / Governance", render: props => <StudioExtensions {...props} /> },
  { type: "dashboard", en: "Dashboard", zh: "仪表盘", owner: "Existing Runtime projections / read-only", render: props => <StudioDashboard {...props} /> },
  { type: "chat", en: "Chat", zh: "对话", owner: "Conversation / Model Gateway", render: p => <StudioChat {...p} /> },
  { type: "files", en: "Project Files", zh: "项目文件", owner: "Workspace API / Governance", render: p => <DeveloperWorkbench navigation={p.navigation} locale={p.locale} embeddedConversation={false} onDiscussSavedFile={workspaceFile => p.open("chat", { requestId: crypto.randomUUID(), workspaceFile })} onDraftChange={p.onDraftChange} onDraftSnapshot={p.onDraftSnapshot} onOpenEnvironments={() => p.open("environment")} /> },
  { type: "editor", en: "Workspace Editor", zh: "工作区编辑", owner: "Workspace API / Governance", render: p => <DeveloperWorkbench navigation={p.navigation} locale={p.locale} embeddedConversation={false} onDiscussSavedFile={workspaceFile => p.open("chat", { requestId: crypto.randomUUID(), workspaceFile })} onDraftChange={p.onDraftChange} onDraftSnapshot={p.onDraftSnapshot} onOpenEnvironments={() => p.open("environment")} /> },
  { type: "tasks", en: "Tasks", zh: "任务", owner: "EntityStore / Task", preferredDock: "bottom", render: p => <TaskCenter onOpenModels={() => p.open("models")} onConversationClick={conversationId => p.open("chat", { requestId: crypto.randomUUID(), conversationId })} onTaskClick={taskId => p.inspect({ kind: "task", taskId })} onWorkClick={runId => p.inspect({ kind: "work", runId })} onTraceClick={traceId => p.inspect({ kind: "trace", traceId })} onApprovalClick={requestId => p.inspect({ kind: "approval", requestId })} /> },
  { type: "models", en: "Models", zh: "模型", owner: "Model Center / Gateway", render: p => <DeveloperPlatform modelsOnly manageProviders locale={p.locale} onDraftChange={p.onDraftChange} onOpenCredentials={providerId => p.open("credentials", providerId ? { requestId: crypto.randomUUID(), credentialProviderId: providerId } : undefined)} onOpenApprovals={() => p.open("operations")} /> },
  { type: "credentials", en: "Credentials", zh: "凭据", owner: "Existing native credential manager", render: p => <section className="studio-projection"><h2>{p.locale === "zh" ? "安全凭据" : "Secure credentials"}</h2><CredentialSettings locale={p.locale} onDraftChange={p.onDraftChange} hasOtherDrafts={p.hasOtherDrafts} /></section> },
  { type: "nodes", en: "Nodes", zh: "计算节点", owner: "Controller projection", render: () => <Projection collection="nodes" /> },
  { type: "devices", en: "Devices", zh: "设备", owner: "Reality DeviceRegistry projection", render: () => <Projection collection="devices" /> },
  { type: "workflow", en: "Workflow Builder", zh: "工作流编辑", owner: "WorkflowRuntime / Store / Governance", render: p => <Suspense fallback={<p role="status">LOADING · Workflow</p>}><StudioWorkflow {...p} /></Suspense> },
  { type: "environment", en: "Environment", zh: "环境", owner: "EnvironmentRuntime", render: () => <EnvironmentInspector /> },
  { type: "inspector", en: "Inspector", zh: "检查器", owner: "Existing Operations Console", render: p => <OperationsConsole studioLocale={p.locale} onDraftChange={p.onDraftChange} onDraftSnapshot={p.onDraftSnapshot} /> },
  { type: "evidence", en: "Evidence Metadata", zh: "证据元数据", owner: "DistributedWork receipt / verification metadata", preferredDock: "bottom", render: () => <Projection collection="evidence" /> },
  { type: "terminal", en: "Controlled Commands", zh: "受控命令", owner: "Existing Workbench / ProcessSession; not PTY", render: p => <DeveloperWorkbench navigation={p.navigation} locale={p.locale} embeddedConversation={false} onDraftChange={p.onDraftChange} onDraftSnapshot={p.onDraftSnapshot} /> },
  { type: "diagnostics", en: "Diagnostics", zh: "诊断", owner: "Runtime health projection", render: () => <Projection collection="runtime" /> },
  { type: "documents", en: "Documents", zh: "文档", owner: "DocumentRuntime", render: () => <DocumentWorkbench /> },
  { type: "simulation", en: "Simulation", zh: "仿真", owner: "SimulationRuntime", render: () => <SimulationWorkbench /> },
  { type: "usage", en: "Model Usage", zh: "模型用量", owner: "CostController / Usage accounting", render: p => <StudioUsage isVisible={p.isVisible} locale={p.locale} open={p.open} /> },
  { type: "activity", en: "Governance Activity", zh: "治理活动", owner: "GovernanceStore audit projection", preferredDock: "bottom", render: () => <Projection collection="activity" /> },
  { type: "operations", en: "Operations Console", zh: "操作控制台", owner: "Existing Console / Governance", render: p => <OperationsConsole studioLocale={p.locale} onDraftChange={p.onDraftChange} onDraftSnapshot={p.onDraftSnapshot} /> },
];

export function useStudioPanels(): readonly PanelContribution[] {
  const { extensions } = useStudioSnapshot();
  return [...STUDIO_PANELS, ...availableContributions(extensions.data, "panel").map(({ record, contribution }) => ({ type: contribution.type, en: contribution.title, zh: contribution.title, owner: `${record.extension_id} · UNVERIFIED`, render: (props: PanelProps) => <StudioExtensionView type={contribution.type} isVisible={props.isVisible} locale={props.locale} /> }))];
}
export function StudioPanel({ type, ...props }: PanelProps & { type: string }) {
  const definition = useStudioPanels().find(panel => panel.type === type);
  return <ErrorBoundary><Suspense fallback={<p role="status">{props.locale === "zh" ? "正在加载模块…" : "Loading module…"}</p>}>{type.startsWith("ui:") ? <StudioExtensionView type={type} isVisible={props.isVisible} locale={props.locale} /> : definition ? definition.render(props) : <section role="status" className="studio-projection"><h2>Missing Component / 缺失组件</h2><p>{type}</p><p>No code was loaded. Install a reviewed compatible extension before using this panel.</p></section>}</Suspense></ErrorBoundary>;
}
