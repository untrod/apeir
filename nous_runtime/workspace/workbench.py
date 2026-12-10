"""Governed developer workbench backed by the canonical EventStream."""

from __future__ import annotations

import difflib
import hashlib
import os
import shutil
import stat
import sys
import tempfile
from collections.abc import Iterable
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import wraps
from pathlib import Path, PurePosixPath
from typing import Any
from uuid import uuid4

from nous_runtime.capability.sandbox import run_process_strict
from nous_runtime.events import EventStream, RunEvent, RunState
from nous_runtime.locking import file_lock, runtime_locks
from nous_runtime.workspace.isolation import (
    WorkspaceReadLimitError,
    normalize_workspace_path,
    read_workspace_bytes,
)

_MAX_READ_BYTES = 512 * 1024
_FILE_PREVIEW_CHARS = 480
_MAX_WRITE_BYTES = 1024 * 1024
_MAX_FILES = 500
_MAX_SCAN_FILES = 5_000
_MAX_MATCHES = 200
_MAX_OUTPUT_BYTES = 256 * 1024
# Load the trusted stdlib runner before exposing the staged project to imports.
# -I ignores PYTHONPATH and startup hooks; the literal runs only through the
# existing strict sandbox. A target is a separate argv item, never Python text.
_UNITTEST_BOOTSTRAP = (
    "import os, sys, unittest\n"
    "sys.path.insert(0, os.getcwd())\n"
    "argv = ['unittest', 'discover', '-s', sys.argv[1]]\n"
    "if os.path.isfile(os.path.join(sys.argv[1], '__init__.py')):\n"
    "    argv += ['-t', os.getcwd()]\n"
    "unittest.main(module=None, argv=argv)\n"
)
_PYTEST_BOOTSTRAP = (
    "import os, sys\n"
    "os.environ['PYTEST_DISABLE_PLUGIN_AUTOLOAD'] = '1'\n"
    "sys.dont_write_bytecode = True\n"
    "sys.path.insert(0, '/runtime/pytest-packages')\n"
    "import pytest\n"
    "sys.path.extend((os.getcwd(), os.path.join(os.getcwd(), 'src')))\n"
    "sys.exit(pytest.main(['-q', '--color=no', '-p', 'no:cacheprovider', '--', sys.argv[1]]))\n"
)
_VITEST_BOOTSTRAP = (
    "import os, sys\n"
    "argv = ['node', '--disable-wasm-trap-handler', "
    "'--max-old-space-size=128', '/node_modules/vitest/vitest.mjs', 'run', "
    "'--pool=forks', '--maxWorkers=1', '--no-cache', '--no-color', "
    "'--reporter=default', '--configLoader=runner']\n"
    "if sys.argv[1] != '.': argv.append('./' + sys.argv[1])\n"
    "os.execv('/runtime/bin/node', argv)\n"
)
_IGNORED = {
    ".git",
    ".nous",
    ".apeir",
    ".venv",
    "venv",
    "node_modules",
    "target",
    "dist",
    "build",
    "__pycache__",
    "artifacts",
}
_CODE_SUFFIXES = {
    ".py",
    ".js",
    ".mjs",
    ".cjs",
    ".ts",
    ".tsx",
    ".jsx",
    ".rs",
    ".go",
    ".java",
    ".c",
    ".cc",
    ".cpp",
    ".h",
    ".hpp",
    ".cs",
    ".json",
    ".toml",
    ".yaml",
    ".yml",
    ".md",
    ".txt",
}
_PROFILE_NAMES = (
    "python",
    "python-compile",
    "pytest",
    "vitest",
    "python-unittest",
    "node",
    "cargo-test",
)


def _python_executable() -> str:
    """Return a real interpreter, never the PyInstaller sidecar executable."""
    if getattr(sys, "frozen", False):
        return shutil.which("python") or shutil.which("python3") or ""
    return sys.executable


class WorkbenchError(ValueError):
    """A safe, user-actionable workbench request error."""


class WorkbenchConflict(WorkbenchError):
    """The file changed after the caller read or previewed it."""


class WorkbenchFileNotFound(WorkbenchError):
    """An admitted relative file path is absent."""


def _mutation_locked(method):
    @wraps(method)
    def locked(self, *args, **kwargs):
        with self.mutation_lock():
            return method(self, *args, **kwargs)

    return locked


@dataclass(frozen=True)
class FileChange:
    """Stable projection of one governed workspace mutation."""

    path: str
    operation: str
    before_digest: str
    after_digest: str
    lines_added: int
    lines_removed: int
    work_id: str = ""
    tool_call_id: str = ""
    timestamp: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "operation": self.operation,
            "before_digest": self.before_digest,
            "after_digest": self.after_digest,
            "lines_added": self.lines_added,
            "lines_removed": self.lines_removed,
            "work_id": self.work_id,
            "tool_call_id": self.tool_call_id,
            "timestamp": self.timestamp or datetime.now(timezone.utc).isoformat(),
        }


class DeveloperWorkbench:
    """Bounded workspace file operations and fixed-profile execution.

    This service is intentionally not an arbitrary shell. All paths are scoped
    to one selected workspace, writes use compare-and-swap plus atomic replace,
    and runs accept a fixed profile instead of caller-supplied executables.
    Mutating actions append to the existing canonical EventStream.
    """

    def __init__(self, workspace_root: str | Path):
        self.root = Path(workspace_root).expanduser().resolve()
        if not self.root.is_dir():
            raise WorkbenchError(
                "The active workspace does not exist or is not a directory."
            )
        self.events = EventStream(str(self.root))

    @contextmanager
    def mutation_lock(self):
        """Serialize cooperating Runtime mutations; external editors do not lock."""
        lock_path = self.root / ".nous" / "locks" / "workbench.lock"
        if not lock_path.resolve().is_relative_to(self.root):
            raise WorkbenchError("Runtime lock directory escapes the workspace.")
        with (
            runtime_locks.acquire(
                "workspace:" + str(self.root), owner="developer.workbench", timeout=5
            ),
            file_lock(lock_path),
        ):
            yield

    @staticmethod
    def profiles() -> list[dict[str, Any]]:
        python = _python_executable()
        vm_tools: frozenset[str] = frozenset()
        if sys.platform == "linux" and python:
            from nous_runtime.kernel.linux_vm import provisioned_tools

            vm_tools = provisioned_tools(python)
        candidates = {
            "python": python,
            "python-compile": python,
            "pytest": python if sys.platform != "linux" or "pytest" in vm_tools else "",
            "vitest": python if "vitest" in vm_tools else "",
            "python-unittest": python,
            "node": shutil.which("node") or "",
            "cargo-test": shutil.which("cargo") or "",
        }
        return [
            {
                "name": name,
                "available": bool(candidates[name]),
                "executable": candidates[name],
            }
            for name in _PROFILE_NAMES
        ]

    def list_files(self, *, path: str = ".", limit: int = _MAX_FILES) -> dict[str, Any]:
        base = self._resolve(path, require_exists=True)
        if not base.is_dir():
            raise WorkbenchError("The requested path is not a directory.")
        maximum = max(1, min(int(limit), _MAX_FILES))
        files: list[dict[str, Any]] = []
        for candidate in self._iter_files(base):
            relative = candidate.relative_to(self.root).as_posix()
            files.append(
                {
                    "path": relative,
                    "size_bytes": candidate.stat().st_size,
                    "modified_at": datetime.fromtimestamp(
                        candidate.stat().st_mtime, timezone.utc
                    ).isoformat(),
                    "language": self._language(candidate.suffix),
                }
            )
            if len(files) >= maximum:
                break
        return {
            "workspace": str(self.root),
            "path": self._relative(base),
            "files": files,
            "total": len(files),
            "truncated": len(files) >= maximum,
            "profiles": self.profiles(),
        }

    def read_file(self, path: str, *, preview: bool = False) -> dict[str, Any]:
        target = self._resolve(path, require_exists=False)
        relative = self._relative(target)
        if preview and relative != path:
            raise WorkbenchError("File previews require a direct workspace path.")
        try:
            if not stat.S_ISREG(target.stat().st_mode):
                raise WorkbenchError("The requested path is not a file.")
            data = self._read_bytes(target, follow_internal_links=not preview)
        except FileNotFoundError as exc:
            raise WorkbenchFileNotFound(
                f"Workspace path does not exist: {path}"
            ) from exc
        try:
            content = data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise WorkbenchError(
                "The workbench currently supports UTF-8 text files only."
            ) from exc
        return {
            "path": relative,
            "content": content[:_FILE_PREVIEW_CHARS] if preview else content,
            "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "language": self._language(target.suffix),
        }

    def search(
        self, query: str, *, path: str = ".", limit: int = _MAX_MATCHES
    ) -> dict[str, Any]:
        needle = str(query or "").strip()
        if len(needle) < 2:
            raise WorkbenchError("Search query must contain at least two characters.")
        base = self._resolve(path, require_exists=True)
        maximum = max(1, min(int(limit), _MAX_MATCHES))
        matches: list[dict[str, Any]] = []
        candidates: Iterable[Path] = (
            [base] if base.is_file() else self._iter_files(base)
        )
        for candidate in candidates:
            try:
                data = self._read_bytes(candidate)
                lines = data.decode("utf-8").splitlines()
            except (WorkbenchError, UnicodeDecodeError, OSError):
                continue
            for line_number, line in enumerate(lines, 1):
                if needle.casefold() in line.casefold():
                    matches.append(
                        {
                            "path": self._relative(candidate),
                            "line": line_number,
                            "text": line[:500],
                        }
                    )
                    if len(matches) >= maximum:
                        return {
                            "query": needle,
                            "matches": matches,
                            "total": len(matches),
                            "truncated": True,
                        }
        return {
            "query": needle,
            "matches": matches,
            "total": len(matches),
            "truncated": False,
        }

    def preview_write(
        self, path: str, content: str, *, expected_sha256: str = ""
    ) -> dict[str, Any]:
        target = self._write_target(path)
        encoded = str(content).encode("utf-8")
        if len(encoded) > _MAX_WRITE_BYTES:
            raise WorkbenchError("The write exceeds the 1 MiB workbench limit.")
        before = self._read_bytes(target) if target.is_file() else b""
        before_hash = hashlib.sha256(before).hexdigest() if target.is_file() else ""
        if target.is_file() and not expected_sha256:
            raise WorkbenchConflict(
                "An expected SHA-256 is required when replacing an existing file."
            )
        if expected_sha256 and expected_sha256 != before_hash:
            raise WorkbenchConflict(
                "The file changed after it was loaded; reload it before saving."
            )
        try:
            before_text = before.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise WorkbenchError(
                "The workbench currently supports UTF-8 text files only."
            ) from exc
        relative = self._relative(target)
        diff = "\n".join(
            difflib.unified_diff(
                before_text.splitlines(),
                str(content).splitlines(),
                fromfile=f"a/{relative}",
                tofile=f"b/{relative}",
                lineterm="",
            )
        )
        return {
            "path": relative,
            "exists": target.is_file(),
            "changed": not target.is_file() or before != encoded,
            "before_sha256": before_hash,
            "after_sha256": hashlib.sha256(encoded).hexdigest(),
            "size_bytes": len(encoded),
            "diff": diff,
        }

    @_mutation_locked
    def write_file(
        self, path: str, content: str, *, expected_sha256: str = ""
    ) -> dict[str, Any]:
        return self._write_file(
            path,
            content,
            expected_sha256=expected_sha256,
            operation="write",
        )

    @_mutation_locked
    def patch_file(
        self,
        path: str,
        expected: str,
        replacement: str,
        *,
        expected_sha256: str = "",
    ) -> dict[str, Any]:
        """Replace one exact context block and fail on stale or ambiguous input."""
        needle = str(expected)
        if not needle:
            raise WorkbenchError("Patch expected context cannot be empty.")
        current = self.read_file(path)
        if expected_sha256 and expected_sha256 != current["sha256"]:
            raise WorkbenchConflict(
                "The file changed after it was loaded; reload it before patching."
            )
        current_text = str(current["content"])
        newline = "\r\n" if "\r\n" in current_text else "\n"
        normalized = current_text.replace("\r\n", "\n").replace("\r", "\n")
        normalized_needle = needle.replace("\r\n", "\n").replace("\r", "\n")
        normalized_replacement = (
            str(replacement).replace("\r\n", "\n").replace("\r", "\n")
        )
        occurrences = normalized.count(normalized_needle)
        if occurrences != 1:
            raise WorkbenchConflict(
                "Patch context must match exactly once; reload and provide exact context."
            )
        updated = normalized.replace(normalized_needle, normalized_replacement, 1)
        if newline == "\r\n":
            updated = updated.replace("\n", "\r\n")
        return self._write_file(
            path,
            updated,
            expected_sha256=current["sha256"],
            operation="patch",
        )

    @_mutation_locked
    def make_directory(self, path: str) -> dict[str, Any]:
        target = self._mutation_target(path, allow_root=False)
        run_id = self._new_run_id("mkdir")
        task_id = f"workspace.mkdir:{self._relative(target)}"
        self._start_run(
            run_id,
            task_id,
            "workspace.mkdir",
            {"path": self._relative(target)},
        )
        try:
            if target.exists() and not target.is_dir():
                raise WorkbenchConflict(
                    "The directory target already exists as a file."
                )
            changed = not target.exists()
            target.mkdir(parents=True, exist_ok=True)
            change = self.change_record(
                path=self._relative(target),
                operation="mkdir",
                before=b"",
                after=b"",
            )
            self._emit_change(run_id, task_id, change, changed=changed)
            return {"ok": True, "run_id": run_id, "changed": changed, "change": change}
        except Exception as exc:
            self.events.emit_state_change(
                run_id, RunState.FAILED, task_id=task_id, error=str(exc)
            )
            raise

    @_mutation_locked
    def move_path(self, source: str, destination: str) -> dict[str, Any]:
        origin = self._mutation_target(source, require_exists=True, allow_root=False)
        target = self._mutation_target(destination, allow_root=False)
        if target.exists():
            raise WorkbenchConflict("The move destination already exists.")
        relative_origin = self._relative(origin)
        relative_target = self._relative(target)
        before = self._read_bytes(origin) if origin.is_file() else b""
        run_id = self._new_run_id("move")
        task_id = f"workspace.move:{relative_origin}"
        self._start_run(
            run_id,
            task_id,
            "workspace.move",
            {"source": relative_origin, "destination": relative_target},
        )
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(origin, target)
            after = self._read_bytes(target) if target.is_file() else b""
            change = self.change_record(
                path=relative_target,
                operation="move",
                before=before,
                after=after,
            )
            change["source_path"] = relative_origin
            self._emit_change(run_id, task_id, change, changed=True)
            return {"ok": True, "run_id": run_id, "changed": True, "change": change}
        except Exception as exc:
            self.events.emit_state_change(
                run_id, RunState.FAILED, task_id=task_id, error=str(exc)
            )
            raise

    @_mutation_locked
    def remove_path(self, path: str) -> dict[str, Any]:
        target = self._mutation_target(path, require_exists=True, allow_root=False)
        relative = self._relative(target)
        before = self._read_bytes(target) if target.is_file() else b""
        run_id = self._new_run_id("remove")
        task_id = f"workspace.remove:{relative}"
        self._start_run(
            run_id,
            task_id,
            "workspace.remove",
            {"path": relative, "recovery": "backup"},
        )
        backup = (
            self.root
            / ".nous"
            / "backups"
            / "workbench"
            / run_id
            / Path(*PurePosixPath(relative).parts)
        )
        try:
            backup.parent.mkdir(parents=True, exist_ok=True)
            os.replace(target, backup)
            change = self.change_record(
                path=relative,
                operation="remove",
                before=before,
                after=b"",
            )
            change["backup_path"] = backup.relative_to(self.root).as_posix()
            self._emit_change(run_id, task_id, change, changed=True)
            return {
                "ok": True,
                "run_id": run_id,
                "changed": True,
                "backup_path": change["backup_path"],
                "change": change,
            }
        except Exception as exc:
            self.events.emit_state_change(
                run_id, RunState.FAILED, task_id=task_id, error=str(exc)
            )
            raise

    def _write_file(
        self,
        path: str,
        content: str,
        *,
        expected_sha256: str,
        operation: str,
    ) -> dict[str, Any]:
        preview = self.preview_write(path, content, expected_sha256=expected_sha256)
        target = self._write_target(path)
        run_id = self._new_run_id(operation)
        task_id = f"workspace.{operation}:{preview['path']}"
        self._start_run(
            run_id,
            task_id,
            f"workspace.{operation}",
            {"path": preview["path"]},
        )
        if not preview["changed"]:
            self.events.emit_state_change(
                run_id, RunState.COMPLETED, task_id=task_id, changed=False
            )
            change = self.change_record(
                path=preview["path"],
                operation=operation,
                before=str(content).encode("utf-8"),
                after=str(content).encode("utf-8"),
            )
            return {
                **preview,
                "ok": True,
                "run_id": run_id,
                "backup_path": "",
                "change": change,
            }

        encoded = str(content).encode("utf-8")
        before_bytes = self._read_bytes(target) if target.is_file() else b""
        backup_path = ""
        try:
            # Recheck immediately before mutation to close the preview/write race.
            current = self._read_bytes(target) if target.is_file() else b""
            current_hash = (
                hashlib.sha256(current).hexdigest() if target.is_file() else ""
            )
            if current_hash != preview["before_sha256"]:
                raise WorkbenchConflict(
                    "The file changed while the save was being prepared; reload it."
                )
            if target.is_file():
                backup = (
                    self.root
                    / ".nous"
                    / "backups"
                    / "workbench"
                    / run_id
                    / Path(*PurePosixPath(preview["path"]).parts)
                )
                backup.parent.mkdir(parents=True, exist_ok=True)
                backup.write_bytes(current)
                backup_path = backup.relative_to(self.root).as_posix()
            target.parent.mkdir(parents=True, exist_ok=True)
            descriptor, temporary = tempfile.mkstemp(
                prefix=".nous-workbench-", dir=target.parent
            )
            try:
                with os.fdopen(descriptor, "wb") as stream:
                    stream.write(encoded)
                    stream.flush()
                    os.fsync(stream.fileno())
                # Validate the resolved parent again before the atomic replace.
                self._write_target(path)
                os.replace(temporary, target)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            change = self.change_record(
                path=preview["path"],
                operation=operation,
                before=before_bytes,
                after=encoded,
            )
            change["backup_path"] = backup_path
            self._emit_change(run_id, task_id, change, changed=True)
            return {
                **preview,
                "ok": True,
                "run_id": run_id,
                "backup_path": backup_path,
                "change": change,
            }
        except Exception as exc:
            self.events.emit_state_change(
                run_id, RunState.FAILED, task_id=task_id, error=str(exc)
            )
            raise

    @_mutation_locked
    def run_profile(
        self, profile: str, *, target: str = "", timeout_seconds: int = 60
    ) -> dict[str, Any]:
        name = str(profile or "").strip().lower()
        timeout = max(1, min(int(timeout_seconds), 300))
        argv, target_path, is_test = self._profile_command(name, target)
        run_id = self._new_run_id("exec")
        task_id = f"workspace.run:{name}"
        self._start_run(
            run_id, task_id, "workspace.run", {"profile": name, "target": target_path}
        )
        self.events.emit(
            RunEvent(
                run_id=run_id,
                task_id=task_id,
                event_type="command.started",
                actor="developer.workbench",
                payload={"profile": name, "argv": self._display_argv(argv), "cwd": "."},
            )
        )
        if is_test:
            self.events.emit(
                RunEvent(
                    run_id=run_id,
                    task_id=task_id,
                    event_type="test.started",
                    actor="developer.workbench",
                    payload={"profile": name, "target": target_path},
                )
            )
        try:
            vm_tool = (
                name
                if name == "vitest" or name == "pytest" and sys.platform == "linux"
                else ""
            )
            result = run_process_strict(
                argv,
                cwd=str(self.root),
                timeout_seconds=timeout,
                max_output_bytes=_MAX_OUTPUT_BYTES,
                **(
                    {"read_only_workspace": True}
                    if vm_tool or name == "python-unittest"
                    else {}
                ),
                **({"linux_vm_tool": vm_tool} if vm_tool else {}),
            )
            for stream_name, text in (
                ("stdout", result.stdout),
                ("stderr", result.stderr),
            ):
                if text:
                    self.events.emit_chunked(
                        RunEvent(
                            run_id=run_id,
                            task_id=task_id,
                            event_type="command.output",
                            actor="developer.workbench",
                            payload={"stream": stream_name, "text": text},
                        )
                    )
            result_payload = {
                "profile": name,
                "target": target_path,
                "exit_code": result.returncode,
                "ok": result.ok,
                "runtime_seconds": result.runtime_seconds,
                "limit_exceeded": result.limit_exceeded,
                "sandbox_id": result.sandbox_id,
                **(
                    {"input_snapshot_sha256": result.input_snapshot_sha256}
                    if result.input_snapshot_sha256
                    else {}
                ),
                "availability_state": result.availability_state,
                "security_grade": result.security_grade,
                "enforced_controls": list(result.enforced_controls),
                "unenforced_controls": list(result.unenforced_controls),
            }
            if is_test:
                self.events.emit(
                    RunEvent(
                        run_id=run_id,
                        task_id=task_id,
                        event_type="test.completed",
                        actor="developer.workbench",
                        payload=result_payload,
                    )
                )
            final_state = RunState.COMPLETED if result.ok else RunState.FAILED
            self.events.emit_state_change(
                run_id, final_state, task_id=task_id, **result_payload
            )
            return {
                **result_payload,
                "run_id": run_id,
                "stdout": result.stdout,
                "stderr": result.stderr,
            }
        except Exception as exc:
            self.events.emit_state_change(
                run_id, RunState.FAILED, task_id=task_id, error=str(exc)
            )
            raise

    def _profile_command(
        self, profile: str, target: str
    ) -> tuple[list[str], str, bool]:
        if profile not in _PROFILE_NAMES:
            raise WorkbenchError(
                f"Unknown execution profile: {profile}. Allowed: {', '.join(_PROFILE_NAMES)}"
            )
        if profile != "cargo-test":
            default = {
                "pytest": "tests",
                "python-unittest": "tests",
                "vitest": ".",
            }.get(profile, "")
            value = str(target or default).strip()
            if not value:
                raise WorkbenchError(
                    f"The {profile} profile requires a workspace-relative target."
                )
            resolved = self._resolve(value, require_exists=True)
            relative = self._relative(resolved)
        else:
            if target:
                raise WorkbenchError(f"The {profile} profile does not accept a target.")
            relative = ""
            resolved = self.root

        if profile == "python":
            if not resolved.is_file() or resolved.suffix.casefold() != ".py":
                raise WorkbenchError(
                    "The python profile requires an existing .py file."
                )
            executable = _python_executable()
            if not executable:
                raise WorkbenchError("Python is not installed or is not on PATH.")
            return [executable, relative], relative, False
        if profile == "python-compile":
            executable = _python_executable()
            if not executable:
                raise WorkbenchError("Python is not installed or is not on PATH.")
            return [executable, "-m", "compileall", "-q", relative], relative, True
        if profile in {"pytest", "vitest"}:
            executable = _python_executable()
            if not executable:
                raise WorkbenchError("Python is not installed or is not on PATH.")
            if profile == "pytest" and sys.platform != "linux":
                return (
                    [executable, "-m", "pytest", "-q", "--", relative],
                    relative,
                    True,
                )
            bootstrap = _PYTEST_BOOTSTRAP if profile == "pytest" else _VITEST_BOOTSTRAP
            return [executable, "-I", "-S", "-c", bootstrap, relative], relative, True
        if profile == "python-unittest":
            executable = _python_executable()
            if not executable or not resolved.is_dir():
                raise WorkbenchError(
                    "The python-unittest profile requires Python and an existing test directory."
                )
            return (
                [executable, "-I", "-c", _UNITTEST_BOOTSTRAP, relative],
                relative,
                True,
            )
        if profile == "node":
            executable = shutil.which("node")
            if not executable:
                raise WorkbenchError("Node.js is not installed or is not on PATH.")
            if not resolved.is_file() or resolved.suffix.casefold() not in {
                ".js",
                ".mjs",
                ".cjs",
            }:
                raise WorkbenchError(
                    "The node profile requires an existing .js, .mjs, or .cjs file."
                )
            return [executable, relative], relative, False
        executable = shutil.which("cargo")
        if not executable:
            raise WorkbenchError("Cargo is not installed or is not on PATH.")
        if not (self.root / "Cargo.toml").is_file():
            raise WorkbenchError("Cargo.toml was not found at the workspace root.")
        return [executable, "test"], "", True

    def _start_run(
        self, run_id: str, task_id: str, operation: str, payload: dict[str, Any]
    ) -> None:
        self.events.create_run(
            run_id,
            task_id=task_id,
            total_steps=1,
            metadata={"authority": "EventStream", "operation": operation},
        )
        self.events.emit_state_change(
            run_id, RunState.CREATED, task_id=task_id, operation=operation, **payload
        )
        self.events.emit(
            RunEvent(
                run_id=run_id,
                task_id=task_id,
                event_type="command.proposed",
                actor="developer.workbench",
                payload={"operation": operation, **payload},
            )
        )
        self.events.emit_state_change(
            run_id, RunState.RUNNING, task_id=task_id, operation=operation
        )

    def _resolve(self, value: str, *, require_exists: bool) -> Path:
        text = str(value or ".").replace("\\", "/")
        pure = PurePosixPath(text)
        if pure.is_absolute() or ".." in pure.parts:
            raise WorkbenchError("Path must remain relative to the active workspace.")
        try:
            resolved = normalize_workspace_path(
                str(self.root), str(Path(*pure.parts)), protect_runtime_state=True
            )
        except PermissionError as exc:
            raise WorkbenchError(str(exc)) from exc
        if require_exists and not resolved.exists():
            raise WorkbenchError(f"Workspace path does not exist: {text}")
        return resolved

    def _write_target(self, value: str) -> Path:
        target = self._resolve(value, require_exists=False)
        relative = PurePosixPath(self._relative(target))
        if not relative.parts or relative.as_posix() in {".", "workspace.json"}:
            raise WorkbenchError("This workspace-managed path cannot be written.")
        if relative.parts[0] in {".git", ".nous"}:
            raise WorkbenchError("Git and Nous metadata are protected.")
        if target.exists() and not target.is_file():
            raise WorkbenchError("The write target is not a file.")
        return target

    def _mutation_target(
        self,
        value: str,
        *,
        require_exists: bool = False,
        allow_root: bool = False,
    ) -> Path:
        target = self._resolve(value, require_exists=require_exists)
        relative = PurePosixPath(self._relative(target))
        if not allow_root and (not relative.parts or relative.as_posix() == "."):
            raise WorkbenchError("The workspace root cannot be mutated.")
        if (
            relative.parts[0] in {".git", ".nous"}
            or relative.as_posix() == "workspace.json"
        ):
            raise WorkbenchError("Git, Nous, and workspace metadata are protected.")
        return target

    @staticmethod
    def change_record(
        *,
        path: str,
        operation: str,
        before: bytes,
        after: bytes,
    ) -> dict[str, Any]:
        before_text = before.decode("utf-8", errors="replace").splitlines()
        after_text = after.decode("utf-8", errors="replace").splitlines()
        added = 0
        removed = 0
        for (
            tag,
            before_start,
            before_end,
            after_start,
            after_end,
        ) in difflib.SequenceMatcher(None, before_text, after_text).get_opcodes():
            if tag in {"replace", "delete"}:
                removed += before_end - before_start
            if tag in {"replace", "insert"}:
                added += after_end - after_start
        return FileChange(
            path=path,
            operation=operation,
            before_digest=("sha256:" + hashlib.sha256(before).hexdigest())
            if before
            else "",
            after_digest=("sha256:" + hashlib.sha256(after).hexdigest())
            if after
            else "",
            lines_added=added,
            lines_removed=removed,
            timestamp=datetime.now(timezone.utc).isoformat(),
        ).to_dict()

    def _emit_change(
        self,
        run_id: str,
        task_id: str,
        change: dict[str, Any],
        *,
        changed: bool,
    ) -> None:
        payload = dict(change)
        payload["before_sha256"] = str(change.get("before_digest") or "").removeprefix(
            "sha256:"
        )
        payload["after_sha256"] = str(change.get("after_digest") or "").removeprefix(
            "sha256:"
        )
        self.events.emit(
            RunEvent(
                run_id=run_id,
                task_id=task_id,
                event_type="file.changed",
                actor="developer.workbench",
                payload=payload,
            )
        )
        self.events.emit_state_change(
            run_id,
            RunState.COMPLETED,
            task_id=task_id,
            changed=changed,
        )

    def _iter_files(self, root: Path) -> Iterable[Path]:
        scanned = 0
        for directory, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = sorted(
                (name for name in dirnames if name not in _IGNORED),
                key=str.casefold,
            )
            for filename in sorted(filenames, key=str.casefold):
                candidate = Path(directory) / filename
                scanned += 1
                if scanned > _MAX_SCAN_FILES:
                    return
                try:
                    resolved = normalize_workspace_path(
                        str(self.root), str(candidate), protect_runtime_state=True
                    )
                except (OSError, ValueError):
                    continue
                if resolved.is_file():
                    yield resolved

    def _read_bytes(self, path: Path, *, follow_internal_links: bool = True) -> bytes:
        try:
            return read_workspace_bytes(
                self.root,
                path,
                max_bytes=_MAX_READ_BYTES,
                follow_internal_links=follow_internal_links,
            )
        except WorkspaceReadLimitError as exc:
            raise WorkbenchError(
                "The file exceeds the 512 KiB workbench read limit."
            ) from exc
        except PermissionError as exc:
            raise WorkbenchError(str(exc)) from exc

    def _relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    @staticmethod
    def _new_run_id(kind: str) -> str:
        return f"workbench-{kind}-{uuid4().hex[:16]}"

    @staticmethod
    def _display_argv(argv: list[str]) -> list[str]:
        return [Path(argv[0]).name, *argv[1:]]

    @staticmethod
    def _language(suffix: str) -> str:
        value = suffix.casefold()
        names = {
            ".py": "python",
            ".js": "javascript",
            ".mjs": "javascript",
            ".cjs": "javascript",
            ".ts": "typescript",
            ".tsx": "typescript",
            ".rs": "rust",
            ".md": "markdown",
            ".json": "json",
            ".toml": "toml",
            ".yaml": "yaml",
            ".yml": "yaml",
        }
        return names.get(value, "text" if value in _CODE_SUFFIXES else "unknown")
