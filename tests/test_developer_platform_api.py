from __future__ import annotations

import hashlib

import pytest

from nous_runtime.api.developer_routes import (
    DEVELOPER_ROUTES,
    handle_developer_experiment_create,
    handle_developer_experiment_evaluate,
    handle_developer_experiments,
    handle_developer_model_lab,
    handle_developer_project_action,
    handle_developer_project_create,
    handle_developer_projects,
    handle_developer_runs,
    handle_developer_workspace_file,
    handle_developer_workspace_files,
    handle_developer_workspace_preview,
    handle_developer_workspace_search,
    handle_developer_workspace_write,
)
from nous_runtime.api.routes import route
from nous_runtime.events import EventStream, RunEvent


def test_workspace_preview_is_bounded_and_identifies_the_full_saved_revision(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    relative = "PROJECT_CONTEXT.md"
    preview = {"path": relative, "preview": "true"}
    target = tmp_path / relative
    assert handle_developer_workspace_file(preview)["error"]["code"] == "NOUS_NOT_FOUND"
    assert not target.exists()

    content = "要点\n" + "🍐" * 600
    original = content.encode()
    target.write_bytes(original)
    result = handle_developer_workspace_file(preview)["data"]
    assert result["content"] == content[:480]
    assert result["sha256"] == hashlib.sha256(original).hexdigest()
    assert result["size_bytes"] == len(original)
    assert (
        handle_developer_workspace_file({"path": relative})["data"]["content"]
        == content
    )


def test_workspace_preview_cannot_render_another_file_through_an_alias(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    target = tmp_path / "personal.txt"
    target.write_text("only open this directly")
    try:
        (tmp_path / "PROJECT_CONTEXT.md").symlink_to(target)
    except OSError as exc:
        pytest.skip(f"Symbolic links unavailable: {exc}")
    result = handle_developer_workspace_file(
        {"path": "PROJECT_CONTEXT.md", "preview": "true"}
    )
    assert result["ok"] is False
    assert "only open this directly" not in str(result)


@pytest.mark.parametrize("reserved", [".nous", ".git", "nested/.NOUS", ".apeir"])
def test_workspace_file_api_keeps_private_state_out_of_ordinary_context(
    tmp_path, monkeypatch, reserved
):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    private = tmp_path / reserved / "protected.txt"
    private.parent.mkdir(parents=True)
    private.write_text("FAKE_ONLY_PRIVATE_MARKER")
    responses = (
        handle_developer_workspace_file({"path": f"{reserved}/protected.txt"}),
        handle_developer_workspace_search({"path": reserved, "q": "FAKE_ONLY"}),
        handle_developer_workspace_files({"path": reserved}),
    )
    for response in responses:
        assert response["ok"] is False
        assert "FAKE_ONLY_PRIVATE_MARKER" not in str(response)


def test_developer_route_contract_is_registered():
    assert ("GET", "/api/v1/developer/projects") in DEVELOPER_ROUTES
    assert ("GET", "/api/v1/developer/runs") in DEVELOPER_ROUTES
    assert ("GET", "/api/v1/developer/model-lab") in DEVELOPER_ROUTES
    assert ("GET", "/api/v1/developer/workspace/files") in DEVELOPER_ROUTES
    assert ("POST", "/api/v1/developer/workspace/write") in DEVELOPER_ROUTES
    assert ("POST", "/api/v1/developer/workspace/run") in DEVELOPER_ROUTES
    assert (
        "POST",
        "/api/v1/developer/experiments/{experiment_id}/evaluate",
    ) in DEVELOPER_ROUTES


def test_global_file_search_only_indexes_admitted_project_files(tmp_path, monkeypatch):
    from nous_runtime.api.routes import handle_global_search

    root = tmp_path / "project"
    root.mkdir()
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(root))
    (root / "notes.txt").write_text("SHARED_SEARCH_MARKER")
    (root / "evaluation.db").write_text("SHARED_SEARCH_MARKER")
    (root / ".apeir").mkdir()
    (root / ".apeir" / "usage.sqlite3").write_text("SHARED_SEARCH_MARKER")
    result = handle_global_search("SHARED_SEARCH_MARKER", scope="files")
    assert [item["path"] for item in result["data"]["results"]] == ["notes.txt"]

    try:
        (root / "notes-alias.txt").symlink_to(root / "notes.txt")
    except OSError as exc:
        pytest.skip(f"Symbolic links unavailable: {exc}")
    result = handle_global_search("notes-alias", scope="files")
    assert result["data"]["results"] == []


def test_run_center_reads_canonical_event_stream(tmp_path, monkeypatch):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    stream = EventStream(str(tmp_path))
    stream.emit(
        RunEvent(
            run_id="run_platform", task_id="task_platform", event_type="run.started"
        )
    )
    stream.emit(
        RunEvent(
            run_id="run_platform", task_id="task_platform", event_type="run.completed"
        )
    )

    response = handle_developer_runs()

    assert response["ok"] is True
    assert response["data"]["runs"][0]["run_id"] == "run_platform"
    assert response["data"]["runs"][0]["state"] == "COMPLETED"


def test_project_center_uses_durable_project_service(tmp_path, monkeypatch):
    monkeypatch.setenv("NOUS_DATA_DIR", str(tmp_path / "data"))
    created = handle_developer_project_create(
        {"name": "Kernel work", "description": "Ship evidence"}
    )
    project_id = created["data"]["project_id"]

    started = handle_developer_project_action(project_id, {"action": "start"})
    listed = handle_developer_projects()

    assert started["ok"] is True
    assert started["data"]["status"] == "active"
    assert listed["data"]["projects"][0]["project_id"] == project_id


def test_model_lab_reports_empty_evidence_without_fabricating_metrics(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))

    response = handle_developer_model_lab()

    assert response["ok"] is True
    assert response["data"]["evidence_status"] == "awaiting_observations"
    assert response["data"]["rankings"] == []


def test_experiment_api_requires_real_measurements(tmp_path, monkeypatch):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    created = handle_developer_experiment_create(
        {
            "hypothesis": "Candidate improves quality",
            "baseline_name": "base",
            "candidate_name": "candidate",
        }
    )
    experiment_id = created["data"]["experiment_id"]

    invalid = handle_developer_experiment_evaluate(
        experiment_id,
        {
            "baseline_scores": [0.5],
            "candidate_scores": [0.7],
        },
    )
    valid = handle_developer_experiment_evaluate(
        experiment_id,
        {
            "baseline_scores": [0.5, 0.5, 0.5, 0.5, 0.5],
            "candidate_scores": [0.7, 0.7, 0.7, 0.7, 0.7],
        },
    )
    snapshot = handle_developer_experiments()

    assert invalid["ok"] is False
    assert invalid["error"]["code"] == "NOUS_INVALID_REQUEST"
    assert valid["ok"] is True
    assert snapshot["data"]["summary"]["benchmarked"] == 1


def test_v2_routes_are_not_rewritten_to_v1(tmp_path, monkeypatch):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    response = route("GET", "/api/v2/experiments")

    assert response["ok"] is True
    assert response["meta"]["api_version"] == "v2"


def test_developer_workspace_api_read_search_preview_and_write(tmp_path, monkeypatch):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    source = tmp_path / "hello.py"
    source.write_text("print('before')\n", encoding="utf-8")

    listing = handle_developer_workspace_files({})
    read = handle_developer_workspace_file({"path": "hello.py"})
    search = handle_developer_workspace_search({"q": "before"})
    preview = handle_developer_workspace_preview(
        {
            "path": "hello.py",
            "content": "print('after')\n",
            "expected_sha256": read["data"]["sha256"],
        }
    )
    written = handle_developer_workspace_write(
        {
            "path": "hello.py",
            "content": "print('after')\n",
            "expected_sha256": read["data"]["sha256"],
        }
    )

    assert listing["data"]["files"][0]["path"] == "hello.py"
    assert search["data"]["matches"][0]["line"] == 1
    assert preview["data"]["changed"] is True
    assert written["ok"] is True
    assert written["data"]["run_id"].startswith("workbench-write-")
    assert source.read_text(encoding="utf-8") == "print('after')\n"


def test_developer_workspace_api_reports_stale_write_conflict(tmp_path, monkeypatch):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    source = tmp_path / "hello.py"
    source.write_text("one", encoding="utf-8")
    read = handle_developer_workspace_file({"path": "hello.py"})
    source.write_text("two", encoding="utf-8")

    response = handle_developer_workspace_write(
        {
            "path": "hello.py",
            "content": "three",
            "expected_sha256": read["data"]["sha256"],
        }
    )

    assert response["ok"] is False
    assert response["error"]["code"] == "NOUS_WORKSPACE_CONFLICT"
