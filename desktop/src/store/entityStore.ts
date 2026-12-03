/**
 * EntityStore — Desktop projection of authoritative Runtime domain entities.
 *
 * Architecture:
 *   REST API → EntityStore ← RuntimeEvent stream
 *                  ↓
 *           IndexedDB (offline cache)
 *                  ↓
 *            React hooks (useConversation, useTasks, …)
 *
 * Key properties:
 *   - Event-driven: entities update via RuntimeEvent payloads
 *   - Deduplicated: event_id + dedup_key prevent double-processing
 *   - Sequenced: per-domain cursors enable reconnect backfill
 *   - Scoped offline cache: endpoint/session digest must match on hydration
 *   - Reconciled: server timestamps win conflicts via updated_at
 */

import type {
  EntityId, SequenceNumber, SchemaVersion,
  EntityStoreState,
  Conversation, Session, Message,
  Task, Plan, Approval, Artifact, Verification,
  Node, Model, Evidence, UsageRecord, UsageAccountingSummary, CostSummary,
  WorkspaceEntry,
  RuntimeEventEnvelope,
} from "./types";
import { captureRuntimeConnection, getConfig, subscribeRuntimeConfig, taskEntity } from "../lib/api";


// IndexedDB helpers


const DB_NAME = "nous_entity_store";
const DB_VERSION = 1;
const STORE_NAME = "state";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

type ScopedCache = { cache_schema: 2; scope: string; state: EntityStoreState };
async function cacheScope(): Promise<string | null> {
  const { url, token } = getConfig();
  // An unavailable secure digest disables optional caching, not Runtime access.
  if (!token || !globalThis.crypto?.subtle) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(["apeir.entity.cache.v2", url, token]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

async function loadCache(): Promise<ScopedCache | null> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get("entity_state");
      tx.oncomplete = () => db.close();
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function saveCache(state: EntityStoreState): Promise<void> {
  try {
    const current = captureRuntimeConnection();
    const scope = await cacheScope();
    current();
    if (!scope) return;
    const db = await openDB();
    try { current(); } catch { db.close(); return; }
    const tx = db.transaction(STORE_NAME, "readwrite");
    // A persisted UI snapshot cannot certify current spend or budget readiness.
    tx.objectStore(STORE_NAME).put({ cache_schema: 2, scope, state: { ...state, model_catalog_status: "loading", usage_accounting: EMPTY_STATE.usage_accounting } }, "entity_state");
    tx.oncomplete = () => db.close();
  } catch {
    // Offline — silent fail, data lives in memory
  }
}


// Initial state factory


const EMPTY_STATE: EntityStoreState = {
  schema_version: "1.0.0",
  conversations: {},
  sessions: {},
  messages: {},
  tasks: {},
  plans: {},
  approvals: {},
  artifacts: {},
  verifications: {},
  nodes: {},
  models: {},
  model_catalog_status: "loading",
  evidence: {},
  usage: {},
  usage_accounting: { status: "idle", controller: "", configuration_version: -1, summary: null, error: null },
  workspace: {},
  cursors: {},
  hydrated: false,
};


// Dedup & conflict resolution


function isNewer(a: string | undefined, b: string): boolean {
  if (!a) return true;
  return new Date(b) > new Date(a);
}


// Store Implementation


type Listener = () => void;

class EntityStoreImpl {
  private state: EntityStoreState = structuredClone(EMPTY_STATE);
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private usageReadSequence = 0;
  private usageSequences = new Map<string, number>();
  private usageHistory = new Map<string, CostSummary>();
  private hydrationSequence = 0;

  /** Debounced persistence to IndexedDB */
  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      saveCache(this.state);
    }, 500);
  }

  /** Notify all React hooks */
  private notify(persist = true): void {
    // useSyncExternalStore compares snapshot identity before notifying views.
    this.state = { ...this.state };
    if (persist) this.scheduleSave();
    for (const fn of this.listeners) fn();
  }

  // Lifecycle

  async hydrate(): Promise<void> {
    const read = ++this.hydrationSequence;
    const current = captureRuntimeConnection();
    const scope = await cacheScope();
    current();
    const cached = scope ? await loadCache() : null;
    current();
    if (read !== this.hydrationSequence) return;
    if (cached?.cache_schema === 2 && cached.scope === scope && cached.state?.schema_version === EMPTY_STATE.schema_version) {
      this.state = { ...structuredClone(EMPTY_STATE), ...cached.state, model_catalog_status: "loading", usage_accounting: structuredClone(EMPTY_STATE.usage_accounting) };
      const tasks: Record<string, Task> = {};
      for (const value of Object.values(this.state.tasks || {})) {
        try { const task = taskEntity(value); tasks[task.id] = task; }
        catch { /* Invalid historical rows cannot become actionable tasks. Fresh REST data follows. */ }
      }
      this.state.tasks = tasks;
      // Offline cache is historical data, never proof of current Node readiness.
      this.state.nodes = Object.fromEntries(Object.entries(this.state.nodes).filter(([id, node]) => id !== "undefined" && node.id).map(([id, node]) => [id, {
        ...node, name: node.name || id, capabilities: node.capabilities || [], online: false,
        trust_status: node.trust_status === "REVOKED" ? "REVOKED" : "UNKNOWN",
        connectivity_state: "UNKNOWN", status: node.trust_status === "REVOKED" ? "revoked" : "unknown",
      }]));
    }
    this.state.hydrated = true;
    this.notify();
  }

  getState(): EntityStoreState {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  // Server reconciliation

  /** Replace all state with server snapshot (call on reconnect) */
  reconcile(serverState: Partial<EntityStoreState>): void {
    for (const [key, records] of Object.entries(serverState)) {
      if (key === "schema_version" || key === "cursors" || key === "hydrated" || key === "usage_accounting" || key === "model_catalog_status") continue;
      if (typeof records === "object" && records !== null) {
        const existing = (this.state as any)[key] || {};
        for (const [id, record] of Object.entries(records as Record<string, any>)) {
          const current = existing[id];
          if (!current || isNewer(current.updated_at, record.updated_at)) {
            existing[id] = record;
          }
        }
      }
    }
    if (serverState.cursors) {
      for (const [domain, seq] of Object.entries(serverState.cursors)) {
        this.state.cursors[domain] = Math.max(this.state.cursors[domain] || 0, seq);
      }
    }
    this.state.hydrated = true;
    this.notify();
  }

  // Event ingestion

  /** Ingest a RuntimeEvent — dedup, update cursor, mutate entity */
  ingestEvent(event: RuntimeEventEnvelope): boolean {
    const domain = event.domain || event.event_type.split(".")[0];
    const lastSeq = this.state.cursors[domain] || 0;

    // Dedup: skip if we've already seen this sequence
    if (event.sequence > 0 && event.sequence <= lastSeq) return false;

    // Update cursor
    if (event.sequence > 0) {
      this.state.cursors[domain] = Math.max(lastSeq, event.sequence);
    }

    // Mutate state based on event type
    this.applyEvent(event);

    this.notify();
    return true;
  }

  private applyEvent(event: RuntimeEventEnvelope): void {
    const { event_type, payload } = event;

    // Task events
    if (event_type.startsWith("task.")) {
      const taskId = payload.task_id as string;
      if (!taskId) return;
      const existing = this.state.tasks[taskId] || this.emptyTask(taskId);
      const status = event_type.replace("task.", "") as Task["status"];
      this.state.tasks[taskId] = {
        ...existing,
        ...this.mapTaskPayload(payload),
        status,
        updated_at: event.timestamp,
      };
      // Task step events
      if (event_type.startsWith("task.step.")) {
        const stepId = payload.step_id as string;
        if (stepId && existing.steps) {
          const stepIdx = existing.steps.findIndex((s) => s.step_id === stepId);
          if (stepIdx >= 0) {
            existing.steps[stepIdx] = {
              ...existing.steps[stepIdx],
              status: event_type.replace("task.step.", "") as any,
              ...(event_type === "task.step.completed" ? { completed_at: event.timestamp } : {}),
              ...(event_type === "task.step.failed" ? { error: payload.error as string } : {}),
            };
          }
        }
      }
    }

    // Approval events
    if (event_type.startsWith("approval.")) {
      const reqId = (payload.request_id || payload.id) as string;
      if (!reqId) return;
      const status = event_type.replace("approval.", "") as Approval["status"];
      this.state.approvals[reqId] = {
        ...(this.state.approvals[reqId] || {} as Approval),
        id: reqId,
        request_id: reqId,
        capability_id: (payload.capability_id as string) || "",
        status,
        requester: (payload.requester as string) || (payload.source as string) || "",
        risk_level: (payload.risk_level as Approval["risk_level"]) || "medium",
        reason: (payload.reason as string) || "",
        resolved_at: status === "granted" || status === "denied" ? event.timestamp : undefined,
        schema_version: "1.0.0",
        updated_at: event.timestamp,
        created_at: this.state.approvals[reqId]?.created_at || event.timestamp,
      };
    }

    // Node events
    if (event_type.startsWith("node.")) {
      const nodeId = payload.node_id as string;
      if (!nodeId) return;
      const existing = this.state.nodes[nodeId] || {
        id: nodeId, name: nodeId, role: "unknown", platform: "UNKNOWN", arch: "UNKNOWN",
        online: false, status: "unknown", last_seen: "", capabilities: [],
        active_task_count: null, total_task_count: null, version: "", paired_at: "",
        schema_version: "1.0.0", created_at: event.timestamp, updated_at: event.timestamp,
      } as Node;
      // Generic activity cannot establish trust, fresh resources or readiness.
      const online = existing.trust_status !== "REVOKED" && event_type !== "node.offline" && existing.online;
      this.state.nodes[nodeId] = {
        ...existing,
        id: nodeId,
        online,
        status: event_type === "node.offline" && existing.trust_status !== "REVOKED" ? "offline" : existing.status,
        updated_at: event.timestamp,
        schema_version: "1.0.0",
        created_at: existing.created_at || event.timestamp,
      };
    }

    // Plan events
    if (event_type.startsWith("plan.")) {
      const planId = payload.plan_id as string;
      if (!planId) return;
      const status = event_type.replace("plan.", "") as Plan["status"];
      this.state.plans[planId] = {
        ...(this.state.plans[planId] || {} as Plan),
        id: planId,
        title: (payload.title as string) || this.state.plans[planId]?.title || "",
        status,
        stages: (payload.stages as Plan["stages"]) || this.state.plans[planId]?.stages || [],
        schema_version: "1.0.0",
        updated_at: event.timestamp,
        created_at: this.state.plans[planId]?.created_at || event.timestamp,
      };
    }

    // Artifact events
    if (event_type.startsWith("artifact.")) {
      const artId = payload.artifact_id as string;
      if (!artId) return;
      this.state.artifacts[artId] = {
        ...(this.state.artifacts[artId] || {} as Artifact),
        id: artId,
        name: (payload.name as string) || this.state.artifacts[artId]?.name || artId,
        kind: (payload.kind as Artifact["kind"]) || "text",
        url: (payload.url as string) || "",
        size_bytes: (payload.size_bytes as number) || 0,
        content_hash: (payload.content_hash as string) || "",
        version: ((payload.version as number) || 0) + 1,
        verified: (payload.verified as boolean) || false,
        schema_version: "1.0.0",
        updated_at: event.timestamp,
        created_at: this.state.artifacts[artId]?.created_at || event.timestamp,
      };
    }

    // Verification events
    if (event_type.startsWith("verification.")) {
      const capId = payload.capability_id as string;
      if (!capId) return;
      const status = event_type.replace("verification.", "") as Verification["status"];
      this.state.verifications[capId] = {
        ...(this.state.verifications[capId] || {} as Verification),
        id: capId,
        capability_id: capId,
        status,
        evidence: (payload.evidence as Verification["evidence"]) || this.state.verifications[capId]?.evidence || {} as Verification["evidence"],
        stages: (payload.stages as Verification["stages"]) || [],
        schema_version: "1.0.0",
        updated_at: event.timestamp,
        created_at: this.state.verifications[capId]?.created_at || event.timestamp,
      };
    }

    if (event_type.startsWith("evidence.")) {
      const evId = payload.evidence_id as string || event.event_id;
      this.state.evidence[evId] = {
        id: evId,
        task_id: payload.task_id as string || "",
        kind: (payload.kind as Evidence["kind"]) || "execution",
        content_hash: (payload.content_hash as string) || "",
        signature: (payload.signature as string) || "",
        attested_by: (payload.attested_by as string) || event.source,
        chain_index: (payload.chain_index as number) || 0,
        schema_version: "1.0.0",
        updated_at: event.timestamp,
        created_at: event.timestamp,
      };
    }
  }

  private emptyTask(id: string): Task {
    return {
      id, name: id, status: "created", priority: "normal",
      steps: [], progress_pct: 0, cancellation_requested: false,
      recoverable: true,
      schema_version: "1.0.0",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
  }

  private mapTaskPayload(payload: Record<string, unknown>): Partial<Task> {
    return {
      name: (payload.name as string) || undefined,
      model_id: (payload.model_id as string) || undefined,
      node_id: (payload.node_id as string) || undefined,
      capability_id: (payload.capability_id as string) || undefined,
      plan_id: (payload.plan_id as string) || undefined,
      trace_id: (payload.trace_id as string) || undefined,
      progress_pct: (payload.progress_pct as number) ?? (payload.progress as number) ?? undefined,
      error: (payload.error as string) || undefined,
      result_summary: (payload.result_summary as string) || undefined,
      recoverable: (payload.recoverable as boolean) ?? true,
    };
  }

  // REST API data loading

  /** Transient billing projections stay in this owner and never enter IndexedDB. */
  getUsageSummary(day = ""): CostSummary {
    return day ? this.usageHistory.get(day) || EMPTY_STATE.usage_accounting : this.state.usage_accounting;
  }

  private setUsageSummary(day: string, value: CostSummary): void {
    if (day) {
      this.usageHistory.delete(day); this.usageHistory.set(day, value);
      if (this.usageHistory.size > 32) {
        const oldest = this.usageHistory.keys().next().value!;
        this.usageHistory.delete(oldest); this.usageSequences.delete(oldest);
      }
    } else this.state.usage_accounting = value;
    this.notify(false);
  }

  beginUsageRead(controller: string, configurationVersion: number, day = ""): number {
    const sequence = ++this.usageReadSequence;
    this.usageSequences.set(day, sequence);
    this.setUsageSummary(day, { status: "loading", controller, configuration_version: configurationVersion, summary: null, error: null });
    return sequence;
  }

  finishUsageRead(sequence: number, summary: UsageAccountingSummary, day = ""): void {
    if (sequence !== this.usageSequences.get(day)) return;
    this.setUsageSummary(day, { ...this.getUsageSummary(day), status: "ready", summary, error: null });
  }

  failUsageRead(sequence: number, day = ""): void {
    if (sequence !== this.usageSequences.get(day)) return;
    this.setUsageSummary(day, { ...this.getUsageSummary(day), status: "unavailable", summary: null,
      error: "Usage accounting could not be loaded. Spend remains UNKNOWN." });
  }

  upsertTasks(tasks: Task[]): void {
    for (const t of tasks) {
      const existing = this.state.tasks[t.id];
      if (!existing || isNewer(existing.updated_at, t.updated_at)) {
        this.state.tasks[t.id] = t;
      }
    }
    this.notify();
  }

  /** Compatibility name: callers supply the complete current REST Node snapshot. */
  upsertNodes(nodes: Node[]): void {
    this.state.nodes = {};
    for (const n of nodes) {
      if (!n.id) continue;
      // Current Controller facts override cached event times, including revocation.
      this.state.nodes[n.id] = n;
    }
    this.notify();
  }

  upsertModels(models: Model[]): void {
    // Callers supply the complete current REST snapshot, including removals.
    this.state.models = {};
    for (const m of models) {
      if (!m.id) continue;
      // The REST snapshot is authoritative and also repairs incomplete cache
      // entries written by older desktop schemas.
      this.state.models[m.id] = m;
    }
    this.state.model_catalog_status = "ready";
    this.notify();
  }

  markModelCatalogUnavailable(): void {
    if (this.state.model_catalog_status === "unavailable") return;
    this.state.model_catalog_status = "unavailable";
    this.notify(false);
  }

  upsertConversations(convos: Conversation[]): void {
    for (const c of convos) {
      const existing = this.state.conversations[c.id];
      if (!existing || isNewer(existing.updated_at, c.updated_at)) {
        this.state.conversations[c.id] = c;
      }
    }
    this.notify();
  }

  addMessage(msg: Message): void {
    this.state.messages[msg.id] = msg;
    if (msg.conversation_id && this.state.conversations[msg.conversation_id]) {
      this.state.conversations[msg.conversation_id].message_count++;
      this.state.conversations[msg.conversation_id].last_message_at = msg.created_at;
    }
    this.notify();
  }

  upsertMessages(messages: Message[]): void {
    for (const message of messages) {
      if (!message.id) continue;
      this.state.messages[message.id] = message;
    }
    this.notify();
  }

  upsertApprovals(approvals: Approval[]): void {
    for (const a of approvals) {
      this.state.approvals[a.id] = { ...a };
    }
    this.notify();
  }

  upsertArtifacts(artifacts: Artifact[]): void {
    for (const a of artifacts) {
      const existing = this.state.artifacts[a.id];
      if (!existing || isNewer(existing.updated_at, a.updated_at)) {
        this.state.artifacts[a.id] = a;
      }
    }
    this.notify();
  }

  upsertUsage(records: UsageRecord[]): void {
    for (const r of records) {
      this.state.usage[r.id] = r;
    }
    this.notify();
  }

  upsertWorkspace(entries: WorkspaceEntry[]): void {
    for (const w of entries) {
      this.state.workspace[w.id] = w;
    }
    this.notify();
  }

  // Actions
  // RC9: updateTaskStatus and requestCancellation are DEPRECATED.
  // State changes must only arrive via runtime events, never via optimistic local mutation.
  // See .audit/rc9/STATE_OWNERSHIP.md and EXECUTION_PATH.md

  /** @deprecated RC9 — Status changes must arrive via runtime events, not local writes. */
  updateTaskStatus(taskId: string, status: Task["status"]): void {
    if (this.state.tasks[taskId]) {
      this.state.tasks[taskId].status = status;
      this.state.tasks[taskId].updated_at = new Date().toISOString();
      this.notify();
    }
  }

  /** @deprecated RC9 — Cancellation must be confirmed via runtime event, not set locally. */
  requestCancellation(taskId: string): void {
    if (this.state.tasks[taskId]) {
      this.state.tasks[taskId].cancellation_requested = true;
      this.notify();
    }
  }

  clearStore(): void {
    this.usageReadSequence++;
    this.usageSequences.clear(); this.usageHistory.clear();
    this.hydrationSequence++;
    this.state = structuredClone(EMPTY_STATE);
    this.notify();
  }
}


// Singleton export


export const entityStore = new EntityStoreImpl();
// Retire the existing projection synchronously; a new session never inherits it.
subscribeRuntimeConfig(() => entityStore.clearStore());
