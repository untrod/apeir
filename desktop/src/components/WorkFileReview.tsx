import { useEffect, useRef, useState } from "react";
import { btnPrimary, btnSecondary, colors, space, typo } from "../design";
import { approvalAction, captureRuntimeConnection, fetchWorkspaceProposal, type WorkspaceProposal } from "../lib/api";
import { useTheme } from "../theme";
import { ProposalDiff } from "./ProposalDiff";

type Binding = Pick<WorkspaceProposal, "proposal_id" | "manifest_ref" | "authorization_id" | "approval_request_id">;
const keys = ["proposal_id", "manifest_ref", "authorization_id", "approval_request_id"] as const;

function isBinding(value: Record<string, unknown>): value is Binding {
  return keys.every(key => typeof value[key] === "string" && !!value[key]);
}

// A decision here only settles the existing file approval. The Work owner
// checks its journal and authorization again on an explicit resume.
export function WorkFileReview({ runId, planId, pending }: {
  runId: string;
  planId: unknown;
  pending: Record<string, unknown>;
}) {
  const { locale } = useTheme();
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const [current] = useState(captureRuntimeConnection);
  const active = useRef(false);
  const busy = useRef(false);
  const [proposal, setProposal] = useState<WorkspaceProposal>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const guard = () => {
    current();
    if (!active.current) throw new Error("Review closed");
  };

  useEffect(() => {
    active.current = true;
    let cancelled = false;
    async function inspect() {
      current();
      if (!isBinding(pending) || typeof planId !== "string") throw new Error("Missing proposal binding");
      const original = await fetchWorkspaceProposal(pending.proposal_id);
      current();
      if (cancelled) return;
      if (original.source_work_id !== runId || original.subject_id !== "agent.apeir.work" ||
          original.plan_id !== planId || !keys.every(key => original[key] === pending[key]) ||
          original.detail_level !== "full" || !Array.isArray(original.files) ||
          !original.files.length || original.file_count !== original.files.length) throw new Error("Original proposal unavailable");
      setProposal(original);
    }
    void inspect().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; active.current = false; };
  }, [pending, planId, runId, revision, current]);

  function reread() {
    setFailed(false);
    setProposal(undefined);
    setRevision(value => value + 1);
  }

  async function decide(action: "approve" | "deny") {
    if (busy.current || !proposal) return;
    busy.current = true;
    setDeciding(true);
    try {
      guard();
      await approvalAction(proposal.approval_request_id, action, guard);
      guard();
      reread();
    } catch {
      if (active.current) setFailed(true);
    } finally {
      busy.current = false;
      if (active.current) setDeciding(false);
    }
  }

  if (failed) return <div role="alert">
    <p>{t("Could not confirm the original proposal or decision. Check the original before continuing.", "无法确认原提案或审批结果，请重新核对原记录。")}</p>
    <button style={btnSecondary} onClick={reread}>{t("Reload proposal", "重新读取提案")}</button>
  </div>;
  if (!proposal) return <p role="status">{t("Reading proposed changes…", "正在读取变更…")}</p>;
  const reviewable = proposal.approval_required && proposal.approval_status === "PENDING" &&
    proposal.state === "PROPOSED" && proposal.workflow_state === "waiting_approval" &&
    proposal.cancellation_requested === false && !proposal.recovery_required;
  const unchanged = proposal.files.every(file => file.current_exists === file.expected_exists &&
    (!file.expected_exists || (!!file.before_sha256 && file.current_sha256 === file.before_sha256)));
  return <section aria-label={t("Review Work files", "审查任务文件")} style={{ fontSize: typo.sm }}>
    <strong>{t("File changes", "文件修改")} · {proposal.file_count}</strong>
    <ProposalDiff files={proposal.files} />
    {reviewable ? <>
      {!unchanged && <p role="alert" style={{ color: colors.warning }}>{t("Some original files changed or cannot be checked.", "原文件已变化或无法核对。")}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: space.sm }}>
        <button type="button" style={btnPrimary} disabled={deciding || !unchanged} onClick={() => void decide("approve")}>{t("Approve file changes", "批准文件修改")}</button>
        <button type="button" style={btnSecondary} disabled={deciding} onClick={() => void decide("deny")}>{t("Deny file changes", "拒绝文件修改")}</button>
      </div>
    </> : <p role="status">{t("File approval", "文件审批")} · {proposal.approval_status || "UNKNOWN"}</p>}
    <p>{t("After review, choose Resume original task in Tasks. Tests require separate admission.", "审查后，请在任务面板选择「恢复原任务」。测试需要单独授权。")}</p>
  </section>;
}
