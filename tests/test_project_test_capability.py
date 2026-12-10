from __future__ import annotations

import sys
from types import SimpleNamespace
from uuid import uuid4

import pytest

from nous_runtime.capability.runtime_executor import (
    execute_runtime_capability,
    RuntimeCapabilityError,
)
from nous_runtime.chat.agent_tools import WorkspaceToolRuntime
from nous_runtime.evaluation.validators.test_validator import TestValidator
from nous_runtime.events import EventStream, RunEvent, RunState


@pytest.mark.parametrize(
    "summary,code,complete,outcome",
    [
        ("Ran 1 test in 0.01s\n\nOK\n", 0, True, "PASS"),
        ("Ran 0 tests in 0.01s\n\nOK\n", 0, True, "UNKNOWN"),
        ("Ran 2 tests in 0.01s\n\nOK (skipped=2)\n", 0, True, "UNKNOWN"),
        ("Ran 2 tests in 0.01s\n\nFAILED (failures=1)\n", 1, True, "FAIL"),
        ("Ran 1 test in 0.01s\n\nOK\n", 0, False, "UNKNOWN"),
        ("", 0, True, "UNKNOWN"),
    ],
)
def test_unittest_requires_positive_complete_test_evidence(
    summary, code, complete, outcome
):
    assert (
        TestValidator.unittest_outcome(summary, code, complete=complete)["test_outcome"]
        == outcome
    )


@pytest.fixture
def command_receipt(tmp_path, monkeypatch, request):
    calls = []
    passing = getattr(request, "param", "pass") == "pass"
    output = "Ran 1 test in 0.01s\n\n" + (
        "OK\n" if passing else "FAILED (failures=1)\n"
    )
    code = 0 if passing else 1

    def run(self, profile, **kwargs):
        calls.append((profile, kwargs))
        run_id = "workbench-fixture-" + uuid4().hex
        events = EventStream(str(tmp_path))
        events.create_run(run_id)
        events.emit(
            RunEvent(
                run_id=run_id,
                event_type="command.output",
                actor="developer.workbench",
                payload={"stream": "stderr", "text": output},
            )
        )
        events.emit(
            RunEvent(
                run_id=run_id,
                event_type="test.completed",
                actor="developer.workbench",
                payload={
                    "profile": profile,
                    "exit_code": code,
                    "ok": passing,
                    "input_snapshot_sha256": "a" * 64,
                },
            )
        )
        events.emit_state_change(
            run_id, RunState.COMPLETED if passing else RunState.FAILED
        )
        return {
            "run_id": run_id,
            "ok": passing,
            "exit_code": code,
            "profile": profile,
            "target": kwargs["target"],
            "security_grade": "strong_vm",
            "stdout": "",
            "stderr": output,
            "input_snapshot_sha256": "a" * 64,
        }

    monkeypatch.setattr(
        "nous_runtime.workspace.workbench.DeveloperWorkbench.run_profile", run
    )
    return calls


def test_dispatcher_consumes_existing_profile_and_registers_actual_receipt(
    tmp_path, command_receipt
):
    result = execute_runtime_capability(
        "project.run_tests", {"target": "tests"}, workspace_root=tmp_path
    )
    assert command_receipt == [
        ("python-unittest", {"target": "tests", "timeout_seconds": 30})
    ]
    assert result["ok"] and result["test_outcome"] == "PASS"
    assert result["test_counts"] == {"run": 1, "passed": 1}
    from nous_runtime.evaluation.evaluator import EvaluationEngine

    inspected = EvaluationEngine(workspace=str(tmp_path)).evaluate(
        target_type="project",
        target_id="fixture",
        persist=False,
        context={"test_run_id": result["run_id"]},
    )
    assert inspected.status == "human_review"
    assert inspected.recommendation == "review_evidence"
    assert inspected.metadata["execution_performed"] is False
    assert any(
        item.passed and item.detail["test_outcome"] == "PASS"
        for dimension in inspected.dimensions
        for item in dimension.evidence
    )
    assert len(command_receipt) == 1
    from nous_runtime.artifact import ArtifactRegistry, ContentAddressedArtifactStore

    assert ArtifactRegistry(tmp_path / ".nous/artifacts.jsonl").get(
        result["artifact_id"]
    )
    assert (
        ContentAddressedArtifactStore(tmp_path / ".nous/artifacts")
        .resolve(result["artifact_digest"], verify=True)
        .is_file()
    )


def test_workbench_api_uses_the_same_test_receipt_consumer(
    tmp_path, monkeypatch, command_receipt
):
    from nous_runtime.api.developer_routes import (
        DEVELOPER_GOVERNANCE,
        handle_developer_workspace_run,
    )

    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    assert DEVELOPER_GOVERNANCE[("POST", "/api/v1/developer/workspace/run")][0] == (
        "project.run_tests"
    )
    response = handle_developer_workspace_run(
        {"profile": "python-unittest", "target": "tests"}
    )
    assert response["ok"]
    assert response["data"]["test_outcome"] == "PASS"
    assert response["data"]["artifact_id"]
    assert len(command_receipt) == 1


@pytest.mark.skipif(sys.platform != "linux", reason="Linux profile admission")
@pytest.mark.parametrize("profile", ["pytest", "vitest"])
def test_unprovisioned_test_profile_records_unknown(tmp_path, monkeypatch, profile):
    monkeypatch.delenv("APEIR_LINUX_VM_PROFILE", raising=False)
    (tmp_path / "tests").mkdir()

    result = execute_runtime_capability(
        "project.run_tests",
        {"profile": profile, "target": "tests"},
        workspace_root=tmp_path,
    )

    assert result["availability_state"] == "unavailable"
    assert result["execution_ok"] is False
    assert result["test_outcome"] == "UNKNOWN"
    assert result["artifact_digest"]
    assert not result.get("input_snapshot_sha256")
    assert f"{profile} requires a verified Linux VM profile" in result["stderr"]


@pytest.mark.parametrize(
    "arguments",
    [
        {"profile": "python"},
        {"argv": ["sh"]},
        {"target": "../outside"},
        {"timeout_seconds": True},
        {"timeout_seconds": 0},
        {"approved": True},
    ],
)
def test_bad_requests_never_reach_the_execution_consumer(
    tmp_path, command_receipt, arguments
):
    with pytest.raises(RuntimeCapabilityError):
        execute_runtime_capability(
            "project.run_tests", arguments, workspace_root=tmp_path
        )
    assert command_receipt == []


def test_model_tool_cannot_inherit_a_cli_owner_identity(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(
        "nous_runtime.capability.resolver.execute_capability_observation",
        lambda *a, **kw: calls.append(a),
    )
    result = WorkspaceToolRuntime(str(tmp_path), allow_mutations=True).execute(
        "run_project_tests", {"target": "tests"}
    )
    assert result["error_code"] == "NOUS_AUTHENTICATION_REQUIRED"
    assert calls == []


def test_nested_failed_execution_cannot_become_tool_success(tmp_path, monkeypatch):
    from nous_runtime.planner.observation import Observation

    monkeypatch.setattr(
        "nous_runtime.capability.resolver.execute_capability_observation",
        lambda *a, **kw: Observation.success(
            "capability.execute",
            {"result": {"ok": False, "run_id": "original-run", "test_outcome": "FAIL"}},
        ),
    )
    runtime = WorkspaceToolRuntime(
        str(tmp_path),
        allow_mutations=True,
        authorization_context={"subject_type": "service", "subject_id": "fixture"},
    )
    result = runtime.execute("run_project_tests", {"target": "tests"})
    assert result["ok"] is False and result["run_id"] == "original-run"
    assert result["kernel_traversed"] is False


@pytest.mark.parametrize("mode", ["DENY", "ASK_APPROVAL", "RECOMMEND", "UNKNOWN"])
def test_project_tests_remain_fail_closed_in_legacy_compatibility_mode(
    tmp_path, monkeypatch, mode
):
    from nous_runtime.capability.resolver import execute_capability_observation

    monkeypatch.setenv("NOUS_RUNTIME_MODE", "compatibility")
    monkeypatch.setattr(
        "nous_runtime.capability.resolver._get_capability_metadata",
        lambda _: {"executor_type": "runtime"},
    )
    decision = SimpleNamespace(
        action_mode=mode,
        reason_message="fixture decision",
        rule_class="OVERRIDABLE",
        decision_id="fixture",
        reason_code="fixture",
    )
    monkeypatch.setattr(
        "nous_runtime.governance.get_gate",
        lambda: SimpleNamespace(evaluate=lambda *a: decision),
    )
    calls = []
    monkeypatch.setattr(
        "nous_runtime.capability.runtime_executor.execute_runtime_capability",
        lambda *a, **kw: calls.append(a),
    )
    result = execute_capability_observation(
        "project.run_tests", _workspace_root=str(tmp_path), target="tests"
    )
    assert result.status == "failed"
    assert calls == []


def test_original_governance_approval_is_required_before_dispatch(
    tmp_path, monkeypatch, command_receipt
):
    from nous_runtime.governance import (
        AuthorizationContext,
        ExecutionAuthorizationGate,
        GovernanceStore,
    )
    from nous_runtime.governance.broker import ApprovalBroker
    from nous_runtime.governance.cli import _build_context
    from nous_runtime.services.lifecycle import seed_capabilities

    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    assert seed_capabilities() > 0
    gate = ExecutionAuthorizationGate(store=GovernanceStore(tmp_path / ".nous"))
    broker = ApprovalBroker(store=gate.store)
    monkeypatch.setattr("nous_runtime.governance.gate._gate_instance", gate)
    monkeypatch.setattr("nous_runtime.governance.broker._broker", broker)
    context = AuthorizationContext(
        subject_type="service",
        subject_id="project-test-fixture",
        authn_method="opaque_token",
        authn_confidence=0.9,
        session_locality="local",
    )
    runtime = WorkspaceToolRuntime(
        str(tmp_path), allow_mutations=True, authorization_context=context.to_dict()
    )
    pending = runtime.execute("run_project_tests", {"target": "tests"})
    assert not pending["ok"] and pending["approval_required"], pending
    assert command_receipt == []
    broker.respond_legacy(
        pending["approval_request_id"], "approve", _build_context(), gate=gate
    )
    result = runtime.execute("run_project_tests", {"target": "tests"})
    assert result["ok"] and len(command_receipt) == 1, result
    assert result["test_outcome"] == "PASS"
    assert (
        result["execution_scope"] == "runtime-service"
        and result["kernel_traversed"] is False
    )


@pytest.mark.parametrize("command_receipt", ["pass", "fail"], indirect=True)
def test_work_restores_the_original_test_approval_before_one_execution(
    tmp_path, monkeypatch, command_receipt
):
    from nous_runtime.governance import (
        AuthorizationContext,
        ExecutionAuthorizationGate,
        GovernanceStore,
    )
    from nous_runtime.governance.broker import ApprovalBroker
    from nous_runtime.governance.cli import _build_context
    from nous_runtime.services.lifecycle import seed_capabilities
    from nous_runtime.tools import ToolCatalog
    from nous_runtime.work import WorkHarness

    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    seed_capabilities()
    gate = ExecutionAuthorizationGate(store=GovernanceStore(tmp_path / ".nous"))
    broker = ApprovalBroker(store=gate.store)
    monkeypatch.setattr("nous_runtime.governance.gate._gate_instance", gate)
    monkeypatch.setattr("nous_runtime.governance.broker._broker", broker)
    harness = WorkHarness(tmp_path)
    created = harness.create("Run project tests using the approved test capability")
    context = AuthorizationContext(
        subject_type="service",
        subject_id="project-test-work-fixture",
        authn_method="opaque_token",
        authn_confidence=0.9,
        session_locality="local",
        request_id=created.run_id,
    )
    runtime = WorkspaceToolRuntime(
        str(tmp_path),
        allow_mutations=True,
        source_work_id=created.run_id,
        authorization_context=context.to_dict(),
    )
    tools = ToolCatalog()
    tools.register_runtime(runtime)
    steps = iter(
        [
            {
                "status": "continue",
                "summary": "Discover fixed test tools",
                "tool_name": "catalog_expand",
                "tool_arguments": {"category": "shell"},
            },
            {
                "status": "continue",
                "summary": "Request the approved project test",
                "tool_name": "run_project_tests",
                "tool_arguments": {"target": "tests"},
            },
        ]
    )
    waiting = harness.run(
        created.run_id, deliberator=lambda _: next(steps), tools=tools
    )
    assert waiting.state is RunState.WAITING_FOR_APPROVAL, waiting.error
    assert command_receipt == []
    request_id = waiting.pending_action["approval_request_id"]
    assert waiting.pending_action["recovery_policy"] == "approval_then_retry"
    from nous_runtime.work.loop import AgentLoop

    approval_result = {
        "approval_request_id": request_id,
        "proposal_hash": waiting.pending_action["proposal_hash"],
    }
    loop = AgentLoop(harness)
    assert loop._original_project_test_approval(
        waiting, tools, {"target": "tests"}, approval_result
    )
    assert not loop._original_project_test_approval(
        waiting, tools, {"target": "other-tests"}, approval_result
    )
    assert not loop._original_project_test_approval(
        waiting,
        tools,
        {"target": "tests"},
        {**approval_result, "approval_request_id": "unrelated-request"},
    )
    # Restarting before approval only queries the persisted request.
    pending = WorkHarness(tmp_path).resume(
        created.run_id,
        deliberator=lambda _: pytest.fail("approval is still pending"),
        tools=tools,
    )
    assert pending.state is RunState.WAITING_FOR_APPROVAL and command_receipt == []
    broker.respond_legacy(request_id, "approve", _build_context(), gate=gate)
    after_test = []

    def decide_after_test(context):
        result = next(
            item["result"]
            for item in reversed(context.recent_observations)
            if item.get("tool") == "run_project_tests"
        )
        after_test.append(result["test_outcome"])
        if result["test_outcome"] == "FAIL":
            from nous_runtime.work.deliberation import _execution_progress

            assert _execution_progress(context)["phase"] == "INSPECT"
            return {
                "status": "continue",
                "summary": "Incorrectly retry the same tests",
                "tool_name": "run_project_tests",
                "tool_arguments": {"target": "./tests/", "timeout_seconds": 60},
            }
        return {"status": "ask_user", "summary": "Inspect original test receipt"}

    resumed = WorkHarness(tmp_path).resume(
        created.run_id,
        deliberator=decide_after_test,
        tools=tools,
    )
    assert len(command_receipt) == 1
    assert not resumed.pending_action
    assert len(after_test) == 1
    if after_test == ["FAIL"]:
        assert resumed.state is RunState.WAITING_USER
        assert "already failed" in resumed.goal.blocker
        failed = [
            item
            for item in resumed.observations
            if item.get("result", {}).get("test_outcome") == "FAIL"
        ]
        assert len(failed) == 1 and failed[0]["ok"] is False
    else:
        assert after_test == ["PASS"]
        assert any(
            item.get("tool") == "run_project_tests" and item.get("ok")
            for item in resumed.observations
        )
    assert resumed.artifacts
    from nous_runtime.api.routes import handle_list_artifacts

    related = handle_list_artifacts(task_id=created.run_id)
    assert related["ok"] and related["data"]["count"] == 2
    assert any(
        item.get("id") in resumed.artifacts for item in related["data"]["artifacts"]
    )
    unrelated = WorkHarness(tmp_path).create("Inspect an unrelated result")
    assert handle_list_artifacts(task_id=unrelated.run_id)["data"]["artifacts"] == []


@pytest.mark.parametrize("outcome", [False, "UNKNOWN", None])
def test_runtime_failure_preserves_original_result_without_success(
    tmp_path, monkeypatch, outcome
):
    from nous_runtime.capability.resolver import (
        execute_capability_observation,
        ExecutionResult,
    )

    monkeypatch.setattr(
        "nous_runtime.capability.resolver._get_capability_metadata",
        lambda _: {"executor_type": "runtime"},
    )
    decision = SimpleNamespace(action_mode="EXECUTE")
    monkeypatch.setattr(
        "nous_runtime.governance.get_gate",
        lambda: SimpleNamespace(evaluate=lambda *a: decision),
    )
    original = {
        "ok": outcome,
        "operation_run_id": "original-run",
        "artifact_id": "original-artifact",
    }
    monkeypatch.setattr(
        "nous_runtime.capability.runtime_executor.execute_runtime_capability",
        lambda *a, **kw: dict(original),
    )
    observation = execute_capability_observation(
        "environment.run", _workspace_root=str(tmp_path), environment_id="fixture"
    )
    assert observation.status == "failed"
    assert observation.data["result"] == original
    assert ExecutionResult.from_observation(observation).ok is False
    assert ExecutionResult.from_observation(observation).result == original


def test_environment_tool_cannot_turn_a_failed_result_into_success(
    tmp_path, monkeypatch
):
    from nous_runtime.planner.observation import Observation

    failed = {
        "ok": False,
        "operation_run_id": "original-run",
        "artifact_id": "original-artifact",
    }
    monkeypatch.setattr(
        "nous_runtime.capability.resolver.execute_capability_observation",
        lambda *a, **kw: Observation(
            tool="capability.execute", status="failed", data={"result": failed}
        ),
    )
    result = WorkspaceToolRuntime(str(tmp_path), allow_mutations=True).execute(
        "run_environment", {"environment_id": "fixture"}
    )
    assert result["ok"] is False
    assert result["result"] == failed
