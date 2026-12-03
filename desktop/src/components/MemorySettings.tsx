import { useEffect, useState } from "react";
import { captureRuntimeConnection, savedMemoryRequest, type MemorySuggestion } from "../lib/api";
import { btnSecondary, colors, space } from "../design";

interface MemoryDraft {
  title: string;
  content: string;
  scope: "personal" | "project";
  pinned: boolean;
}
interface MemoryItem extends MemoryDraft {
  id: string;
  revision: number;
  updated_at: string;
}
interface Snapshot { enabled: boolean; items: MemoryItem[] }

const emptyDraft: MemoryDraft = { title: "", content: "", scope: "personal", pinned: false };

export function MemorySettings({ active, locale, onDraftChange }: { active: boolean; locale: "en" | "zh"; onDraftChange: (dirty: boolean) => void }) {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<MemoryDraft | MemoryItem | null>(null);
  const [query, setQuery] = useState("");
  const [deleteTarget, setDeleteTarget] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!active) return;
    let currentRequest = true;
    setBusy(true);
    setError("");
    const current = captureRuntimeConnection();
    void savedMemoryRequest<Snapshot>().then(value => {
      current();
      if (currentRequest) setSnapshot(value);
    }).catch(cause => {
      if (currentRequest) setError(String(cause.message || cause));
    }).finally(() => {
      if (currentRequest) setBusy(false);
    });
    return () => { currentRequest = false; };
  }, [active, refresh]);
  useEffect(() => {
    onDraftChange(draft !== null);
    return () => onDraftChange(false);
  }, [draft, onDraftChange]);

  async function mutate(body: Record<string, unknown>, saved?: () => void) {
    if (busy) return;
    const current = captureRuntimeConnection();
    setError(""); setBusy(true);
    try {
      const value = await savedMemoryRequest<Snapshot>(body);
      current();
      setSnapshot(value);
      saved?.();
    } catch (cause) {
      try { current(); } catch { return; }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  }

  const results = snapshot?.items.filter(item => (item.title + " " + item.content).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [];
  async function suggest(currentDraft: MemoryDraft) {
    const current = captureRuntimeConnection();
    setBusy(true); setError("");
    try {
      const { suggestion } = await savedMemoryRequest<{ suggestion: MemorySuggestion | null }>({ action: "suggest", text: currentDraft.content });
      current();
      if (suggestion) setDraft(value => value === currentDraft ? { ...value, ...suggestion } : value);
      else setError(t("Begin the sentence with “Remember:” or “记住：”.", "请用「记住：」开头写一句话。"));
    } catch (cause) {
      try { current(); } catch { return; }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  }
  return <div style={{ display: "grid", gap: space.md }}>
    <h3>{t("Remember me", "记住我")}</h3>
    {busy && !snapshot && <p role="status">{t("Loading memory…", "正在读取记忆…")}</p>}
    {error && <div><p role="alert">{error}</p>
      <button style={btnSecondary} disabled={busy || !!draft} onClick={() => { setBusy(true); setRefresh(value => value + 1); }}>{t("Reload memory", "重新读取记忆")}</button>
    </div>}
    {snapshot && <>
      <label className="app-settings-row">
        <span>{t("Use saved memory in model requests", "允许在模型请求中使用已保存的记忆")}
          <small>{t("The model handling your request may receive relevant entries.", "实际处理请求的模型可能收到相关条目。")}</small>
        </span>
        <input aria-label={t("Use saved memory in model requests", "允许在模型请求中使用已保存的记忆")} type="checkbox" checked={snapshot.enabled} disabled={busy} onChange={event => void mutate({ action: "enabled", enabled: event.target.checked })} />
      </label>
      <label>{t("Search memory", "搜索记忆")} <input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div><button style={btnSecondary} disabled={busy || !!draft} onClick={() => { setDraft({ ...emptyDraft }); setDeleteTarget(""); }}>{t("Add memory", "新增记忆")}</button></div>
      {draft && <form style={{ display: "grid", gap: space.sm }} onSubmit={event => {
        event.preventDefault();
        const { title, content, scope, pinned } = draft;
        void mutate({ action: "save", title, content, scope, pinned, ...("id" in draft ? { id: draft.id, revision: draft.revision } : {}) }, () => setDraft(null));
      }}>
        <label>{t("Title", "标题")} <input value={draft.title} maxLength={80} required disabled={busy} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>{t("What to remember", "要记住的内容")} <textarea value={draft.content} maxLength={600} required disabled={busy} onChange={event => setDraft({ ...draft, content: event.target.value })} /></label>
        {!("id" in draft) && <div><button type="button" disabled={busy || !draft.content.trim()} onClick={() => void suggest(draft)}>{t("Prepare a memory from text", "从一句话整理记忆")}</button></div>}
        <label>{t("Scope", "范围")} <select value={draft.scope} disabled={busy} onChange={event => setDraft({ ...draft, scope: event.target.value as MemoryDraft["scope"] })}>
          <option value="personal">{t("Personal", "个人偏好")}</option><option value="project">{t("Current project", "当前项目")}</option>
        </select></label>
        <label><input type="checkbox" checked={draft.pinned} disabled={busy} onChange={event => setDraft({ ...draft, pinned: event.target.checked })} />{t("Prefer in new conversations", "优先用于新对话")}</label>
        <div><button type="submit" disabled={busy}>{t("Save memory", "保存记忆")}</button>{" "}<button type="button" disabled={busy} onClick={() => setDraft(null)}>{t("Cancel", "取消")}</button></div>
      </form>}
      {!results.length && <p>{t("No matching memories", "没有匹配的记忆")}</p>}
      {results.map(item => <article key={item.id} style={{ borderTop: `1px solid ${colors.border}`, paddingTop: space.sm, overflowWrap: "anywhere" }}>
        <strong>{item.title}</strong> · {item.scope === "project" ? t("Project", "项目") : t("Personal", "个人")}
        <p style={{ whiteSpace: "pre-wrap" }}>{item.content}</p>
        <button disabled={busy || !!draft} onClick={() => { setDraft(item); setDeleteTarget(""); }}>{t("Edit", "编辑")}</button>{" "}
        {deleteTarget === item.id ? <>
          <button disabled={busy} onClick={() => void mutate({ action: "delete", id: item.id, revision: item.revision }, () => setDeleteTarget(""))}>{t("Confirm removal", "确认删除")}</button>{" "}
          <button disabled={busy} onClick={() => setDeleteTarget("")}>{t("Cancel", "取消")}</button>
        </> : <button disabled={busy || !!draft} onClick={() => setDeleteTarget(item.id)}>{t("Remove", "删除")}</button>}
      </article>)}
    </>}
  </div>;
}
