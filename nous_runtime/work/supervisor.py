"""Process-level host for durable Work execution.

The supervisor owns only ephemeral worker handles. WorkHarness checkpoints and the
canonical EventStream remain the sole source of lifecycle truth.
"""

from __future__ import annotations

import threading
import hashlib
import json
import re
import uuid
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Callable, Mapping

from nous_runtime.events import RunState
from nous_runtime.checkpoint import Checkpoint
from nous_runtime.locking import file_lock
from nous_runtime.work.components import (
    WorkExecutionComponents,
    build_work_components,
)
from nous_runtime.work.models import WorkSnapshot
from nous_runtime.work.runtime import WorkAlreadyRunning, WorkHarness, work_execution


ComponentFactory = Callable[[Path, WorkSnapshot], WorkExecutionComponents]


class WorkSupervisor:
    """Keep Work running independently of any individual UI request."""

    def __init__(
        self,
        root: str | Path = ".",
        *,
        component_factory: ComponentFactory = build_work_components,
        max_workers: int = 4,
    ) -> None:
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self._component_factory = component_factory
        self._executor = ThreadPoolExecutor(
            max_workers=max(1, min(int(max_workers), 32)),
            thread_name_prefix="apeir-work",
        )
        self._futures: dict[str, Future[WorkSnapshot]] = {}
        self._lock = threading.RLock()
        self._closed = False

    def start(
        self,
        objective: str,
        *,
        constraints: Mapping[str, object] | None = None,
        completion_criteria: tuple[str, ...] | list[str] = (),
        conversation_id: str = "",
        owner_id: str = "local",
        conversation_workspace_id: str = "",
        preferred_model: str = "",
        read_only: bool = False,
        max_iterations: int = 32,
        submission_key: str = "",
        submission_actor: str = "",
        authorization_context=None,
        _lookup_only: bool = False,
    ) -> WorkSnapshot | None:
        harness = WorkHarness(self.root)
        arguments = dict(
            objective=str(objective or "").strip(),
            constraints=dict(constraints or {}),
            completion_criteria=tuple(str(item) for item in completion_criteria),
            conversation_id=conversation_id,
            owner_id=owner_id,
            execution_options={
                "preferred_model": str(preferred_model or ""),
                "read_only": bool(read_only),
                "max_iterations": self._bounded_iterations(max_iterations),
            },
        )
        if conversation_workspace_id:
            arguments["conversation_workspace_id"] = conversation_workspace_id
        if submission_key != "" or submission_actor != "":
            return self._start_submission(
                harness,
                arguments,
                submission_key,
                submission_actor,
                lookup_only=_lookup_only,
                authorization_context=authorization_context,
            )
        if _lookup_only:
            raise ValueError("Original submission identity is required")
        snapshot = harness.create(**arguments)
        self._submit(
            snapshot.run_id,
            recovering=False,
            authorization_context=authorization_context,
        )
        return harness.require(snapshot.run_id)

    def find_submission(self, objective: str, **options) -> WorkSnapshot | None:
        """Read an authenticated original request without creating or resuming Work."""
        return self.start(objective, **options, _lookup_only=True)

    def _start_submission(
        self,
        harness,
        arguments,
        key,
        actor,
        *,
        lookup_only=False,
        authorization_context=None,
    ):
        """Fence one admitted request in the existing checkpoint store.

        A repeated key reads the original Work only. Even an incomplete first
        initialization cannot cause automatic creation, resume or execution.
        The caller must supply its authenticated actor; this is not a grant.
        """
        if (
            not isinstance(key, str)
            or re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", key) is None
            or not isinstance(actor, str)
            or not actor.strip()
            or len(actor) > 512
        ):
            raise ValueError("bounded submission key and authenticated actor required")
        if not arguments["objective"]:
            raise ValueError("work objective is required")

        def canonical(value):
            return json.dumps(
                value, sort_keys=True, separators=(",", ":"), allow_nan=False
            ).encode()

        namespace = hashlib.sha256(
            canonical({"workspace": str(self.root), "actor": actor, "key": key})
        ).hexdigest()
        request_bytes = canonical(arguments)
        arguments = json.loads(request_bytes)
        binding = hashlib.sha256(request_bytes).hexdigest()
        checkpoint_id = "work_submission_" + namespace
        metadata = {"kind": "work_submission", "schema": "apeir.work-submission/v1"}
        with file_lock(self.root / ".nous" / (checkpoint_id + ".lock")):
            previous = harness.checkpoints.load(checkpoint_id)
            if previous is not None:
                run_id = previous.state.get("run_id")
                original_binding = previous.state.get("input_sha256")
                bindings = [binding]
                if "conversation_workspace_id" in arguments:
                    # Existing authenticated API submissions used the local
                    # owner by default. Retain lookup of that original only.
                    legacy = {**arguments, "owner_id": "local"}
                    del legacy["conversation_workspace_id"]
                    bindings.append(hashlib.sha256(canonical(legacy)).hexdigest())
                expected = {"run_id": run_id, "input_sha256": original_binding}
                if (
                    not isinstance(run_id, str)
                    or re.fullmatch(r"work_[0-9a-f]{32}", run_id) is None
                    or original_binding not in bindings
                    or previous.task_id != run_id
                    or previous.state != expected
                    or previous.metadata != metadata
                ):
                    raise ValueError("original submission binding differs")
                try:
                    original = harness.require(run_id)
                except KeyError as exc:
                    raise RuntimeError(
                        "original submission initialization is UNKNOWN; inspect evidence"
                    ) from exc
                if original.workspace_root != str(
                    self.root
                ) or original.execution_options.get("original_submission") != {
                    "namespace_sha256": namespace,
                    "input_sha256": original_binding,
                }:
                    raise ValueError("original submission binding differs")
                return original
            if lookup_only:
                return None
            with self._lock:
                if self._closed:
                    raise RuntimeError("work supervisor is closed")
            # Keep globally random existing Work identities. The scoped marker
            # selects the original UUID instead of deriving Work identity from a
            # local path shared by potentially different Controllers.
            run_id = "work_" + uuid.uuid4().hex
            expected = {"run_id": run_id, "input_sha256": binding}
            # This original request fence precedes creation or dispatch. A
            # separate task identity preserves it under normal checkpoint
            # retention; no second submission database or result cache exists.
            harness.checkpoints.save(
                Checkpoint(
                    checkpoint_id=checkpoint_id,
                    task_id=run_id,
                    state=expected,
                    metadata=metadata,
                )
            )
            admitted = {
                **arguments,
                "execution_options": {
                    **arguments["execution_options"],
                    "original_submission": {
                        "namespace_sha256": namespace,
                        "input_sha256": binding,
                    },
                },
            }
            snapshot = harness.create(**admitted, _submission_run_id=run_id)
            self._submit(
                snapshot.run_id,
                recovering=False,
                authorization_context=authorization_context,
            )
            return harness.require(snapshot.run_id)

    def resume(self, run_id: str, *, authorization_context=None) -> WorkSnapshot:
        snapshot = WorkHarness(self.root).require(run_id)
        if snapshot.terminal:
            return snapshot
        self._submit(
            run_id, recovering=True, authorization_context=authorization_context
        )
        return WorkHarness(self.root).require(run_id)

    def recover(self, run_id: str, *, authorization_context=None) -> WorkSnapshot:
        """Resume through WorkHarness re-evaluation, never by replaying a call."""
        return self.resume(run_id, authorization_context=authorization_context)

    def pause(self, run_id: str, *, reason: str = "") -> WorkSnapshot:
        return WorkHarness(self.root).pause(run_id, reason=reason)

    def steer(
        self,
        run_id: str,
        instruction: str,
        *,
        constraints: Mapping[str, object] | None = None,
    ) -> WorkSnapshot:
        return WorkHarness(self.root).steer(
            run_id,
            instruction,
            constraints=constraints,
        )

    def cancel(self, run_id: str, *, reason: str = "") -> WorkSnapshot:
        snapshot = WorkHarness(self.root).cancel(run_id, reason=reason)
        with self._lock:
            future = self._futures.get(run_id)
            if future is not None:
                future.cancel()
        return snapshot

    def attach(self, run_id: str) -> dict[str, object]:
        """Return durable facts and whether a worker owns the original Run."""
        report = WorkHarness(self.root).inspect(run_id)
        report["supervisor"] = {
            **self._worker_projection(run_id),
            "active": self.is_active(run_id),
        }
        return report

    def detach(self, run_id: str) -> dict[str, object]:
        """Detach a client without changing or stopping the Work lifecycle."""
        WorkHarness(self.root).require(run_id)
        return self._worker_projection(run_id)

    def inspect(self, run_id: str) -> dict[str, object]:
        return self.attach(run_id)

    def worker_status(self, run_id: str) -> dict[str, object]:
        """Read process-local handles for an already resolved canonical Work.

        This performs no checkpoint/history read and does not establish that a
        Work exists or completed. Callers must retain their canonical snapshot.
        """
        return self._worker_projection(run_id)

    def list(self) -> list[dict[str, object]]:
        harness = WorkHarness(self.root)
        return [
            {
                "work": snapshot.to_dict(),
                "supervisor": self._worker_projection(snapshot.run_id),
            }
            for snapshot in harness.list()
        ]

    def recovery_candidates(self) -> list[WorkSnapshot]:
        return [
            snapshot
            for snapshot in WorkHarness(self.root).list()
            if not snapshot.terminal and not self.is_active(snapshot.run_id)
        ]

    def is_active(self, run_id: str) -> bool:
        with self._lock:
            future = self._futures.get(run_id)
            if future is not None and not future.done():
                return True
        try:
            with work_execution(self.root, run_id):
                return False
        except WorkAlreadyRunning:
            return True

    def wait(self, run_id: str, timeout: float | None = None) -> WorkSnapshot:
        with self._lock:
            future = self._futures.get(run_id)
        if future is not None:
            future.result(timeout=timeout)
        return WorkHarness(self.root).require(run_id)

    def close(self, *, wait: bool = True) -> None:
        with self._lock:
            self._closed = True
        self._executor.shutdown(wait=wait, cancel_futures=False)

    def _submit(
        self, run_id: str, *, recovering: bool, authorization_context=None
    ) -> None:
        with self._lock:
            if self._closed:
                raise RuntimeError("work supervisor is closed")
            current = self._futures.get(run_id)
            if current is not None and not current.done():
                raise WorkAlreadyRunning(run_id)
            ownership = work_execution(self.root, run_id)
            ownership.__enter__()

            def execute_owned() -> WorkSnapshot:
                try:
                    return self._execute(run_id, recovering, authorization_context)
                finally:
                    ownership.__exit__(None, None, None)

            try:
                future = self._executor.submit(execute_owned)
            except BaseException:
                ownership.__exit__(None, None, None)
                raise

            def release_cancelled(queued: Future[WorkSnapshot]) -> None:
                if queued.cancelled():
                    ownership.__exit__(None, None, None)

            future.add_done_callback(release_cancelled)
            self._futures[run_id] = future

    def _execute(
        self, run_id: str, recovering: bool, authorization_context=None
    ) -> WorkSnapshot:
        harness = WorkHarness(self.root)
        try:
            snapshot = harness.require(run_id)
            components = self._component_factory(self.root, snapshot)
            from nous_runtime.work.components import bind_work_authorization

            bind_work_authorization(
                components, self.root, snapshot, authorization_context
            )
            maximum = self._bounded_iterations(
                snapshot.execution_options.get("max_iterations", 32)
            )
            if recovering:
                return harness._resume_owned(
                    run_id,
                    deliberator=components.deliberator,
                    tools=components.tools,
                    verifier=components.verifier,
                    max_iterations=maximum,
                )
            return harness._run_owned(
                run_id,
                deliberator=components.deliberator,
                tools=components.tools,
                verifier=components.verifier,
                max_iterations=maximum,
            )
        except Exception as exc:
            snapshot = harness.require(run_id)
            if snapshot.terminal or snapshot.state in {
                RunState.PAUSED,
                RunState.WAITING_USER,
                RunState.WAITING_FOR_APPROVAL,
            }:
                return snapshot
            return harness.fail(run_id, reason=str(exc))

    def _worker_projection(self, run_id: str) -> dict[str, object]:
        with self._lock:
            future = self._futures.get(run_id)
            active = future is not None and not future.done()
            done = future is not None and future.done()
        return {
            "run_id": run_id,
            "active": active,
            "worker_known": future is not None,
            "worker_done": done,
            "authority": "WorkHarness checkpoint + EventStream",
        }

    @staticmethod
    def _bounded_iterations(value: object) -> int:
        return max(1, min(int(value), 1_000))


_SUPERVISORS: dict[str, WorkSupervisor] = {}
_SUPERVISORS_LOCK = threading.Lock()


def get_work_supervisor(root: str | Path = ".") -> WorkSupervisor:
    """Return the process host for one workspace without creating new state."""
    key = str(Path(root).resolve())
    with _SUPERVISORS_LOCK:
        supervisor = _SUPERVISORS.get(key)
        if supervisor is None:
            supervisor = WorkSupervisor(key)
            _SUPERVISORS[key] = supervisor
        return supervisor


__all__ = [
    "ComponentFactory",
    "WorkAlreadyRunning",
    "WorkSupervisor",
    "get_work_supervisor",
]
