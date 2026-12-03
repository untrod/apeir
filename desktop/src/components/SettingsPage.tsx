import { lazy, Suspense, useCallback, useEffect, useId, useState } from "react";
import { useTheme } from "../theme";
import { resetUIState } from "../lib/migration";
import { MemorySettings } from "./MemorySettings";
import { CredentialSettings } from "./CredentialSettings";
import { useRuntimeConfigVersion } from "../store";
import { getRuntimeConfigVersion } from "../lib/api";
import type { NativeCredentialNotice } from "../lib/nativeRuntime";
import "./SettingsPage.css";
const DeveloperPlatform = lazy(() => import("./DeveloperPlatform").then(module => ({ default: module.DeveloperPlatform })));

/** One settings page; hiding it never discards an unfinished form. */
export function SettingsPage({ onOpenModels, onOpenLayouts, onOpenApprovals, onClose, onDraftChange, hasOtherDrafts, hasProtectedChanges, initialSection = "general", initialModelSection = "models", notice = "", preferredCredential, onCredentialStored, onSectionChange, onCredentialBusyChange, credentialRequest, credentialBusy: pendingCredential = false, visible = true }: {
  onOpenModels?: () => void; onOpenLayouts?: () => void; onClose?: () => void;
  onDraftChange?: (dirty: boolean) => void; hasOtherDrafts?: () => boolean; hasProtectedChanges?: () => boolean;
  initialSection?: "general" | "models" | "memory" | "advanced";
  onSectionChange?: (section: "general" | "models" | "memory" | "advanced", modelSection: "models" | "credentials") => void;
  onCredentialBusyChange?: (busy: boolean) => void;
  credentialBusy?: boolean;
  visible?: boolean;
  credentialRequest?: { requestId: string; credentialProviderId?: string };
  initialModelSection?: "models" | "credentials"; onOpenApprovals?: () => void;
  preferredCredential?: NativeCredentialNotice | null; onCredentialStored?: (notice: NativeCredentialNotice) => void;
  notice?: string;
}) {
  const connectionVersion = useRuntimeConfigVersion();
  const { locale, setLocale, mode, setMode } = useTheme();
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const [section, setSection] = useState(initialSection);
  const [modelSection, setModelSection] = useState(initialModelSection);
  const [modelsVisited, setModelsVisited] = useState(initialSection === "models" && initialModelSection === "models");
  const [credentialsVisited, setCredentialsVisited] = useState(initialSection === "models" && initialModelSection === "credentials");
  const [recentCredential, setRecentCredential] = useState<NativeCredentialNotice | null>(null);
  const [requestedKeyProvider, setRequestedKeyProvider] = useState(credentialRequest?.credentialProviderId);
  useEffect(() => { setRequestedKeyProvider(credentialRequest?.credentialProviderId); }, [credentialRequest]);
  const [setupCredential, setSetupCredential] = useState<NativeCredentialNotice | null>(null);
  const [developer, setDeveloper] = useState(() => localStorage.getItem("nous_developer_mode") === "1");
  const [message, setMessage] = useState("");
  const [credentialDraft, setCredentialDraft] = useState(false);
  const [modelDraft, setModelDraft] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState(false);
  const [memoryVisited, setMemoryVisited] = useState(initialSection === "memory");
  const [localCredentialBusy, setCredentialBusy] = useState(false);
  const credentialBusy = pendingCredential || localCredentialBusy;
  const credentialOperation = useCallback((busy: boolean) => { setCredentialBusy(busy); onCredentialBusyChange?.(busy); }, [onCredentialBusyChange]);
  // Keep presentation navigation above a verified local session rotation.
  // It contains no credential values, grants or Runtime identities.
  useEffect(() => {
    setSection(initialSection); setModelSection(initialModelSection);
    if (initialSection === "memory") setMemoryVisited(true);
    if (initialSection === "models") {
      if (initialModelSection === "models") setModelsVisited(true); else setCredentialsVisited(true);
    }
  }, [initialSection, initialModelSection]);
  const protect = useCallback((value: boolean) => { setCredentialDraft(value); }, []);
  const protectModel = useCallback((value: boolean) => { setModelDraft(value); }, []);
  useEffect(() => { onDraftChange?.(credentialDraft || modelDraft || memoryDraft); }, [credentialDraft, modelDraft, memoryDraft, onDraftChange]);
  useEffect(() => () => onDraftChange?.(false), [onDraftChange]);
  const credential = preferredCredential || recentCredential;
  const currentCredential = credential?.version === getRuntimeConfigVersion() ? credential : null;
  const showModelSection = (next: "models" | "credentials") => {
    if (next === modelSection) return;
    if (credentialDraft || modelDraft) { setMessage(t("Save or cancel the current changes before switching model settings.", "请先保存或取消当前修改，再切换模型设置。")); return; }
    setMessage(""); setModelSection(next); onSectionChange?.(section, next);
    if (next === "models") {
      setRequestedKeyProvider(undefined);
      setModelsVisited(true);
    } else setCredentialsVisited(true);
  };
  const credentialStored = (value: NativeCredentialNotice) => {
    if (value.version !== getRuntimeConfigVersion()) return;
    if (value.modelConnection) setRequestedKeyProvider(undefined);
    setRecentCredential(value); onCredentialStored?.(value);
  };
  const openCredentials = (providerId?: string) => {
    setRequestedKeyProvider(providerId);
    showModelSection("credentials");
  };
  const navigate = (next: typeof section) => {
    setSection(next); onSectionChange?.(next, modelSection);
    if (next === "memory") setMemoryVisited(true);
    if (next === "models") { if (modelSection === "models") setModelsVisited(true); else setCredentialsVisited(true); }
  };
  const id = useId();
  const update = (action: () => void) => { try { action(); setMessage(""); } catch { setMessage(t("Preferences could not be saved. Previous settings remain available.", "偏好设置未能保存，原有设置仍可使用。")); } };
  const sections = [
    { id: "general", en: "General", zh: "通用" },
    { id: "models", en: "Models & credentials", zh: "模型与凭据" },
    { id: "memory", en: "Remember me", zh: "记住我" },
    { id: "advanced", en: "Advanced", zh: "高级" },
  ] as const;
  return <section className="app-settings" aria-label={t("Application settings", "应用设置")}>
    <header><h2>{t("Settings", "设置")}</h2>{onClose && <button disabled={credentialBusy} aria-label={t("Close settings", "关闭设置")} onClick={onClose}>×</button>}</header>
    <div className="app-settings-body">
      <nav role="tablist" aria-label={t("Settings categories", "设置分类")} aria-orientation="vertical">
        {sections.map(item => <button disabled={credentialBusy} key={item.id} id={`${id}-${item.id}`} role="tab" aria-selected={section === item.id} aria-controls={`${id}-${item.id}-body`} tabIndex={section === item.id ? 0 : -1} onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = sections.findIndex(value => value.id === item.id);
          const next = event.key === "Home" ? 0 : event.key === "End" ? sections.length - 1 : (index + (["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1) + sections.length) % sections.length;
          navigate(sections[next].id);
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
        }} onClick={() => { navigate(item.id); }}>{t(item.en, item.zh)}</button>)}
      </nav>
      <main>
        <section role="tabpanel" id={`${id}-general-body`} aria-labelledby={`${id}-general`} hidden={section !== "general"}>
          <h3>{t("Appearance & language", "外观与语言")}</h3>
          <label className="app-settings-row"><span>{t("Language", "语言")}</span><select aria-label="Studio language" value={locale} onChange={event => update(() => setLocale(event.target.value as "en" | "zh"))}><option value="en">English</option><option value="zh">中文</option></select></label>
          <label className="app-settings-row"><span>{t("Theme", "主题")}</span><select aria-label="Studio theme" value={mode} onChange={event => update(() => setMode(event.target.value as "light" | "dark" | "system"))}><option value="system">{t("System", "跟随系统")}</option><option value="dark">{t("Dark", "深色")}</option><option value="light">{t("Light", "浅色")}</option></select></label>
          {onOpenLayouts && <div className="app-settings-row"><span>{t("Saved layouts", "已保存的布局")}</span><button onClick={onOpenLayouts}>{t("Open layout library", "打开布局库")}</button></div>}
        </section>
        <section role="tabpanel" id={`${id}-models-body`} aria-labelledby={`${id}-models`} hidden={section !== "models"}>
          <h3>{t("Models & credentials", "模型与凭据")}</h3>
          <div className="app-settings-model-tabs" role="tablist" aria-label={t("Model settings", "模型设置")}>
            {(["models", "credentials"] as const).map((item, index) => <button disabled={credentialBusy} key={item} id={`${id}-${item}-tab`} role="tab" aria-selected={modelSection === item} aria-controls={`${id}-${item}-settings`} tabIndex={modelSection === item ? 0 : -1} onClick={() => showModelSection(item)} onKeyDown={event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? 1 : 1 - index;
              if (credentialDraft || modelDraft) { showModelSection(next ? "credentials" : "models"); return; }
              showModelSection(next ? "credentials" : "models");
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
            }}>{item === "models" ? t("Models", "模型") : t("API keys", "API 密钥")}</button>)}
          </div>
          <div role="tabpanel" id={`${id}-models-settings`} aria-labelledby={`${id}-models-tab`} hidden={modelSection !== "models"}>
            {modelsVisited && <Suspense fallback={<p role="status">{t("Loading models…", "正在加载模型…")}</p>}><DeveloperPlatform modelsOnly manageProviders modelConnectionsOnly locale={locale} onDraftChange={protectModel} onOpenCredentials={openCredentials} onOpenApprovals={onOpenApprovals} preferredCredential={currentCredential?.operation === "removed" ? null : currentCredential} setupCredential={setupCredential?.version === getRuntimeConfigVersion() ? setupCredential : null} /></Suspense>}
            {onOpenModels && <button onClick={onOpenModels}>{t("Open Models workspace", "打开模型工作区")}</button>}
          </div>
          <div role="tabpanel" id={`${id}-credentials-settings`} aria-labelledby={`${id}-credentials-tab`} hidden={modelSection !== "credentials"}>
            {credentialBusy && !localCredentialBusy && <p role="status">{t("Completing your model connection…", "正在完成模型连接…")}</p>}
            {currentCredential && <div className="app-settings-completion" role="status">
              <span>{currentCredential.operation === "removed" ? t("Key removed. Local Runtime reconnected.", "密钥已移除，本地运行时已重新连接。")
                : currentCredential.modelConnection === "saved" ? t("Model added. Select it in Chat.", "模型已添加，可在对话中选择。")
                : currentCredential.modelConnection === "approval" ? t("Key saved. The connection needs approval.", "密钥已保存，模型连接需要审批。")
                : currentCredential.modelConnection === "review" ? t("Key saved. Check the Models list before trying to connect again.", "密钥已保存。请先核对模型列表，再决定是否重新连接。")
                : t("Key saved. Local Runtime reconnected.", "密钥已保存，本地运行时已重新连接。")}</span>
              {currentCredential.modelConnection === "approval" && onOpenApprovals && <button onClick={onOpenApprovals}>{t("Open original approvals", "查看原始审批")}</button>}
              {currentCredential.modelConnection
                ? <button onClick={() => showModelSection("models")}>{t("View models", "查看模型")}</button>
                : currentCredential.operation !== "removed" && <button onClick={() => { setSetupCredential(currentCredential); showModelSection("models"); }}>{t("Continue to Models", "继续配置模型")}</button>}
            </div>}
            {credentialsVisited && (!pendingCredential || localCredentialBusy) && <CredentialSettings locale={locale} initialProviderId={requestedKeyProvider} connectProviderId={requestedKeyProvider} onDraftChange={protect} hasOtherDrafts={() => modelDraft || !!hasOtherDrafts?.()} onStored={credentialStored} onBusyChange={credentialOperation} />}
          </div>
        </section>
        <section role="tabpanel" id={`${id}-memory-body`} aria-labelledby={`${id}-memory`} hidden={section !== "memory"}>
          {memoryVisited && <MemorySettings key={connectionVersion} active={visible && section === "memory"} locale={locale} onDraftChange={setMemoryDraft} />}
        </section>
        <section role="tabpanel" id={`${id}-advanced-body`} aria-labelledby={`${id}-advanced`} hidden={section !== "advanced"}>
          <h3>{t("Advanced", "高级")}</h3>
          <label className="app-settings-row"><span>{t("Developer mode", "开发者模式")}</span><input type="checkbox" checked={developer} onChange={event => update(() => { const enabled = event.target.checked; localStorage.setItem("nous_developer_mode", enabled ? "1" : "0"); setDeveloper(enabled); })} /></label>
          <div className="app-settings-row"><span>{t("Reset cached interface state", "重置界面缓存")}<small>{t("Workspace files, credentials and Runtime history are retained.", "保留工作区文件、凭据和运行历史。")}</small></span><button disabled={credentialDraft || modelDraft || memoryDraft || hasProtectedChanges?.()} onClick={() => {
            if (credentialDraft || modelDraft || memoryDraft || hasProtectedChanges?.()) return;
            if (window.confirm(t("Reset interface layouts and reload?", "重置界面布局并重新载入？"))) { resetUIState(); window.location.reload(); }
          }}>{t("Reset…", "重置…")}</button></div>
        </section>
        {(message || notice) && <p role="alert">{message || notice}</p>}
      </main>
    </div>
  </section>;
}
