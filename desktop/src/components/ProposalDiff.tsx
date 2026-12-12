import type { WorkspaceProposal } from "../lib/api";
import { useTheme } from "../theme";
import { colors, space, typo } from "../design";

export function ProposalDiff({ files }: Pick<WorkspaceProposal, "files">) {
  const { locale } = useTheme();
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  return <>{files.map(file => <details key={file.path} open style={{ marginBlock: space.md, overflowWrap: "anywhere" }}>
    <summary>{file.path}</summary>
    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 280, overflow: "auto", fontFamily: typo.mono, fontSize: typo.sm, background: colors.bg, padding: space.sm }}>
      {file.diff || (file.changed ? t("Bytes changed. No line diff available.", "文件字节有变化，无法显示行差异。") : t("No content change.", "内容未变。"))}
    </pre>
    <details><summary>{t("File versions", "文件版本")}</summary><p>
      {t("Before", "修改前")} · {file.before_sha256 || t("new file", "新文件")}<br />
      {t("After", "修改后")} · {file.after_sha256}<br />
      {t("Current file", "当前文件")} · {file.current_exists === null ? "UNKNOWN" : file.current_exists ? file.current_sha256 : t("absent", "不存在")}
    </p></details>
  </details>)}</>;
}
