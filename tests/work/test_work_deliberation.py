from __future__ import annotations

import json

import pytest
from typer.testing import CliRunner

from nous_runtime.events import RunEvent
from nous_runtime.model_runtime import GatewayResponse
from nous_runtime.planner.plan import TaskStatus
from nous_runtime.work import ModelWorkDeliberator, WorkHarness
from nous_runtime.work.cli import work_app
from nous_runtime.work.deliberation import verify_recorded_work


class StubFacade:
    def __init__(
        self,
        decision,
        *,
        finish_reason: str = "completed",
        usage: dict | None = None,
        tool_calls: tuple[dict, ...] = (),
    ):
        self.decision = decision
        self.finish_reason = finish_reason
        self.usage = usage or {}
        self.tool_calls = tool_calls
        self.requests = []

    def try_invoke_sync(self, request):
        self.requests.append(request)
        return GatewayResponse(
            request_id="request-1",
            structured_output=self.decision,
            tool_calls=self.tool_calls,
            finish_reason=self.finish_reason,
            usage=self.usage,
        )


def test_model_deliberator_uses_structured_gateway_contract(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix this behavior")
    facade = StubFacade(
        {
            "status": "complete",
            "summary": "The explanation is ready",
            "confidence": "high",
            "output": "answer",
        }
    )

    decision = ModelWorkDeliberator(
        facade,
        tool_capabilities=(
            {"category": "files", "tool_count": 3, "authority": "none"},
        ),
    )(harness.context_for(snapshot))

    assert decision.status.value == "complete"
    request = facade.requests[0]
    assert request.operation.value == "structured_output"
    assert request.response_schema["properties"]["status"]["enum"]
    assert request.metadata["source"] == "work.harness"
    assert request.metadata["temperature"] == 0.1
    assert "JSON object" in request.messages[0]["content"]
    assert "Do not choose blocked" in request.messages[0]["content"]
    assert "complete and blocked are invalid" in request.messages[0]["content"]
    assert (
        "Never call coding, reasoning, or evaluation as tools"
        in (request.messages[0]["content"])
    )
    assert request.timeout_s == 180.0
    assert request.budget.max_tokens == 1536
    assert request.reasoning_mode.value == "disabled"
    assert request.reasoning_effort.value == "none"
    payload = json.loads(request.messages[1]["content"])
    assert payload["decision_schema"] == request.response_schema
    assert payload["tool_capability_catalog"][0]["category"] == "files"
    assert payload["tool_capability_catalog"][0]["authority"] == "none"
    assert payload["work"]["conversation"] == {}
    assert "created_at" not in payload["work"]["goal"]
    assert payload["work"]["plan"]["tasks"]
    assert all("capability_id" not in task for task in payload["work"]["plan"]["tasks"])
    assert all(
        "objective" not in event["payload"]
        and "plan" not in event["payload"]
        and "assessment" not in event["payload"]
        for event in payload["work"]["recent_events"]
    )


@pytest.mark.parametrize("oversized_field", ["objective", "constraints"])
def test_model_input_overflow_does_not_dispatch_a_partial_goal(
    tmp_path, oversized_field
):
    objective = "Explain the project"
    constraints = {"final_instruction": "Keep all original files unchanged"}
    if oversized_field == "objective":
        objective = "Analyze " + "public requirement " * 6000 + " END_OF_ORIGINAL_GOAL"
    else:
        constraints["requirements"] = "public constraint " * 6000
    harness = WorkHarness(tmp_path)
    original = harness.create(objective, constraints=constraints)
    facade = StubFacade(
        {"status": "complete", "summary": "Must not be reached", "confidence": "high"}
    )
    decision = ModelWorkDeliberator(facade)(harness.context_for(original))
    assert decision.status.value == "ask_user"
    assert decision.phase == "WAIT"
    assert "Work model input exceeds" in decision.summary
    assert facade.requests == []
    reopened = WorkHarness(tmp_path).require(original.run_id)
    assert reopened.goal.objective == objective
    assert reopened.goal.constraints == constraints
    assert reopened.pending_action == {}


def test_oversized_input_waits_durably_without_provider_or_tool_execution(tmp_path):
    from nous_runtime.events import RunState

    harness = WorkHarness(tmp_path)
    objective = ("Explain " + "public requirement " * 6000).strip()
    original = harness.create(objective, constraints={"read_only": True})
    facade = StubFacade(
        {"status": "complete", "summary": "Must not be reached", "confidence": "high"}
    )
    result = harness.run(original.run_id, deliberator=ModelWorkDeliberator(facade))
    assert result.state is RunState.WAITING_USER
    assert facade.requests == []
    reopened = WorkHarness(tmp_path).require(original.run_id)
    assert reopened.state is RunState.WAITING_USER
    assert reopened.goal.objective == objective
    assert "No Provider request was dispatched" in reopened.goal.blocker
    assert not reopened.pending_action and not reopened.observations


def test_large_tool_output_keeps_work_running_with_original_evidence(tmp_path):
    harness = WorkHarness(tmp_path)
    objective = "Fix the failures in this repository"
    constraints = {"final_instruction": "Keep the test suite intact"}
    snapshot = harness.create(objective, constraints=constraints)
    source = "def target():\n" + "# intermediate source\n" * 5200 + "    return 42\n"
    output = (
        "Running tests\n"
        + "intermediate output\n" * 500
        + "AssertionError: expected 43\n"
    )
    snapshot.observations.extend(
        [
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "action_sequence": 11,
                "result": {
                    "path": "src/example.py",
                    "sha256": "d" * 64,
                    "content": source,
                },
            },
            {
                "kind": "tool",
                "tool": "shell_stderr",
                "ok": True,
                "action_sequence": 12,
                "result": {
                    "session_id": "original-test",
                    "next_cursor": 80000,
                    "text": output,
                },
            },
        ]
    )
    harness.persist_progress(snapshot, "work.observing", {})
    reopened = WorkHarness(tmp_path)
    facade = StubFacade(
        {"status": "ask_user", "summary": "Inspect failure", "confidence": "high"}
    )
    ModelWorkDeliberator(facade, event_stream=reopened.events)(
        reopened.context_for(reopened.require(snapshot.run_id))
    )

    encoded = facade.requests[0].messages[1]["content"]
    assert len(encoded) < 15_000
    work = json.loads(encoded)["work"]
    assert work["goal"]["objective"] == objective
    assert work["goal"]["constraints"] == constraints
    read, stderr = work["recent_observations"]
    assert read["action_sequence"] == 11
    assert read["result"]["sha256"] == "d" * 64
    assert read["excerpted_fields"] == ["content"]
    assert read["result"]["content"].startswith("def target():")
    assert read["result"]["content"].endswith("    return 42\n")
    assert stderr["result"]["next_cursor"] == 80000
    assert stderr["result"]["text"].endswith("AssertionError: expected 43\n")
    prepared = next(
        event
        for event in reopened.events.load_events(snapshot.run_id)
        if event.event_type == "model.invocation.started"
    )
    assert prepared.payload["input_manifest"]["evidence_characters_omitted"] > 96_000
    assert (
        reopened.require(snapshot.run_id).observations[0]["result"]["content"] == source
    )


def test_model_input_keeps_complete_json_and_tail_constraints_within_bound(tmp_path):
    objective = "Explain " + "工程要求 " * 3000 + " END_OF_ORIGINAL_GOAL"
    constraints = {"final_instruction": "Do not modify Kernel or send private files"}
    harness = WorkHarness(tmp_path)
    original = harness.create(objective, constraints=constraints)
    facade = StubFacade(
        {"status": "complete", "summary": "Analysis only", "confidence": "high"}
    )
    ModelWorkDeliberator(facade)(harness.context_for(original))
    content = facade.requests[0].messages[1]["content"]
    assert len(content) <= 96_000
    payload = json.loads(content)
    assert payload["work"]["goal"]["objective"] == objective
    assert payload["work"]["goal"]["constraints"] == constraints
    assert payload["decision_schema"] == facade.requests[0].response_schema


def test_model_input_character_bound_is_inclusive_without_partial_dispatch(
    tmp_path, monkeypatch
):
    from nous_runtime.work import deliberation

    harness = WorkHarness(tmp_path)
    original = harness.create("Explain this project", constraints={"read_only": True})
    context = harness.context_for(original)
    facade = StubFacade(
        {"status": "complete", "summary": "Analysis only", "confidence": "high"}
    )
    deliberator = ModelWorkDeliberator(facade)
    deliberator(context)
    size = len(facade.requests[-1].messages[1]["content"])
    monkeypatch.setattr(deliberation, "_DECISION_INPUT_CHARACTER_LIMIT", size)
    deliberator(context)
    assert len(facade.requests) == 2
    monkeypatch.setattr(deliberation, "_DECISION_INPUT_CHARACTER_LIMIT", size - 1)
    assert deliberator(context).status.value == "ask_user"
    assert len(facade.requests) == 2


@pytest.mark.parametrize("missing_tool", [False, True])
def test_model_deliberator_maps_native_patch_call_to_action_envelope(
    tmp_path, missing_tool
):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.loaded_tools["patch_file"] = {
        "tool_id": "patch_file",
        "description": "Patch exact source context",
        "effect_class": "write",
        "input_schema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "expected": {"type": "string"},
                "replacement": {"type": "string"},
            },
            "required": ["path", "expected", "replacement"],
        },
    }
    snapshot.observations.append(
        {
            "kind": "tool",
            "tool": "read_file",
            "ok": True,
            "plan_revision": snapshot.plan.revision,
            "result": {
                "ok": True,
                "path": "src/example.py",
                "start_line": 1,
                "end_line": 20,
                "content": "def value():\n    return 1",
                "sha256": "source-digest",
            },
        }
    )
    facade = StubFacade(
        None,
        tool_calls=(
            {
                "id": "call-patch",
                "type": "function",
                "function": {
                    "name": "patch_file",
                    "arguments": json.dumps(
                        {
                            "path": "src/example.py",
                            "expected": "return 1",
                            "replacement": "return 2",
                        }
                    ),
                },
            },
        ),
    )

    if missing_tool:
        facade.tool_calls = ()
        facade.decision = {
            "status": "complete",
            "summary": "Claimed done without a tool",
            "confidence": "high",
        }
        with pytest.raises(RuntimeError, match="requires exactly one native tool call"):
            ModelWorkDeliberator(facade)(harness.context_for(snapshot))
        assert len(facade.requests) == 1
        assert not (tmp_path / "src/example.py").exists()
        return
    decision = ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    assert decision.phase == "ACT"
    assert decision.action_source == "provider_native_tool_call"
    assert decision.tool_name == "patch_file"
    assert decision.tool_arguments["replacement"] == "return 2"
    assert decision.step_id == "execute_1"
    request = facade.requests[0]
    assert request.metadata["work_phase"] == "ACT"
    assert request.metadata["tool_choice"] == "auto"
    assert request.operation.value == "tool_calling"
    assert not request.response_schema
    assert [item["function"]["name"] for item in request.tools] == ["patch_file"]
    payload = json.loads(request.messages[1]["content"])
    assert payload["available_tools"] == ["patch_file"]
    assert payload["work"]["loaded_tools"] == [
        {"tool_id": "patch_file", "effect_class": "write"}
    ]
    assert (
        request.tools[0]["function"]["parameters"]
        == snapshot.loaded_tools["patch_file"]["input_schema"]
    )
    assert payload["execution_progress"] == {
        "phase": "ACT",
        "evidence_sufficient": True,
        "workspace_changed": False,
        "execution_started": False,
        "tests_run": False,
        "diff_reviewed": False,
        "verification_passed": False,
    }


@pytest.mark.parametrize("missing_tool", [False, True])
def test_model_deliberator_requires_shell_start_after_workspace_change(
    tmp_path, missing_tool
):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.loaded_tools["shell_start"] = {
        "tool_id": "shell_start",
        "description": "Start a governed test process",
        "effect_class": "execute",
        "input_schema": {
            "type": "object",
            "properties": {"command": {"type": "array"}},
            "required": ["command"],
        },
    }
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "plan_revision": snapshot.plan.revision,
                "result": {"path": "src/example.py", "sha256": "old"},
            },
            {
                "kind": "tool",
                "tool": "patch_file",
                "ok": True,
                "plan_revision": snapshot.plan.revision,
                "result": {
                    "ok": True,
                    "change": {
                        "path": "src/example.py",
                        "before_digest": "old",
                        "after_digest": "new",
                    },
                },
            },
        )
    )
    facade = StubFacade(
        None,
        tool_calls=(
            {
                "id": "call-test",
                "function": {
                    "name": "shell_start",
                    "arguments": '{"command":["pytest","-q"]}',
                },
            },
        ),
    )

    if missing_tool:
        facade.tool_calls = ()
        facade.decision = {
            "status": "complete",
            "summary": "Claimed tests passed without execution",
            "confidence": "high",
        }
        with pytest.raises(RuntimeError, match="requires exactly one native tool call"):
            ModelWorkDeliberator(facade)(harness.context_for(snapshot))
        assert len(facade.requests) == 1
        assert all(row.get("tool") != "shell_start" for row in snapshot.observations)
        return
    decision = ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    assert decision.phase == "VERIFY"
    assert decision.tool_name == "shell_start"
    assert facade.requests[0].metadata["tool_choice"] == "auto"
    assert not facade.requests[0].response_schema


def test_model_deliberator_does_not_advance_after_noop_patch(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "plan_revision": snapshot.plan.revision,
                "result": {"path": "src/example.py", "sha256": "same"},
            },
            {
                "kind": "tool",
                "tool": "patch_file",
                "ok": True,
                "plan_revision": snapshot.plan.revision,
                "result": {
                    "ok": True,
                    "changed": False,
                    "change": {
                        "path": "src/example.py",
                        "before_digest": "same",
                        "after_digest": "same",
                    },
                },
            },
        )
    )
    facade = StubFacade(
        {"status": "blocked", "summary": "no change", "confidence": "high"}
    )

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    payload = json.loads(facade.requests[0].messages[1]["content"])
    progress = payload["execution_progress"]
    assert progress["phase"] == "ACT"
    assert progress["workspace_changed"] is False


def test_model_deliberator_classifies_structured_output_budget_exhaustion(
    tmp_path,
):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix this behavior")
    facade = StubFacade(
        None,
        finish_reason="length",
        usage={
            "output_tokens": 1024,
            "reasoning_tokens": 1024,
        },
    )

    with pytest.raises(
        RuntimeError,
        match=(
            r"exhausted the output budget.*max_output_tokens=1024, "
            r"output_tokens=1024, reasoning_tokens=1024"
        ),
    ):
        ModelWorkDeliberator(
            facade,
            max_output_tokens=1024,
        )(harness.context_for(snapshot))


@pytest.mark.parametrize(
    "usage,label",
    [
        ({}, "unknown"),
        ({"output_tokens": None, "reasoning_tokens": None}, "unknown"),
        ({"output_tokens": 0, "reasoning_tokens": 0}, "0"),
    ],
)
def test_output_budget_diagnostic_distinguishes_missing_and_reported_zero(
    tmp_path, usage, label
):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Explain the result")
    facade = StubFacade(None, finish_reason="length", usage=usage)
    with pytest.raises(RuntimeError) as caught:
        ModelWorkDeliberator(facade)(harness.context_for(snapshot))
    assert f"output_tokens={label}, reasoning_tokens={label}" in str(caught.value)


def test_model_deliberator_bounds_event_history_and_failure_text(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    for index in range(12):
        harness.events.emit(
            RunEvent(
                run_id=snapshot.run_id,
                task_id=snapshot.goal.goal_id,
                event_type="run.failed",
                actor="test",
                payload={"reason": f"failure-{index}-" + ("x" * 600)},
            )
        )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    payload = json.loads(facade.requests[0].messages[1]["content"])
    events = payload["work"]["recent_events"]
    assert len(events) == 6
    assert events[-1]["payload"]["reason"].endswith("…")
    assert len(events[-1]["payload"]["reason"]) == 201


def test_model_deliberator_deduplicates_catalog_observation_schemas(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    tool = {
        "tool_id": "read_file",
        "description": "Read one file",
        "effect_class": "read",
        "approval_policy": "none",
        "input_schema": {"type": "object"},
        "output_schema": {"type": "object", "description": "large duplicate"},
        "metadata": {"provider": "workspace"},
    }
    snapshot.loaded_tools["read_file"] = tool
    snapshot.observations.append(
        {
            "kind": "tool",
            "tool": "catalog_expand",
            "ok": True,
            "result": {"ok": True, "category": "files", "tools": [tool]},
        }
    )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    work = json.loads(facade.requests[0].messages[1]["content"])["work"]
    assert work["recent_observations"][-1]["result"]["tool_ids"] == ["read_file"]
    assert "tools" not in work["recent_observations"][-1]["result"]
    assert "output_schema" not in work["loaded_tools"][0]


def test_model_deliberator_compacts_workspace_listing_and_verification_history(
    tmp_path,
):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.observations.extend(
        (
            {"kind": "verification", "ok": False, "result": {"error": "old"}},
            {
                "kind": "tool",
                "tool": "list_workspace",
                "ok": True,
                "result": {
                    "ok": True,
                    "entries": [
                        {"path": "src/example.py", "type": "file", "size_bytes": 10}
                    ],
                },
            },
            {"kind": "verification", "ok": False, "result": {"error": "new"}},
        )
    )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    observations = json.loads(facade.requests[0].messages[1]["content"])["work"][
        "recent_observations"
    ]
    assert [item["kind"] for item in observations].count("verification") == 1
    listing = next(
        item for item in observations if item.get("tool") == "list_workspace"
    )
    assert listing["result"]["paths"] == ["src/example.py"]
    assert "entries" not in listing["result"]


def test_model_deliberator_keeps_latest_source_and_test_content(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "search_workspace",
                "ok": True,
                "result": {
                    "ok": True,
                    "matches": [
                        {
                            "path": ".venv/Lib/site-packages/vendor.py",
                            "line": 1,
                            "text": "dependency",
                        },
                        {
                            "path": "src/example.py",
                            "line": 5,
                            "text": "relevant " + ("x" * 300),
                        },
                    ],
                },
            },
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "result": {
                    "ok": True,
                    "path": "docs/example.rst",
                    "content": "old documentation body",
                    "sha256": "old",
                },
            },
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "result": {
                    "ok": True,
                    "path": "src/example.py",
                    "content": "latest source body",
                    "sha256": "new",
                },
            },
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "result": {
                    "ok": True,
                    "path": "tests/test_example.py",
                    "content": "focused regression body",
                    "sha256": "test",
                },
            },
        )
    )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    observations = json.loads(facade.requests[0].messages[1]["content"])["work"][
        "recent_observations"
    ]
    search = next(
        item for item in observations if item.get("tool") == "search_workspace"
    )
    assert [match["path"] for match in search["result"]["matches"]] == [
        "src/example.py"
    ]
    assert len(search["result"]["matches"][0]["text"]) == 160
    reads = [item for item in observations if item.get("tool") == "read_file"]
    assert "content" not in reads[0]["result"]
    assert reads[1]["result"]["content"] == "latest source body"
    assert reads[2]["result"]["content"] == "focused regression body"


def test_model_deliberator_preserves_web_source_and_read_evidence(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create(
        "Fix the report at https://github.com/example/project/issues/42"
    )
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "web_fetch",
                "ok": True,
                "result": {
                    "ok": True,
                    "url": "https://github.com/example/project/issues/42",
                    "content": "issue body " + ("x" * 20_000),
                    "content_hash": "web-digest",
                },
            },
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "result": {
                    "ok": True,
                    "path": "src/example.py",
                    "content": "source body",
                    "sha256": "source-digest",
                },
            },
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "result": {
                    "ok": True,
                    "path": "tests/test_example.py",
                    "content": "test body",
                    "sha256": "test-digest",
                },
            },
            *(
                {
                    "kind": "tool",
                    "tool": "list_workspace",
                    "ok": True,
                    "result": {"ok": True, "entries": [{"path": f"later-{index}"}]},
                }
                for index in range(8)
            ),
        )
    )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    observations = json.loads(facade.requests[0].messages[1]["content"])["work"][
        "recent_observations"
    ]
    web = next(item for item in observations if item.get("tool") == "web_fetch")
    assert web["result"]["content"].startswith("issue body")
    assert len(web["result"]["content"]) == 12_000
    reads = [item for item in observations if item.get("tool") == "read_file"]
    assert {item["result"]["content"] for item in reads} == {
        "source body",
        "test body",
    }


def test_model_deliberator_preserves_search_and_distinct_web_sources(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Research two official sources and write a report")
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "web_search",
                "ok": True,
                "result": {"ok": True, "query": "official APIs", "results": []},
            },
            {
                "kind": "tool",
                "tool": "web_fetch",
                "ok": True,
                "result": {
                    "ok": True,
                    "url": "https://docs.example.test/python#api",
                    "content": "python evidence",
                    "content_hash": "python-digest",
                },
            },
            {
                "kind": "tool",
                "tool": "web_fetch",
                "ok": True,
                "result": {
                    "ok": True,
                    "url": "https://docs.example.test/rust#api",
                    "content": "rust evidence",
                    "content_hash": "rust-digest",
                },
            },
            {
                "kind": "tool",
                "tool": "web_fetch",
                "ok": True,
                "result": {
                    "ok": True,
                    "url": "https://docs.example.test/python",
                    "content": "duplicate python evidence",
                    "content_hash": "python-digest",
                },
            },
            *(
                {
                    "kind": "tool",
                    "tool": "catalog_expand",
                    "ok": True,
                    "result": {"ok": True, "category": f"later-{index}", "tools": []},
                }
                for index in range(8)
            ),
        )
    )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    observations = json.loads(facade.requests[0].messages[1]["content"])["work"][
        "recent_observations"
    ]
    assert any(item.get("tool") == "web_search" for item in observations)
    web = [item for item in observations if item.get("tool") == "web_fetch"]
    assert {item["result"]["url"].split("#", 1)[0].rstrip("/") for item in web} == {
        "https://docs.example.test/python",
        "https://docs.example.test/rust",
    }


def test_model_deliberator_bounds_git_and_shell_observation_text(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "read_file",
                "ok": True,
                "result": {
                    "path": "src/example.py",
                    "content": "source",
                    "sha256": "source-digest",
                },
            },
            {
                "kind": "tool",
                "tool": "shell_stdout",
                "ok": True,
                "result": {
                    "ok": True,
                    "session_id": "ps_fixture",
                    "state": "EXITED",
                    "text": "s" * 20_000,
                },
            },
            {
                "kind": "tool",
                "tool": "git_diff",
                "ok": True,
                "result": {
                    "ok": True,
                    "exit_code": 0,
                    "stdout": "d" * 30_000,
                    "security_grade": "strong_vm",
                },
            },
        )
    )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    observations = json.loads(facade.requests[0].messages[1]["content"])["work"][
        "recent_observations"
    ]
    shell = next(item for item in observations if item.get("tool") == "shell_stdout")
    diff = next(item for item in observations if item.get("tool") == "git_diff")
    assert len(shell["result"]["text"]) == 6_000
    assert shell["result"]["truncated"] is True
    assert len(diff["result"]["stdout"]) == 6_000
    assert diff["result"]["truncated"] is True
    assert diff["result"]["security_grade"] == "strong_vm"


def test_model_deliberator_injects_minimal_evidence_reuse_delta(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.observations.append(
        {
            "kind": "evidence_reuse",
            "tool": "read_file",
            "ok": True,
            "action_sequence": 4,
            "plan_revision": snapshot.plan.revision,
            "result": {
                "ok": True,
                "already_covered": True,
                "new_evidence": False,
                "path": "src/example.py",
                "requested_range": [20, 30],
                "covered_range": [1, 100],
                "sha256": "source-digest",
                "reused_action_sequence": 3,
                "progress_delta": "reuse_evidence_then_act",
                "content": "must not be reinjected",
            },
        }
    )
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    observations = json.loads(facade.requests[0].messages[1]["content"])["work"][
        "recent_observations"
    ]
    reuse = next(item for item in observations if item["kind"] == "evidence_reuse")
    assert reuse["result"]["already_covered"] is True
    assert reuse["result"]["progress_delta"] == "reuse_evidence_then_act"
    assert "content" not in reuse["result"]


def test_model_deliberator_compacts_plan_tool_results(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.plan.tasks[0].result = {
        "ok": True,
        "path": "src/example.py",
        "sha256": "digest",
        "content": "large source body that must not be repeated in the plan",
    }
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    plan = json.loads(facade.requests[0].messages[1]["content"])["work"]["plan"]
    result = plan["tasks"][0]["result"]
    assert result == {"ok": True, "path": "src/example.py", "sha256": "digest"}


def test_model_deliberator_exposes_recommended_skills(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    facade = StubFacade({"status": "blocked", "summary": "done", "confidence": "high"})

    ModelWorkDeliberator(facade)(harness.context_for(snapshot))

    work = json.loads(facade.requests[0].messages[1]["content"])["work"]
    assert work["assessment"]["candidate_skills"] == ["code-engineer"]


def test_recorded_work_verifier_requires_tool_evidence_when_assessed(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")

    missing = verify_recorded_work(harness.context_for(snapshot))
    snapshot.observations.extend(
        _completed_code_work_observations(snapshot.plan.revision)
    )
    for task in snapshot.plan.tasks:
        if task.task_id != "verify":
            task.status = TaskStatus.COMPLETED
    recorded = verify_recorded_work(harness.context_for(snapshot))

    assert missing["ok"] is False
    assert recorded["ok"] is True
    assert recorded["missing_progress_facts"] == []


def test_recorded_work_verifier_uses_latest_result_for_current_plan(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    revision = snapshot.plan.revision
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "workspace_action",
                "step_id": "execute_1",
                "ok": False,
                "plan_revision": revision,
            },
            {
                "kind": "tool",
                "tool": "workspace_action",
                "step_id": "execute_1",
                "ok": True,
                "plan_revision": revision,
            },
            *_completed_code_work_observations(revision),
        )
    )
    for task in snapshot.plan.tasks:
        if task.task_id != "verify":
            task.status = TaskStatus.COMPLETED

    result = verify_recorded_work(harness.context_for(snapshot))

    assert result["ok"] is True
    assert result["failed_tool_observations"] == 0


def test_recorded_work_verifier_ignores_denied_unregistered_tool_name(tmp_path):
    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    revision = snapshot.plan.revision
    snapshot.loaded_tools["workspace_action"] = {"tool_id": "workspace_action"}
    snapshot.observations.extend(
        (
            {
                "kind": "tool",
                "tool": "reasoning",
                "ok": False,
                "plan_revision": revision,
                "result": {"error": "tool is unavailable: reasoning"},
            },
            {
                "kind": "tool",
                "tool": "workspace_action",
                "ok": True,
                "plan_revision": revision,
                "result": {"ok": True},
            },
            *_completed_code_work_observations(revision),
        )
    )
    for task in snapshot.plan.tasks:
        if task.task_id != "verify":
            task.status = TaskStatus.COMPLETED

    result = verify_recorded_work(harness.context_for(snapshot))

    assert result["ok"] is True
    assert result["failed_tool_observations"] == 0
    assert result["successful_tool_observations"] == 1


def _completed_code_work_observations(revision):
    observations = (
        {
            "kind": "tool",
            "tool": "read_file",
            "ok": True,
            "plan_revision": revision,
            "result": {"path": "src/example.py", "sha256": "before"},
        },
        {
            "kind": "tool",
            "tool": "patch_file",
            "ok": True,
            "plan_revision": revision,
            "result": {
                "change": {
                    "path": "src/example.py",
                    "before_digest": "before",
                    "after_digest": "after",
                }
            },
        },
        {
            "kind": "tool",
            "tool": "shell_start",
            "ok": True,
            "plan_revision": revision,
            "result": {
                "command": ["pytest", "-q"],
                "state": "EXITED",
                "exit_code": 0,
            },
        },
        {
            "kind": "tool",
            "tool": "git_diff",
            "ok": True,
            "plan_revision": revision,
            "result": {"stdout": "diff --git a/src/example.py b/src/example.py"},
        },
    )
    for sequence, observation in enumerate(observations, start=1):
        observation["action_sequence"] = sequence
    return observations


def test_work_cli_lists_durable_runs_without_loading_a_model(tmp_path):
    harness = WorkHarness(tmp_path)
    created = harness.create("Explain one function")

    result = CliRunner().invoke(
        work_app,
        ["list", "--root", str(tmp_path), "--json"],
    )

    assert result.exit_code == 0
    assert created.run_id in result.stdout


@pytest.mark.parametrize(
    "source,expected,rejected",
    [
        ('__version__ = "3.1"\n', '.__version__ = "3.1"', True),
        ("first\r\nsecond\r\n", "first\nsecond\n", False),
        ("first\r\nsecond\r\n", "not present", True),
        ("repeat\nrepeat", "repeat", True),
        ("line", "line\n", True),
        ("line\n", "line", False),
    ],
)
def test_native_patch_preflight_uses_only_a_complete_recorded_read(
    tmp_path, source, expected, rejected
):
    import hashlib
    from nous_runtime.work.deliberation import InvalidModelDecision

    harness = WorkHarness(tmp_path)
    snapshot = harness.create("Fix the code in this repository")
    snapshot.loaded_tools["patch_file"] = {
        "tool_id": "patch_file",
        "effect_class": "write",
        "input_schema": {"type": "object"},
    }
    read = {
        "path": "src/example.py",
        "start_line": 1,
        "content": "\n".join(source.splitlines()),
        "sha256": hashlib.sha256(source.encode()).hexdigest(),
    }
    snapshot.observations.append(
        {
            "kind": "tool",
            "tool": "read_file",
            "ok": True,
            "plan_revision": snapshot.plan.revision,
            "result": read,
        }
    )
    facade = StubFacade(
        None,
        tool_calls=(
            {
                "name": "patch_file",
                "arguments": {
                    "path": read["path"],
                    "expected": expected,
                    "replacement": "next",
                },
            },
        ),
    )
    decide = ModelWorkDeliberator(facade)
    if rejected:
        with pytest.raises(InvalidModelDecision) as error:
            decide(harness.context_for(snapshot))
        assert error.value.code == "MODEL_PATCH_CONTEXT_INVALID"
        assert len(facade.requests) == 1
    else:
        assert decide(harness.context_for(snapshot)).tool_name == "patch_file"
    read["content"] = "partial or redacted"
    assert decide(harness.context_for(snapshot)).tool_name == "patch_file"


def test_grouped_edit_limits_native_actions_and_keeps_digest_with_host(tmp_path):
    from nous_runtime.chat.agent_tools import WorkspaceToolRuntime
    from nous_runtime.work.deliberation import InvalidModelDecision

    harness = WorkHarness(tmp_path)
    snapshot = harness.create(
        "Fix the code in this repository", constraints={"group_file_edits": True}
    )
    for spec in WorkspaceToolRuntime(
        str(tmp_path), allow_mutations=True
    ).specifications():
        tool = spec["function"]
        name = tool["name"]
        if name in {"write_file", "write_files", "patch_file"}:
            snapshot.loaded_tools[name] = {
                "tool_id": name,
                "effect_class": "write",
                "input_schema": tool["parameters"],
            }
    snapshot.observations.append(
        {
            "kind": "tool",
            "tool": "read_file",
            "ok": True,
            "plan_revision": snapshot.plan.revision,
            "result": {"path": "src/example.py", "sha256": "d" * 64},
        }
    )
    files = [
        {"path": "src/example.py", "content": "updated"},
        {"path": "tests/new.py", "content": "new"},
    ]
    call = {"name": "write_files", "arguments": {"files": files}}
    facade = StubFacade(None, tool_calls=(call,))
    decide = ModelWorkDeliberator(facade)
    context = harness.context_for(snapshot)
    assert decide(context).tool_arguments == call["arguments"]
    assert [tool["function"]["name"] for tool in facade.requests[0].tools] == [
        "write_files"
    ]
    assert "expected_sha256" not in json.dumps(facade.requests[0].tools)
    assert "expected_sha256" in json.dumps(snapshot.loaded_tools["write_files"])
    files[1]["expected_sha256"] = "sha256:invented"
    with pytest.raises(InvalidModelDecision):
        decide(context)
    facade.tool_calls = ({"name": "write_file", "arguments": files[0]},)
    with pytest.raises(InvalidModelDecision):
        decide(context)
    del snapshot.loaded_tools["write_files"]
    assert not decide._native_action_tools(
        harness.context_for(snapshot), {"phase": "ACT"}
    )
