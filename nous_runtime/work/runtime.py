"""Workspace-scoped durable facade for long-running Work execution."""

from __future__ import annotations

import json
import hashlib
import re
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any, Callable, Mapping

from nous_runtime.agent import AgentExecutionRuntime
from nous_runtime.agent.checkpoint import AgentCheckpointManager
from nous_runtime.agent.manifest import build_agent_manifest
from nous_runtime.agent.models import (
    AgentBudget,
    AgentCapabilityBinding,
    AgentProfile,
    AgentState,
)
from nous_runtime.checkpoint import Checkpoint, CheckpointStore, SQLiteCheckpointStore
from nous_runtime.conversation import ConversationMessage, ConversationStore
from nous_runtime.core.redaction import redact_sensitive_data
from nous_runtime.events import EventStream, RunEvent, RunState
from nous_runtime.execution import ExecutionContext
from nous_runtime.intelligence.planning import TaskPlanner
from nous_runtime.intelligence.task import TaskAnalysis, TaskAnalyzer
from nous_runtime.locking import LockTimeoutError, file_lock
from nous_runtime.planner import Goal, Plan
from nous_runtime.planner.plan import PlanStatus, Task
from nous_runtime.task import Task as RuntimeTask
from nous_runtime.workspace.snapshot import snapshot_workspace
from nous_runtime.work.models import (
    PlanStepDraft,
    WorkContext,
    WorkSnapshot,
    work_timestamp,
)


Deliberator = Callable[[WorkContext], Any]
Verifier = Callable[[WorkContext], Any]

_RECOVERABLE_RUNTIME_FAILURE_MARKERS = (
    "apeir kernel is unavailable",
    "nki client is unavailable",
    "connection_failed",
    "connectionrefusederror",
    "connection refused",
    "error sending request for url",
    "invocation timed out",
    "overall request timed out",
)


class WorkAlreadyRunning(RuntimeError):
    """Another worker owns the original Run."""


class WorkChanged(RuntimeError):
    """A newer checkpoint superseded an unadmitted action."""


@contextmanager
def work_execution(root: Path, run_id: str):
    """Keep execution ownership separate from short checkpoint/control writes."""
    key = hashlib.sha256(str(run_id).encode()).hexdigest()
    lock = file_lock(root / ".nous" / f"work-execution-{key}.lock", blocking=False)
    try:
        lock.__enter__()
    except LockTimeoutError as exc:
        raise WorkAlreadyRunning(run_id) from exc
    try:
        yield
    finally:
        lock.__exit__(None, None, None)


class WorkHarness:
    """Compose existing Runtime services into one recoverable Work entry point."""

    def __init__(
        self,
        root: str | Path = ".",
        *,
        checkpoints: CheckpointStore | None = None,
        events: EventStream | None = None,
        conversations: ConversationStore | None = None,
        agent_runtime: AgentExecutionRuntime | None = None,
    ) -> None:
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.checkpoints = checkpoints or SQLiteCheckpointStore(
            self.root / ".nous" / "checkpoints.db"
        )
        self.events = events or EventStream(str(self.root))
        self.conversations = conversations or ConversationStore(self.root)
        self.analyzer = TaskAnalyzer()
        self.planner = TaskPlanner()
        self.agent_runtime = agent_runtime or AgentExecutionRuntime(
            checkpoints=AgentCheckpointManager(self.checkpoints)
        )

    def create(
        self,
        objective: str,
        *,
        constraints: Mapping[str, Any] | None = None,
        completion_criteria: tuple[str, ...] | list[str] = (),
        conversation_id: str = "",
        owner_id: str = "local",
        conversation_workspace_id: str = "",
        execution_options: Mapping[str, Any] | None = None,
        _submission_run_id: str = "",
    ) -> WorkSnapshot:
        objective = str(objective or "").strip()
        if not objective:
            raise ValueError("work objective is required")
        if _submission_run_id:
            if not re.fullmatch(r"work_[0-9a-f]{32}", _submission_run_id):
                raise ValueError("invalid original submission Run ID")
            try:
                self.require(_submission_run_id)
            except KeyError:
                pass
            else:
                raise ValueError("original submission Work already exists")

        workspace = snapshot_workspace(str(self.root), root=str(self.root))
        if conversation_id:
            conversation = self.conversations.get(
                conversation_id,
                owner_id=owner_id,
                workspace_id=conversation_workspace_id,
            )
            if conversation is None:
                raise KeyError("Conversation is unavailable")
        else:
            conversation = self.conversations.create(
                conversation_workspace_id or workspace.workspace_id or str(self.root),
                owner_id,
                title=objective[:120],
            )
        conversation_id = conversation.conversation_id

        goal = Goal(
            objective=objective,
            constraints=dict(constraints or {}),
            completion_criteria=[str(item) for item in completion_criteria],
        )
        runtime_task = RuntimeTask(
            id=goal.goal_id,
            name=objective[:160],
            description=objective,
            metadata={"workspace": str(self.root)},
        )
        analysis = self.analyzer.analyze(runtime_task)
        if constraints:
            analysis = replace(
                analysis,
                constraints={**analysis.constraints, **dict(constraints)},
            )

        plan = self._initial_plan(goal, analysis) if analysis.needs_plan else None
        snapshot = WorkSnapshot.create(
            goal=goal,
            analysis=analysis,
            workspace_root=str(self.root),
            conversation_id=conversation_id,
            plan=plan,
            execution_options={
                **dict(execution_options or {}),
                "conversation_binding": {
                    "owner_id": conversation.owner_id,
                    "workspace_id": conversation.workspace_id,
                },
            },
        )
        # Only the trusted supervisor supplies this ID, under its original
        # submission lock. It is correlation, never execution authority.
        if _submission_run_id:
            snapshot.run_id = _submission_run_id
        self.events.create_run(
            snapshot.run_id,
            task_id=goal.goal_id,
            workspace_id=workspace.workspace_id,
            metadata={"conversation_id": conversation_id},
        )
        self.conversations.append(
            ConversationMessage(
                conversation_id=conversation_id,
                role="user",
                content=objective,
                run_id=snapshot.run_id,
                task_id=goal.goal_id,
            )
        )
        self._persist(snapshot, "work.received", {"objective": objective})

        goal.start_understanding()
        snapshot.state = RunState.UNDERSTANDING
        self._persist(
            snapshot,
            "work.analysis",
            {"assessment": analysis.to_dict()},
        )

        snapshot.state = RunState.PREPARING
        self._persist(
            snapshot,
            "work.preparing",
            {"workspace": workspace.to_dict()},
        )
        if plan is not None:
            goal.start_planning()
            goal.bind_plan_revision(plan.revision)
            snapshot.state = RunState.PLANNING
            self._persist(
                snapshot,
                "work.plan.created",
                {"plan": plan.to_dict()},
            )
            snapshot.state = RunState.PREPARING
            self._persist(
                snapshot,
                "work.prepared",
                {"plan_revision": plan.revision},
            )
        return snapshot

    def run(
        self,
        run_id: str,
        *,
        deliberator: Deliberator,
        tools: Any = None,
        verifier: Verifier | None = None,
        max_iterations: int = 32,
    ) -> WorkSnapshot:
        with work_execution(self.root, run_id):
            return self._run_owned(
                run_id,
                deliberator=deliberator,
                tools=tools,
                verifier=verifier,
                max_iterations=max_iterations,
            )

    def _run_owned(
        self,
        run_id: str,
        *,
        deliberator: Deliberator,
        tools: Any = None,
        verifier: Verifier | None = None,
        max_iterations: int = 32,
    ) -> WorkSnapshot:
        from nous_runtime.work.loop import AgentLoop

        snapshot = self.require(run_id)
        if snapshot.terminal or snapshot.state is RunState.PAUSED:
            return snapshot
        try:
            return AgentLoop(self).run(
                snapshot,
                deliberator=deliberator,
                tools=tools,
                verifier=verifier,
                max_iterations=max_iterations,
            )
        except WorkChanged:
            return self.require(run_id)

    def resume(
        self,
        run_id: str,
        *,
        deliberator: Deliberator,
        tools: Any = None,
        verifier: Verifier | None = None,
        max_iterations: int = 32,
    ) -> WorkSnapshot:
        with work_execution(self.root, run_id):
            return self._resume_owned(
                run_id,
                deliberator=deliberator,
                tools=tools,
                verifier=verifier,
                max_iterations=max_iterations,
            )

    def _resume_owned(
        self,
        run_id: str,
        *,
        deliberator: Deliberator,
        tools: Any = None,
        verifier: Verifier | None = None,
        max_iterations: int = 32,
    ) -> WorkSnapshot:
        snapshot = self.require(run_id)
        if snapshot.terminal:
            if snapshot.state is not RunState.FAILED or not (
                self.is_recoverable_runtime_failure(snapshot.error)
            ):
                return snapshot
            snapshot = self.require_runtime_recovery(snapshot, reason=snapshot.error)
        if snapshot.pending_action.get("recovery_policy") == "workspace_proposal":
            return self._resume_workspace_proposal(
                snapshot,
                deliberator=deliberator,
                tools=tools,
                verifier=verifier,
                max_iterations=max_iterations,
            )
        if (
            snapshot.pending_action
            and str(snapshot.pending_action.get("recovery_policy") or "")
            == "approval_then_retry"
        ):
            from nous_runtime.governance.store import GovernanceStore

            pending_approval = dict(snapshot.pending_action)
            request_id = str(pending_approval.get("approval_request_id") or "")
            request = GovernanceStore(self.root / ".nous").get_approval_request(
                request_id
            )
            approval_status = str((request or {}).get("status") or "MISSING")
            if approval_status == "PENDING":
                snapshot.state = RunState.WAITING_FOR_APPROVAL
                return snapshot
            if approval_status != "APPROVED":
                reason = (
                    f"bound approval {request_id or '<missing>'} is "
                    f"{approval_status.casefold()}"
                )
                snapshot.goal.block(reason)
                snapshot.state = RunState.BLOCKED
                snapshot.reanalysis_reason = reason
                return self._persist(
                    snapshot,
                    "work.blocked",
                    {
                        "reason": reason,
                        "approval_request_id": request_id,
                        "approval_status": approval_status,
                    },
                )
            if snapshot.goal.status.value in {"paused", "blocked", "waiting_user"}:
                snapshot.goal.resume()
            else:
                snapshot.goal.start_understanding()
            pending_approval["recovery_policy"] = "approved_replay"
            snapshot.pending_action = pending_approval
            snapshot.state = RunState.RECOVERING
            snapshot.error = ""
            snapshot.reanalysis_reason = (
                "bound approval granted; execute the exact persisted action once"
            )
            self._persist(
                snapshot,
                "work.approval.granted",
                {
                    "approval_request_id": request_id,
                    "proposal_hash": str(pending_approval.get("proposal_hash") or ""),
                    "arguments_digest": str(
                        pending_approval.get("arguments_digest") or ""
                    ),
                    "automatic_replay": False,
                    "approved_exact_retry": True,
                },
            )
            return self._run_owned(
                run_id,
                deliberator=deliberator,
                tools=tools,
                verifier=verifier,
                max_iterations=max_iterations,
            )
        if (
            snapshot.pending_action
            and str(snapshot.pending_action.get("tool") or "") == "shell_start"
            and tools is not None
        ):
            from nous_runtime.work.loop import AgentLoop
            from nous_runtime.tools import ToolCatalog, ProcessSessionToolRuntime
            from nous_runtime.tools.process_session import ProcessSessionStore

            pending_shell = dict(snapshot.pending_action)
            owner = (
                tools.executor_owner("shell_recover")
                if type(tools) is ToolCatalog
                else tools
            )
            sequence = pending_shell.get("action_sequence")
            binding = pending_shell.get("process_binding")
            bound_owner = (
                type(owner) is ProcessSessionToolRuntime
                and type(owner.store) is ProcessSessionStore
                and owner.store.workspace == self.root
                and type(sequence) is int
                and sequence > 0
                and isinstance(binding, Mapping)
                and binding.get("schema") == "nous.work-process-binding/v1"
                and isinstance(binding.get("arguments_digest"), str)
                and binding["arguments_digest"].startswith("sha256:")
                and len(binding["arguments_digest"]) == 71
                and binding.get("arguments_digest")
                == pending_shell.get("arguments_digest")
                and binding.get("work_id") == snapshot.run_id
                and binding.get("action_sequence") == sequence
                and isinstance(binding.get("tool_call_id"), str)
                and bool(binding["tool_call_id"])
            )
            recovered = {}
            if bound_owner:
                try:
                    recovered = owner.store.recover(
                        session_id=str(pending_shell.get("process_session_id") or ""),
                        work_id=snapshot.run_id,
                        action_sequence=sequence,
                    )
                except Exception:
                    # Unavailable original evidence cannot reopen an uncertain effect.
                    recovered = {}
            latest = self.require(run_id)
            if latest.last_checkpoint_id != snapshot.last_checkpoint_id:
                return latest
            if (
                isinstance(recovered, Mapping)
                and recovered.get("found") is True
                and AgentLoop._result_ok(recovered)
                and recovered.get("work_id") == snapshot.run_id
                and recovered.get("action_sequence") == sequence
                and recovered.get("automatic_replay") is False
                and all(
                    recovered.get(key) == binding.get(key)
                    for key in (
                        "tool_call_id",
                        "command_digest",
                        "cwd",
                        "environment_ref",
                    )
                )
            ):
                snapshot.pending_action.clear()
                snapshot.action_sequence = max(
                    snapshot.action_sequence,
                    int(pending_shell.get("action_sequence") or 0),
                )
                snapshot.observations.append(
                    {
                        "kind": "tool",
                        "tool": "shell_start",
                        "step_id": str(pending_shell.get("step_id") or ""),
                        "ok": True,
                        "action_sequence": snapshot.action_sequence,
                        "plan_revision": (
                            snapshot.plan.revision if snapshot.plan else 0
                        ),
                        "result": dict(recovered),
                        "observed_at": work_timestamp(),
                        "recovered": True,
                    }
                )
                snapshot.observations[:] = snapshot.observations[-50:]
                for artifact_ref in dict(recovered.get("artifacts") or {}).values():
                    reference = str(artifact_ref or "")
                    if reference and reference not in snapshot.artifacts:
                        snapshot.artifacts.append(reference)
                if snapshot.goal.status.value in {
                    "paused",
                    "blocked",
                    "waiting_user",
                }:
                    snapshot.goal.resume()
                else:
                    snapshot.goal.start_understanding()
                snapshot.state = RunState.RECOVERING
                snapshot.reanalysis_reason = (
                    "persistent process session recovered without replay; "
                    "inspect its current state and output before continuing"
                )
                self._persist(
                    snapshot,
                    "run.recovering",
                    {
                        "resume_policy": "reattach_without_replay",
                        "interrupted_action": pending_shell,
                        "process_session": dict(recovered),
                    },
                )
                return self._run_owned(
                    run_id,
                    deliberator=deliberator,
                    tools=tools,
                    verifier=verifier,
                    max_iterations=max_iterations,
                )
        if (
            snapshot.pending_action
            and str(snapshot.pending_action.get("recovery_policy") or "")
            == "kernel_or_manual"
        ):
            recovered_test = self._completed_readonly_test_failure(snapshot, tools)
            if recovered_test is not None:
                latest = self.require(run_id)
                if latest.last_checkpoint_id != snapshot.last_checkpoint_id:
                    return latest
                original_action = dict(snapshot.pending_action)
                snapshot.pending_action.clear()
                if snapshot.goal.status.value in {"paused", "blocked", "waiting_user"}:
                    snapshot.goal.resume()
                else:
                    snapshot.goal.start_understanding()
                snapshot.state = RunState.RECOVERING
                snapshot.error = ""
                snapshot.reanalysis_reason = (
                    "Original read-only test completed with FAIL; inspect its evidence "
                    "before proposing another operation. No test was replayed."
                )
                self._persist(
                    snapshot,
                    "work.test.reconciled",
                    {
                        "test_run_id": recovered_test["run_id"],
                        "test_outcome": "FAIL",
                        "original_action": original_action,
                        "automatic_replay": False,
                    },
                )
                return self._run_owned(
                    run_id,
                    deliberator=deliberator,
                    tools=tools,
                    verifier=verifier,
                    max_iterations=max_iterations,
                )
            reason = (
                "an effectful tool call has an uncertain outcome; "
                "Kernel or manual recovery evidence is required"
            )
            if snapshot.goal.status.value != "blocked":
                snapshot.goal.block(reason)
            snapshot.state = RunState.RECOVERY_REQUIRED
            snapshot.reanalysis_reason = reason
            return self._persist(
                snapshot,
                "work.recovery.required",
                {
                    "reason": reason,
                    "pending_action": dict(snapshot.pending_action),
                    "automatic_replay": False,
                },
            )
        if snapshot.goal.status.value in {"paused", "blocked", "waiting_user"}:
            snapshot.goal.resume()
        else:
            snapshot.goal.start_understanding()
        snapshot.goal.metadata.pop("failure_reason", None)
        snapshot.state = RunState.RECOVERING
        snapshot.error = ""
        pending = dict(snapshot.pending_action)
        snapshot.pending_action.clear()
        snapshot.reanalysis_reason = (
            "runtime resumed; re-evaluate workspace and external state before acting"
            + (
                "; the interrupted read-only action may be issued again only after "
                "this reassessment"
                if pending
                else ""
            )
        )
        self._persist(
            snapshot,
            "run.recovering",
            {
                "resume_policy": "reassess_before_action",
                "interrupted_action": pending,
            },
        )
        return self._run_owned(
            run_id,
            deliberator=deliberator,
            tools=tools,
            verifier=verifier,
            max_iterations=max_iterations,
        )

    def _completed_readonly_test_failure(self, snapshot, tools):
        """Observe only a canonical, completed test failure during explicit resume."""
        from nous_runtime.chat.agent_tools import WorkspaceToolRuntime
        from nous_runtime.tools import ToolCatalog
        from nous_runtime.work.deliberation import _recorded_project_test

        pending = snapshot.pending_action
        if (
            pending.get("tool") != "run_project_tests"
            or pending.get("capability_id") != "project.run_tests"
            or type(pending.get("action_sequence")) is not int
            or pending["action_sequence"] < 1
            or type(tools) is not ToolCatalog
        ):
            return None
        try:
            owner = tools.executor_owner("run_project_tests")
        except KeyError:
            return None
        if (
            type(owner) is not WorkspaceToolRuntime
            or owner.root != self.root
            or owner.source_work_id != snapshot.run_id
            or not owner.authorization_context
        ):
            return None
        candidates = [
            item
            for item in snapshot.observations
            if item.get("kind") == "tool"
            and item.get("tool") == "run_project_tests"
            and item.get("ok") is False
            and item.get("action_sequence") == pending["action_sequence"]
            and item.get("arguments_digest") == pending.get("arguments_digest")
            and isinstance(item.get("result"), Mapping)
        ]
        if len(candidates) != 1:
            return None
        item = candidates[0]
        if _recorded_project_test(
            self.context_for(snapshot), item, (), expected_outcome="FAIL"
        ):
            return item["result"]
        return None

    @staticmethod
    def is_recoverable_runtime_failure(reason: str) -> bool:
        normalized = str(reason or "").casefold()
        return any(
            marker in normalized for marker in _RECOVERABLE_RUNTIME_FAILURE_MARKERS
        )

    def require_runtime_recovery(
        self,
        snapshot: WorkSnapshot,
        *,
        reason: str,
    ) -> WorkSnapshot:
        previous_agent_run_id = snapshot.agent_run_id
        snapshot.goal.block(reason)
        snapshot.state = RunState.RECOVERY_REQUIRED
        snapshot.error = str(reason or "runtime recovery required")
        snapshot.reanalysis_reason = (
            "runtime dependency unavailable; restart it and reassess before issuing "
            "a new model request"
        )
        snapshot.agent_run_id = ""
        snapshot.agent_checkpoint_id = ""
        return self._persist(
            snapshot,
            "work.recovery.required",
            {
                "reason": snapshot.error,
                "previous_agent_run_id": previous_agent_run_id,
                "resume_policy": "reassess_with_new_agent_execution",
                "automatic_replay": False,
            },
        )

    def steer(
        self,
        run_id: str,
        instruction: str,
        *,
        constraints: Mapping[str, Any] | None = None,
    ) -> WorkSnapshot:
        instruction = str(instruction or "").strip()
        if not instruction and not constraints:
            raise ValueError("steering instruction or constraints are required")
        with self._checkpoint_lock(run_id):
            snapshot = self.require(run_id)
            if snapshot.terminal:
                raise ValueError("terminal work cannot be steered")
            snapshot.goal.steer(instruction, constraints=dict(constraints or {}))
            if snapshot.plan is not None:
                snapshot.plan.note_revision(reason=instruction or "constraints updated")
                snapshot.plan.metadata.setdefault("steering", []).append(
                    {
                        "revision": snapshot.plan.revision,
                        "instruction": instruction,
                        "constraints": dict(constraints or {}),
                        "at": work_timestamp(),
                    }
                )
                snapshot.goal.bind_plan_revision(snapshot.plan.revision)
            if snapshot.state not in {
                RunState.PAUSED,
                RunState.RECOVERY_REQUIRED,
                RunState.WAITING_FOR_APPROVAL,
            }:
                snapshot.state = RunState.REPLANNING
            snapshot.reanalysis_reason = instruction or "work constraints changed"
            self._save_snapshot_locked(snapshot)
        return self._emit_progress(
            snapshot,
            "work.plan.updated",
            {
                "summary": snapshot.reanalysis_reason,
                "plan_revision": snapshot.plan.revision if snapshot.plan else 0,
            },
        )

    def _resume_workspace_proposal(
        self, snapshot, *, deliberator, tools, verifier, max_iterations
    ):
        from nous_runtime.workspace.proposals import WorkspaceProposalService
        from nous_runtime.work.loop import AgentLoop

        pending = dict(snapshot.pending_action)
        try:
            service = WorkspaceProposalService(self.root)
            original = service.read(str(pending.get("proposal_id") or ""))
            if original["cancellation_requested"]:
                snapshot.state = RunState.BLOCKED
                snapshot.error = "Original workspace proposal was cancelled; further admission is blocked"
                return self._persist(
                    snapshot,
                    "work.blocked",
                    {"proposal_id": original["proposal_id"], "automatic_replay": False},
                )
            if (
                original["source_work_id"] != snapshot.run_id
                or original["subject_id"] != "agent.apeir.work"
                or original["manifest_ref"] != pending.get("manifest_ref")
                or original["authorization_id"] != pending.get("authorization_id")
                or original["approval_request_id"] != pending.get("approval_request_id")
                or original["plan_id"]
                != (snapshot.plan.plan_id if snapshot.plan else "")
            ):
                raise ValueError("Original workspace proposal provenance differs")
            if original["approval_status"] == "PENDING":
                snapshot.state = RunState.WAITING_FOR_APPROVAL
                return self._persist(
                    snapshot,
                    "work.waiting_approval",
                    {"proposal_id": original["proposal_id"]},
                )
            # This consults the original Workflow, approval and effect journal.
            # It never calls the model tool again to prepare a replacement.
            snapshot.state = RunState.WAITING_FOR_APPROVAL
            self._persist(
                snapshot,
                "work.resumed",
                {"proposal_id": original["proposal_id"]},
                require_current=True,
            )
            result = service.apply(original["proposal_id"])
        except WorkChanged:
            return self.require(snapshot.run_id)
        except Exception:
            snapshot.state = RunState.RECOVERY_REQUIRED
            snapshot.error = (
                "Original workspace proposal cannot be reconciled; replay blocked"
            )
            return self._persist(
                snapshot,
                "work.recovery.required",
                {
                    "proposal_id": pending.get("proposal_id", ""),
                    "automatic_replay": False,
                },
            )
        verification = result.get("verification") or {}
        if not result.get("applied") or verification.get("verdict") != "MATCH":
            snapshot.state = (
                RunState.RECOVERY_REQUIRED
                if result.get("recovery_required")
                else RunState.BLOCKED
            )
            snapshot.error = str(
                result.get("error")
                or "Original workspace proposal was not admitted or verified"
            )
            snapshot.reanalysis_reason = snapshot.error
            return self._persist(
                snapshot,
                "work.recovery.required"
                if snapshot.state is RunState.RECOVERY_REQUIRED
                else "work.blocked",
                {
                    "proposal_id": result["proposal_id"],
                    "authorization_id": result["authorization_id"],
                    "verification": verification,
                    "automatic_replay": False,
                },
            )
        result["changes"] = [
            {
                "path": item["path"],
                "operation": "proposal.reconciled",
                "before_digest": "sha256:" + item["before_sha256"]
                if item["expected_exists"]
                else "",
                "after_digest": "sha256:" + item["after_sha256"],
                "changed": item["changed"],
                "work_id": snapshot.run_id,
                "authorization_id": result["authorization_id"],
            }
            for item in result["files"]
        ]
        snapshot.observations.append(
            {
                "kind": "tool",
                "tool": pending["tool"],
                "step_id": pending.get("step_id", ""),
                "ok": True,
                "action_sequence": snapshot.action_sequence,
                "plan_revision": snapshot.plan.revision if snapshot.plan else 0,
                "result": result,
                "observed_at": work_timestamp(),
                "recovered": True,
            }
        )
        snapshot.observations[:] = snapshot.observations[-50:]
        for reference in (
            result["manifest_ref"],
            verification.get("observation_ref"),
            verification.get("verification_ref"),
        ):
            if reference and reference not in snapshot.artifacts:
                snapshot.artifacts.append(reference)
        AgentLoop(self)._record_task_result(
            snapshot,
            str(pending.get("step_id") or ""),
            True,
            result,
            effect_class=str(pending.get("effect_class") or "unknown"),
        )
        snapshot.pending_action.clear()
        if snapshot.goal.status.value in {"paused", "blocked", "waiting_user"}:
            snapshot.goal.resume()
        else:
            snapshot.goal.start_understanding()
        snapshot.state = RunState.RECOVERING
        snapshot.error = ""
        snapshot.reanalysis_reason = (
            "Original workspace effect independently matched; continue remaining tasks"
        )
        self._persist(
            snapshot,
            "work.proposal.reconciled",
            {
                "proposal_id": result["proposal_id"],
                "authorization_id": result["authorization_id"],
                "verification": verification,
                "automatic_replay": False,
            },
        )
        return self._run_owned(
            snapshot.run_id,
            deliberator=deliberator,
            tools=tools,
            verifier=verifier,
            max_iterations=max_iterations,
        )

    def pause(self, run_id: str, *, reason: str = "") -> WorkSnapshot:
        with self._checkpoint_lock(run_id):
            snapshot = self.require(run_id)
            if snapshot.terminal:
                return snapshot
            snapshot.goal.pause(reason)
            snapshot.state = RunState.PAUSED
            snapshot.reanalysis_reason = str(reason or "paused by user")
            self._save_snapshot_locked(snapshot)
        return self._emit_progress(
            snapshot,
            "run.paused",
            {"reason": snapshot.reanalysis_reason},
        )

    def cancel(self, run_id: str, *, reason: str = "") -> WorkSnapshot:
        with self._checkpoint_lock(run_id):
            snapshot = self.require(run_id)
            if snapshot.terminal:
                return snapshot
            snapshot.goal.cancel()
            snapshot.state = RunState.CANCELLED
            snapshot.error = str(reason or "cancelled by user")
            self._save_snapshot_locked(snapshot)
        cancelled = self._emit_progress(
            snapshot,
            "run.cancelled",
            {"reason": snapshot.error},
        )
        if snapshot.pending_action.get("recovery_policy") == "workspace_proposal":
            from nous_runtime.workflow import WorkflowRuntime

            proposal_id = str(snapshot.pending_action.get("proposal_id") or "")
            if proposal_id:
                # Existing Workflow cancellation remains independently writable
                # while an apply handler holds its execution lock. Effects that
                # already happened remain evidence, not an automatic rollback.
                WorkflowRuntime(str(self.root)).cancel(proposal_id)
        return cancelled

    def fail(self, run_id: str, *, reason: str) -> WorkSnapshot:
        snapshot = self.require(run_id)
        if snapshot.terminal or snapshot.state is RunState.PAUSED:
            return snapshot
        snapshot.goal.fail(reason)
        snapshot.state = RunState.FAILED
        snapshot.error = str(reason or "work failed")
        return self._persist(
            snapshot,
            "run.failed",
            {"reason": snapshot.error},
        )

    def require(self, run_id: str) -> WorkSnapshot:
        candidates = [
            checkpoint
            for checkpoint in self.checkpoints.list()
            if checkpoint.metadata.get("kind") == "work_harness"
            and checkpoint.metadata.get("run_id") == str(run_id)
        ]
        if not candidates:
            raise KeyError(run_id)
        checkpoint = max(
            candidates,
            key=self._checkpoint_order,
        )
        snapshot = WorkSnapshot.from_dict(checkpoint.state)
        snapshot.last_checkpoint_id = checkpoint.checkpoint_id
        return snapshot

    def list(self) -> list[WorkSnapshot]:
        latest: dict[str, Checkpoint] = {}
        for checkpoint in self.checkpoints.list():
            if checkpoint.metadata.get("kind") != "work_harness":
                continue
            run_id = str(checkpoint.metadata.get("run_id") or "")
            current = latest.get(run_id)
            if current is None or self._checkpoint_order(
                checkpoint
            ) > self._checkpoint_order(current):
                latest[run_id] = checkpoint
        snapshots = [WorkSnapshot.from_dict(item.state) for item in latest.values()]
        return sorted(
            snapshots,
            key=lambda item: (item.updated_at, item.run_id),
            reverse=True,
        )

    def inspect(self, run_id: str) -> dict[str, Any]:
        snapshot = self.require(run_id)
        return {
            "work": snapshot.to_dict(),
            "events": [event.to_dict() for event in self.events.load_events(run_id)],
        }

    def context_for(
        self, snapshot: WorkSnapshot, *, recovering: bool = False
    ) -> WorkContext:
        workspace_snapshot = snapshot_workspace(
            snapshot.workspace_root, root=snapshot.workspace_root
        )
        workspace = workspace_snapshot.to_dict()
        workspace["path"] = snapshot.workspace_root
        workspace["execution_root"] = snapshot.workspace_root
        workspace["source"] = "work.execution_root"
        conversation: dict[str, Any] = {}
        if snapshot.conversation_id:
            binding = snapshot.execution_options.get("conversation_binding") or {}
            conversation = self.conversations.context_window(
                snapshot.conversation_id,
                workspace_id=str(binding.get("workspace_id") or ""),
                owner_id=str(binding.get("owner_id") or ""),
            )
        events = self.events.load_events(snapshot.run_id)[-20:]
        budget: dict[str, Any] = {}
        if snapshot.agent_run_id:
            try:
                budget = self.agent_runtime.budget_for(
                    snapshot.agent_run_id
                ).usage.to_dict()
            except Exception:
                budget = {}
        return WorkContext(
            run_id=snapshot.run_id,
            goal=snapshot.goal.to_dict(),
            assessment=snapshot.analysis.to_dict(),
            plan=snapshot.plan.to_dict() if snapshot.plan else None,
            workspace=workspace,
            conversation=conversation,
            recent_observations=tuple(snapshot.observations[-50:]),
            recent_events=tuple(event.to_dict() for event in events),
            loaded_tools=tuple(snapshot.loaded_tools.values()),
            loaded_skills=tuple(snapshot.loaded_skills.values()),
            reanalysis_reason=snapshot.reanalysis_reason,
            recovering=recovering or snapshot.state is RunState.RECOVERING,
            budget=budget,
        )

    def refresh(self, snapshot: WorkSnapshot) -> WorkSnapshot:
        current = self.require(snapshot.run_id)
        return (
            current
            if current.last_checkpoint_id != snapshot.last_checkpoint_id
            else snapshot
        )

    def agent_profile(self, tools: Any, *, max_iterations: int) -> AgentProfile:
        names = self._tool_names(tools)
        bindings = [
            AgentCapabilityBinding(
                capability_id="model.work.deliberate",
                model_id="model-router",
            )
        ]
        bindings.extend(
            AgentCapabilityBinding(capability_id=name) for name in sorted(names)
        )
        manifest = build_agent_manifest(
            "APEIR Work Agent",
            agent_id="agent.apeir.work",
            description="Durable goal-directed Work Harness execution",
            permissions=("runtime.execute", "workspace.read", "workspace.effect"),
        )
        manifest = replace(
            manifest,
            capabilities=tuple(bindings),
            budget=AgentBudget(
                max_tokens=2_000_000,
                max_runtime_ms=24 * 60 * 60 * 1000,
                max_invocations=max_iterations * 3 + 8,
                max_tool_invocations=max_iterations + 8,
                max_model_invocations=max_iterations * 2,
                max_checkpoints=max_iterations * 2 + 8,
                max_steps=max_iterations * 3 + 8,
            ),
        )
        return AgentProfile(manifest=manifest, state=AgentState.READY)

    def ensure_agent(
        self,
        snapshot: WorkSnapshot,
        *,
        tools: Any,
        max_iterations: int,
    ) -> str:
        profile = self.agent_profile(tools, max_iterations=max_iterations)
        context = ExecutionContext(
            task_id=snapshot.goal.goal_id,
            agent_id=profile.agent_id,
            metadata={
                "source": "work.harness",
                "work_run_id": snapshot.run_id,
                "workspace_root": snapshot.workspace_root,
            },
        )
        if snapshot.agent_run_id:
            try:
                execution = self.agent_runtime.require(snapshot.agent_run_id)
            except Exception:
                if not snapshot.agent_checkpoint_id:
                    snapshot.agent_run_id = ""
                else:
                    execution = self.agent_runtime.restore(
                        snapshot.agent_checkpoint_id,
                        profile=profile,
                        context=context,
                    )
            if snapshot.agent_run_id:
                if execution.state.value == "CHECKPOINTED":
                    self.agent_runtime.resume(execution.run_id)
                return execution.run_id
        execution = self.agent_runtime.create(
            task_id=snapshot.goal.goal_id,
            profile=profile,
            context=context,
            metadata={"source": "work.harness", "work_run_id": snapshot.run_id},
        )
        self.agent_runtime.start(execution.run_id)
        snapshot.agent_run_id = execution.run_id
        self._persist(
            snapshot,
            "work.agent.started",
            {"agent_run_id": execution.run_id},
        )
        return execution.run_id

    def checkpoint_agent(self, snapshot: WorkSnapshot, *, resume: bool) -> None:
        if not snapshot.agent_run_id:
            return
        execution = self.agent_runtime.require(snapshot.agent_run_id)
        if execution.state.value not in {"RUNNING", "WAITING"}:
            return
        checkpoint = self.agent_runtime.checkpoint(snapshot.agent_run_id)
        snapshot.agent_checkpoint_id = checkpoint.checkpoint_id
        self._save_snapshot(snapshot)
        if resume and not snapshot.terminal and snapshot.state is not RunState.PAUSED:
            self.agent_runtime.resume(snapshot.agent_run_id)

    def replace_plan(
        self,
        snapshot: WorkSnapshot,
        steps: tuple[PlanStepDraft, ...],
        *,
        reason: str,
    ) -> None:
        if snapshot.plan is None:
            snapshot.plan = Plan(goal_id=snapshot.goal.goal_id)
        tasks = [
            Task(
                task_id=step.step_id,
                description=step.description,
                capability_id=step.capability_id,
                depends_on=list(step.depends_on),
                params=dict(step.params),
            )
            for step in steps
        ]
        ids = [task.task_id for task in tasks]
        if len(ids) != len(set(ids)):
            raise ValueError("replacement plan step ids must be unique")
        known = set(ids)
        if any(set(task.depends_on) - known for task in tasks):
            raise ValueError("replacement plan dependencies must reference known steps")
        snapshot.plan.replace_tasks(tasks, reason=reason)
        snapshot.plan.status = PlanStatus.READY
        snapshot.goal.bind_plan_revision(snapshot.plan.revision)
        snapshot.state = RunState.REPLANNING
        self._persist(
            snapshot,
            "work.plan.updated",
            {"plan": snapshot.plan.to_dict(), "summary": reason},
        )

    def persist_progress(
        self,
        snapshot: WorkSnapshot,
        event_type: str,
        payload: Mapping[str, Any],
        *,
        require_current: bool = False,
    ) -> WorkSnapshot:
        return self._persist(
            snapshot, event_type, payload, require_current=require_current
        )

    def append_result(self, snapshot: WorkSnapshot, content: str) -> None:
        if not snapshot.conversation_id or not str(content or "").strip():
            return
        self.conversations.append(
            ConversationMessage(
                conversation_id=snapshot.conversation_id,
                role="assistant",
                content=str(content),
                run_id=snapshot.run_id,
                task_id=snapshot.goal.goal_id,
            )
        )

    def _initial_plan(self, goal: Goal, analysis: TaskAnalysis) -> Plan:
        task_plan = self.planner.generate(analysis)
        plan = Plan(goal_id=goal.goal_id)
        for step in task_plan.steps:
            plan.tasks.append(
                Task(
                    task_id=step.step_id,
                    description=step.name,
                    capability_id=step.capability,
                    depends_on=list(task_plan.dependencies.get(step.step_id, ())),
                    params=dict(step.metadata),
                )
            )
        plan.status = PlanStatus.READY
        plan.metadata.update(task_plan.metadata)
        plan.metadata["source_plan_id"] = task_plan.plan_id
        return plan

    @staticmethod
    def _tool_names(tools: Any) -> set[str]:
        if tools is None:
            return set()
        specifications = getattr(tools, "specifications", None)
        if not callable(specifications):
            return set()
        names: set[str] = set()
        for item in specifications() or ():
            if not isinstance(item, Mapping):
                continue
            function = item.get("function")
            name = (
                str(function.get("name") or "")
                if isinstance(function, Mapping)
                else str(item.get("name") or "")
            )
            if name:
                names.add(name)
        return names

    def _persist(
        self,
        snapshot: WorkSnapshot,
        event_type: str,
        payload: Mapping[str, Any],
        *,
        require_current: bool = False,
    ) -> WorkSnapshot:
        transition = snapshot.state
        self._save_snapshot(snapshot, require_current=require_current)
        if snapshot.state is not transition and event_type in {
            "work.completed",
            "run.failed",
            "work.plan.updated",
        }:
            payload = {"discarded_event_type": event_type}
            event_type = "work.progress.discarded"
        return self._emit_progress(snapshot, event_type, payload)

    def _emit_progress(
        self,
        snapshot: WorkSnapshot,
        event_type: str,
        payload: Mapping[str, Any],
    ) -> WorkSnapshot:
        self.events.emit(
            RunEvent(
                run_id=snapshot.run_id,
                task_id=snapshot.goal.goal_id,
                event_type=event_type,
                actor="work.harness",
                payload=self._json_safe(
                    {"state": snapshot.state.value, **dict(payload)}
                ),
            )
        )
        return snapshot

    def _checkpoint_lock(self, run_id: str):
        key = hashlib.sha256(run_id.encode("utf-8")).hexdigest()
        return file_lock(self.root / ".nous" / f"work-checkpoint-{key}.lock")

    def _save_snapshot(
        self, snapshot: WorkSnapshot, *, require_current: bool = False
    ) -> WorkSnapshot:
        with self._checkpoint_lock(snapshot.run_id):
            try:
                latest = self.require(snapshot.run_id)
            except KeyError:
                latest = None
            if latest is not None:
                stale = latest.last_checkpoint_id != snapshot.last_checkpoint_id
                if stale and require_current:
                    raise WorkChanged(snapshot.run_id)
                snapshot.checkpoint_sequence = max(
                    snapshot.checkpoint_sequence, latest.checkpoint_sequence
                )
                if latest.state is RunState.CANCELLED or (
                    stale
                    and (
                        latest.terminal
                        or latest.state in {RunState.PAUSED, RunState.REPLANNING}
                    )
                ):
                    # Preserve a concurrent control alongside the original tool's
                    # late observations, artifacts and pending recovery binding.
                    snapshot.state = latest.state
                    if (
                        snapshot.goal.current_plan_revision
                        != latest.goal.current_plan_revision
                    ):
                        snapshot.plan = latest.plan
                    snapshot.goal = latest.goal
                    snapshot.result = latest.result
                    snapshot.error = latest.error
                    snapshot.reanalysis_reason = latest.reanalysis_reason
            return self._save_snapshot_locked(snapshot)

    def _save_snapshot_locked(self, snapshot: WorkSnapshot) -> WorkSnapshot:
        snapshot.updated_at = work_timestamp()
        snapshot.checkpoint_sequence += 1
        provisional = Checkpoint(
            task_id=snapshot.goal.goal_id,
            state={},
            metadata={"kind": "work_harness", "run_id": snapshot.run_id},
        )
        snapshot.last_checkpoint_id = provisional.checkpoint_id
        safe_state = self._json_safe(redact_sensitive_data(snapshot.to_dict()))
        checkpoint = Checkpoint(
            checkpoint_id=provisional.checkpoint_id,
            task_id=provisional.task_id,
            timestamp=provisional.timestamp,
            state=safe_state,
            metadata=provisional.metadata,
        )
        self.checkpoints.save(checkpoint)
        return snapshot

    @staticmethod
    def _json_safe(value: Any) -> Any:
        return json.loads(json.dumps(value, ensure_ascii=False, default=str))

    @staticmethod
    def _checkpoint_order(checkpoint: Checkpoint) -> tuple[int, str, str]:
        return (
            int(checkpoint.state.get("checkpoint_sequence") or 0),
            checkpoint.timestamp,
            checkpoint.checkpoint_id,
        )


__all__ = ["Deliberator", "Verifier", "WorkHarness"]
