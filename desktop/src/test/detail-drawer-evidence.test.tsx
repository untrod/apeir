import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DetailDrawer } from "../components/DetailDrawer";
import { setConfig } from "../lib/api";

describe("Runtime evidence inspector", () => {
  beforeEach(() => setConfig({ url: "http://localhost:8770", token: "fake.service" }));
  afterEach(() => vi.unstubAllGlobals());

  it("loads actual CAS metadata and shows a digest mismatch without an effect claim", async () => {
    const digest = "sha256:" + "a".repeat(64);
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: {
      artifact_id: digest, artifact: { name: "original-result", digest },
      integrity: "MISMATCH", effect_verification_performed: false,
      scope: "runtime-service-artifact-cas",
    } })));
    vi.stubGlobal("fetch", fetcher);
    render(<DetailDrawer view={{ kind: "artifact", artifactId: digest }} onClose={vi.fn()} />);
    expect(await screen.findByText("MISMATCH")).toBeInTheDocument();
    expect(screen.getByText(/original-result/)).toBeInTheDocument();
    expect(screen.getByText("false")).toBeInTheDocument();
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.get("artifact_id")).toBe(digest);
  });

  it("reports unavailable evidence as an error, without retaining the previous artifact", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { name: "previous-artifact" } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: "NOT_AVAILABLE", message: "Artifact registry is unavailable" } }), { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const { rerender } = render(<DetailDrawer view={{ kind: "artifact", artifactId: "artifact_old" }} onClose={vi.fn()} />);
    await screen.findByText("previous-artifact");
    rerender(<DetailDrawer view={{ kind: "artifact", artifactId: "artifact_new" }} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Artifact registry is unavailable");
    expect(screen.queryByText("previous-artifact")).not.toBeInTheDocument();
  });

  it("keeps UNKNOWN unverified despite a passing evaluation", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: {
      task_id: "task_original", verdict: "UNKNOWN", verified: false, committed: false,
      evaluation: { score: 1, passed: true }, effect_verification: {},
      scope: "recorded-runtime-service-effect-verification",
    } })));
    vi.stubGlobal("fetch", fetcher);
    render(<DetailDrawer view={{ kind: "verification", taskId: "task_original" }} onClose={vi.fn()} />);
    expect(await screen.findByText("UNKNOWN")).toBeInTheDocument();
    expect(screen.getAllByText("false")).toHaveLength(2);
    expect(fetcher.mock.calls[0][0]).toContain("/tasks/task_original/verification");
  });

  it("loads persisted task activity and verification through the task inspector", async () => {
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      const data = path.endsWith("verification") ? { verdict: "MISMATCH", verified: false }
        : path.endsWith("timeline") ? { events: [{ event_id: "event_original", data: { work_id: "work_original" } }] }
        : { tasks: [{ task_id: "work_original", name: "Original Work", status: "blocked" }] };
      return new Response(JSON.stringify({ ok: true, data }));
    });
    vi.stubGlobal("fetch", fetcher);
    render(<DetailDrawer view={{ kind: "task", taskId: "work_original" }} onClose={vi.fn()} />);
    expect(await screen.findByText("Original Work")).toBeInTheDocument();
    expect(await screen.findByText("MISMATCH")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/event_original/)).toBeInTheDocument());
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("reads a searched Run from EventStream, rather than treating it as a tracer ID", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: {
      task_id: "run_original", events: [{ event_id: "event_persisted", data: { outcome: "UNKNOWN" } }],
    } })));
    vi.stubGlobal("fetch", fetcher);
    render(<DetailDrawer view={{ kind: "run", runId: "run_original" }} onClose={vi.fn()} />);
    expect(await screen.findByText(/event_persisted/)).toBeInTheDocument();
    expect(new URL(fetcher.mock.calls[0][0]).pathname).toBe("/api/v1/tasks/timeline");
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.get("task_id")).toBe("run_original");
  });

  it("follows the original Work cursor, stops when suspended and opens the recorded approval", async () => {
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      const request = new URL(url);
      const after = request.searchParams.get("after_sequence");
      const events = after === "0" ? [{ event_id: "read", event_type: "work.observing", sequence: 1, payload: { state: "OBSERVING", tool: "read_file", path: "src/example.py", ok: true } }]
        : [{ event_id: "approval", event_type: "work.waiting_approval", sequence: 2, payload: { state: "WAITING_FOR_APPROVAL", approval_request_id: "original_approval" } }];
      const data = request.pathname.endsWith("/events")
        ? { events, next_after_sequence: events[0].sequence }
        : { work: { run_id: "original_work", goal: { objective: "Fix example" } } };
      return new Response(JSON.stringify({ ok: true, data }));
    });
    vi.stubGlobal("fetch", fetcher);
    const navigate = vi.fn();
    const view = { kind: "work", runId: "original_work" } as const;
    const close = vi.fn();
    const { rerender } = render(<DetailDrawer view={view} onClose={close} onNavigate={navigate} />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Read src/example.py"));
    rerender(<DetailDrawer view={view} onClose={close} onNavigate={navigate} suspended />);
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/events?")).map(([url]) => new URL(url).searchParams.get("after_sequence"))).toEqual(["0"]);
    rerender(<DetailDrawer view={view} onClose={close} onNavigate={navigate} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review approval" }));
    expect(navigate).toHaveBeenCalledWith({ kind: "approval", requestId: "original_approval" });
    expect(fetcher.mock.calls.find(([url]) => url.includes("after_sequence=1"))?.[0]).toContain("/original_work/events");
    expect(fetcher.mock.calls.every(([, init]) => !init.method || init.method === "GET")).toBe(true);
    expect(fetcher.mock.calls.every(([, init]) => init.credentials === "omit")).toBe(true);
  });

  it.each([true, false])("only labels a recorded successful VM test with a snapshot as PASS (snapshot %s)", async present => {
    const digest = "sha256:" + "b".repeat(64);
    const navigate = vi.fn();
    const observation = { kind: "tool", tool: "run_project_tests", ok: true, result: {
      run_id: "test-original", test_outcome: "PASS", profile: "pytest", exit_code: 0,
      security_grade: "strong_vm", artifact_digest: digest, input_snapshot_sha256: present ? "c".repeat(64) : undefined,
    } };
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: {
      work: { run_id: "original", state: "COMPLETED", observations: [observation] },
    } })));
    vi.stubGlobal("fetch", fetcher);
    render(<DetailDrawer view={{ kind: "work", runId: "original" }} suspended onClose={vi.fn()} onNavigate={navigate} />);
    expect(await screen.findByLabelText("Recorded test run")).toHaveTextContent(present ? "PASS" : "UNKNOWN");
    fireEvent.click(screen.getByText("Test evidence"));
    fireEvent.click(screen.getByRole("button", { name: "Check artifact" }));
    expect(navigate).toHaveBeenCalledWith({ kind: "artifact", artifactId: digest });
  });
});
