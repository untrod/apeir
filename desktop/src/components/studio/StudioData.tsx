import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, captureRuntimeConnection, fetchWorkbenchFile, type WorkbenchFile } from "../../lib/api";
import { PROJECT_NOTES_PATH } from "../../lib/studioDashboard";
import { parseStudioUIView, type StudioUIView } from "../../lib/studioExtensions";
import { parseWorkflowProgress, type WorkflowProgress } from "../../lib/studioOverview";
import type { OperationsSnapshot } from "../OperationsConsole";

export type StudioHealth = { running?: boolean; platform?: string; architecture?: string; provider_configured?: boolean; intelligence_mode?: "disabled" | "enabled"; kernel?: { configured?: boolean; connected?: boolean; ready?: boolean; state?: string } };
type Read<T> = { data: T | null; loading: boolean; error: string; receivedAt: number | null };
type Source = "operations" | "health" | "extensions" | "workflow" | "project-notes";
type Snapshot = Read<OperationsSnapshot> & { health: Read<StudioHealth>; extensions: Read<StudioUIView>; workflow: Read<WorkflowProgress[]>; projectNotes: Read<{ file: WorkbenchFile | null }>; invalidateExtensions: () => void; invalidateOperations: () => void; refresh: (sources?: readonly Source[]) => void; subscribeLive: (active: () => boolean, sources: readonly Source[]) => () => void };
const empty = { data: null, loading: true, error: "", receivedAt: null };
const Context = createContext<Snapshot>({ ...empty, health: empty, extensions: empty, workflow: empty, projectNotes: empty, invalidateExtensions: () => {}, invalidateOperations: () => {}, refresh: () => {}, subscribeLive: () => () => {} });
export const useStudioSnapshot = () => useContext(Context);

async function readProjectNotes(signal: AbortSignal) {
  try {
    const file = await fetchWorkbenchFile(PROJECT_NOTES_PATH, { signal, preview: true });
    if (file?.path !== PROJECT_NOTES_PATH || typeof file.content !== "string" || typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size_bytes) || file.size_bytes < 0) {
      throw new Error("Invalid project notes response.");
    }
    return { file };
  } catch (error) {
    if (error instanceof ApiError && error.code === "NOUS_NOT_FOUND") return { file: null };
    throw error;
  }
}

/** Transient reads of existing APIs, shared by all panels. No Runtime state owner. */
export function StudioSnapshot({ children }: { children: React.ReactNode }) {
  const [operations, setOperations] = useState<Read<OperationsSnapshot>>(empty);
  const [health, setHealth] = useState<Read<StudioHealth>>(empty);
  const [extensions, setExtensions] = useState<Read<StudioUIView>>(empty);
  const [workflow, setWorkflow] = useState<Read<WorkflowProgress[]>>(empty);
  const [projectNotes, setProjectNotes] = useState<Snapshot["projectNotes"]>(empty);
  const [guard] = useState(captureRuntimeConnection);
  const alive = useRef(false);
  const flights = useRef(new Map<Source, AbortController>());
  const received = useRef<Partial<Record<Source, number>>>({});
  const readers = useRef(new Set<{ active: () => boolean; sources: readonly Source[] }>());
  const refresh = useCallback((sources: readonly Source[] = ["operations", "health", "extensions", "workflow"]) => {
    if (!alive.current) return;
    for (const source of new Set(sources)) {
      if (flights.current.has(source)) continue;
      const abort = new AbortController(); flights.current.set(source, abort);
      const current = () => { guard(); return alive.current && flights.current.get(source) === abort; };
      const read = async () => {
        try {
          guard();
          const loading = <T,>(value: Read<T>) => ({ ...value, loading: true, error: "" });
          if (source === "project-notes") {
            setProjectNotes(loading);
            const data = await readProjectNotes(abort.signal);
            if (!current()) return;
            const receivedAt = Date.now(); received.current[source] = receivedAt;
            setProjectNotes({ data, loading: false, error: "", receivedAt });
            return;
          }
          if (source === "operations") setOperations(loading); else if (source === "health") setHealth(loading); else if (source === "workflow") setWorkflow(loading); else setExtensions(loading);
          const path = source === "operations" ? "/api/v1/control/operations" : source === "health" ? "/api/v1/health/detailed" : source === "workflow" ? "/api/v1/workflow" : "/api/v1/studio/extensions";
          const raw = await api<unknown>(path, { signal: abort.signal });
          if (!current()) return;
          const receivedAt = Date.now(); received.current[source] = receivedAt;
          if (source === "operations") setOperations({ data: raw as OperationsSnapshot, loading: false, error: "", receivedAt });
          else if (source === "health") setHealth({ data: raw as StudioHealth, loading: false, error: "", receivedAt });
          else if (source === "workflow") setWorkflow({ data: parseWorkflowProgress(raw), loading: false, error: "", receivedAt });
          else setExtensions({ data: parseStudioUIView(raw), loading: false, error: "", receivedAt });
        } catch (error) {
          // A superseded read cannot restore disabled extensions or old Controller data.
          if (alive.current && flights.current.get(source) === abort) {
            const failed = { data: null, loading: false, error: error instanceof Error ? error.message : "Runtime unavailable.", receivedAt: null };
            if (source === "operations") setOperations(failed); else if (source === "health") setHealth(failed); else if (source === "workflow") setWorkflow(failed); else if (source === "project-notes") setProjectNotes(failed); else setExtensions(failed);
          }
        } finally { if (flights.current.get(source) === abort) flights.current.delete(source); }
      };
      void read();
    }
  }, [guard]);
  const invalidateExtensions = useCallback(() => {
    flights.current.get("extensions")?.abort(); flights.current.delete("extensions");
    delete received.current.extensions; setExtensions(empty); refresh(["extensions"]);
  }, [refresh]);
  const invalidateOperations = useCallback(() => {
    flights.current.get("operations")?.abort(); flights.current.delete("operations");
    delete received.current.operations; setOperations(empty); refresh(["operations"]);
  }, [refresh]);
  const subscribeLive = useCallback((active: () => boolean, sources: readonly Source[]) => {
    const reader = { active, sources }; readers.current.add(reader);
    const frame = requestAnimationFrame(() => {
      if (readers.current.has(reader) && active()) refresh(sources.filter(source => Date.now() - (received.current[source] || 0) >= 5000));
    });
    return () => { cancelAnimationFrame(frame); readers.current.delete(reader); };
  }, [refresh]);
  useEffect(() => {
    alive.current = true; refresh(["operations", "extensions"]);
    const poll = () => {
      if (document.visibilityState === "hidden") return;
      const sources = new Set<Source>();
      for (const reader of readers.current) { try { if (reader.active()) reader.sources.forEach(source => sources.add(source)); } catch { /* Retired presentations contribute no subscriptions. */ } }
      if (sources.size) refresh([...sources]);
    };
    const timer = window.setInterval(poll, 5000);
    document.addEventListener("visibilitychange", poll);
    const pending = flights.current;
    return () => { alive.current = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", poll); for (const abort of pending.values()) abort.abort(); pending.clear(); };
  }, [refresh]);
  const value = useMemo(() => ({ ...operations, health, extensions, workflow, projectNotes, invalidateExtensions, invalidateOperations, refresh, subscribeLive }), [operations, health, extensions, workflow, projectNotes, invalidateExtensions, invalidateOperations, refresh, subscribeLive]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
