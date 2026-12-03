import { describe, expect, it } from "vitest";

import { runtimeActivityLabel, summarizeRuntimeActivity } from "../lib/runtimeActivity";

describe("runtime activity summary", () => {
  it("summarizes model, tool, artifact, and usage progress", () => {
    const summary = summarizeRuntimeActivity([
      { event_type: "plan.created", payload: {} },
      { event_type: "model.invocation.completed", payload: { iteration: 2, usage: { total_tokens: 120 } } },
      { event_type: "tool.completed", payload: { tool: "write_file", ok: true } },
      { event_type: "artifact.created", payload: { path: "project/main.py" } },
    ]);

    expect(summary.iteration).toBe(2);
    expect(summary.completedTools).toBe(1);
    expect(summary.artifacts).toBe(1);
    expect(summary.tokens).toBe(120);
    expect(summary.current).toContain("project/main.py");
  });

  it("distinguishes tool completion from independent verification and unknown outcomes", () => {
    expect(runtimeActivityLabel({ event_type: "tool.completed", payload: { tool: "read_file", ok: true } })).toBe("read_file completed");
    const summary = summarizeRuntimeActivity([
      { event_type: "tool.completed", payload: { tool: "a", ok: true } },
      { event_type: "tool.completed", payload: { tool: "b", ok: false } },
      { event_type: "tool.completed", payload: { tool: "c" } },
    ]);
    expect(summary.completedTools).toBe(1);
    expect(summary.failedTools).toBe(1);
    expect(summary.unknownTools).toBe(1);
    expect(summary.current).toBe("c UNKNOWN");
    expect(runtimeActivityLabel({ event_type: "verification.completed" })).toBe("Verification UNKNOWN");
  });

  it("shows actual model failures and approval waits instead of stale running labels", () => {
    const events = [{ event_type: "model.invocation.failed", payload: { model_id: "cloud/vendor/model", iteration: 2 } }];
    expect(summarizeRuntimeActivity(events).current).toBe("cloud/vendor/model · iteration 2 failed");
    expect(summarizeRuntimeActivity([...events, { event_type: "approval.requested", payload: {} }]).current).toBe("Waiting for approval");
    expect(summarizeRuntimeActivity([...events, { event_type: "work.model.invalid", payload: { reason: "untrusted response" } }]).current).toBe("Model response needs review · task paused");
  });
  it("shows localized Work actions, confirmed reads, and approval without exposing arguments", () => {
    const request = { event_type: "model.invocation.started", payload: { requested_model_id: "deepseek/flash", iteration: 1, input_manifest: { message_count: 3 } } };
    const call = { event_type: "work.action.dispatched", payload: { action: { tool: "read_file", arguments: { path: "fake-private-path" } } } };
    const read = { event_type: "work.observing", payload: { tool: "read_file", ok: true, path: "src/main.py", start_line: 4, end_line: 8 } };
    const pending = { event_type: "tool.completed", payload: { tool: "propose_files", ok: false, approval_request_id: "original-approval" } };
    const approval = { event_type: "work.waiting_approval" };
    const summary = summarizeRuntimeActivity([request, call, read, pending, approval, approval], "zh");
    expect(summary.recent).toEqual([
      "开始请求 deepseek/flash · 第 1 轮 · 3 条输入消息",
      "开始调用 read_file",
      "已读取 src/main.py · 第 4–8 行",
      "propose_files 等待审批",
      "等你审批",
    ]);
    expect(summary.completedTools).toBe(1);
    expect(summary.failedTools).toBe(0);
    expect(runtimeActivityLabel({ ...read, payload: { ...read.payload, ok: false } }, "zh")).toBe("read_file 失败");
    expect(runtimeActivityLabel({ event_type: "work.observing", payload: { tool: "skill_load", ok: true, skill_id: "python-review" } }, "zh")).toBe("已载入技能 python-review");
  });
  it("keeps absent or explicitly unknown usage unknown and does not double count lane events", () => {
    expect(summarizeRuntimeActivity([]).tokens).toBeNull();
    expect(summarizeRuntimeActivity([{ event_type: "model.invocation.completed", payload: {} }]).tokens).toBeNull();
    expect(summarizeRuntimeActivity([{ event_type: "model.invocation.completed", payload: { usage: { total_tokens: 0, counter_measurements: { total_tokens: "unknown" } } } }]).tokens).toBeNull();
    expect(summarizeRuntimeActivity([
      { event_type: "model.lane.completed", payload: { usage: { total_tokens: 20 } } },
      { event_type: "model.invocation.completed", payload: { usage: { total_tokens: 20 } } },
    ]).tokens).toBe(20);
  });
});
