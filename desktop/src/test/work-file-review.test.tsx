import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkFileReview } from "../components/WorkFileReview";
import { setConfig } from "../lib/api";

const pending = {
  proposal_id: "proposal-original", manifest_ref: "digest-original",
  authorization_id: "authorization-original", approval_request_id: "approval-original",
};
const proposal = {
  ...pending, plan_id: "plan", source_work_id: "work", subject_id: "agent.apeir.work",
  state: "PROPOSED", workflow_state: "waiting_approval", approval_required: true,
  cancellation_requested: false, recovery_required: false, approval_status: "PENDING",
  detail_level: "full", file_count: 1, files: [{ path: "entry.py", expected_exists: true,
    current_exists: true, current_sha256: "old", before_sha256: "old", after_sha256: "new", diff: "-old\n+new" }],
};
const response = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const show = () => render(<WorkFileReview runId="work" planId="plan" pending={pending} />);
beforeEach(() => setConfig({ url: "http://localhost:8770", token: "fake.original" }));
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

it.each(["proposal_id", "plan_id", "source_work_id", "manifest_ref", "approval_request_id", "subject_id", "authorization_id", "detail_level"])("cannot approve or display a mismatched %s", async key => {
  const fetcher = vi.fn().mockResolvedValue(response({ ...proposal, [key]: "different" }));
  vi.stubGlobal("fetch", fetcher);
  show();
  await screen.findByRole("alert");
  expect(screen.queryByText("entry.py")).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve file changes" })).toBeNull();
  expect(fetcher).toHaveBeenCalledOnce();
});

it("refuses approval for files changed since the proposal but still allows rejection", async () => {
  const changed = { ...proposal, files: [{ ...proposal.files[0], current_sha256: "other" }] };
  const fetcher = vi.fn().mockResolvedValueOnce(response(changed)).mockResolvedValueOnce(response({ nonce: "one" }))
    .mockResolvedValueOnce(response({})).mockResolvedValueOnce(response({ ...changed, approval_status: "DENIED", approval_required: false }));
  vi.stubGlobal("fetch", fetcher);
  show();
  expect(await screen.findByRole("button", { name: "Approve file changes" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Deny file changes" }));
  await screen.findByText(/DENIED/);
  expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/v1/developer/workspace/proposals/proposal-original", "/api/v1/control/human/nonce",
    "/api/v1/approvals/approval-original/deny", "/api/v1/developer/workspace/proposals/proposal-original",
  ]);
});

it.each(["close", "identity"])("prevents dispatch after %s changes during nonce issue", async change => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn().mockResolvedValueOnce(response(proposal)).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  const view = show();
  fireEvent.click(await screen.findByRole("button", { name: "Approve file changes" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  if (change === "close") view.unmount();
  else {
    setConfig({ url: "http://localhost:8770", token: "fake.changed" });
    setConfig({ url: "http://localhost:8770", token: "fake.original" });
  }
  await act(async () => finish(response({ nonce: "one" })));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("only reads the original record when a decision response is lost", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response(proposal)).mockResolvedValueOnce(response({ nonce: "one" }))
    .mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(response({ ...proposal, approval_status: "APPROVED", approval_required: false }));
  vi.stubGlobal("fetch", fetcher);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Approve file changes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reload proposal" }));
  await screen.findByText(/APPROVED/);
  expect(fetcher.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(2);
  expect(fetcher.mock.calls.at(-1)?.[0]).toMatch(/proposals\/proposal-original$/);
});
