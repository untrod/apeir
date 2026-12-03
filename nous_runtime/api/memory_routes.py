"""Local Studio controls for owner-bound personal and project memory."""

from __future__ import annotations

import os

from nous_runtime.api.responses import err_response, ok_response
from nous_runtime.conversation.personal_memory import (
    PersonalMemory,
    local_memory_owner,
    suggest_memory,
)
from nous_runtime.conversation.store import ConversationStore


def _memory(context) -> PersonalMemory:
    owner = local_memory_owner(context)
    if owner is None:
        raise PermissionError(
            "Memory requires the authenticated local Runtime session."
        )
    return PersonalMemory(
        ConversationStore(os.environ.get("NOUS_WORKSPACE_ROOT", ".")), owner
    )


def memory_snapshot(*, authorization_context=None) -> dict:
    return ok_response(_memory(authorization_context).snapshot())


def memory_action(body: dict, *, authorization_context=None) -> dict:
    memory = _memory(authorization_context)
    action = body.get("action")
    values = {key: value for key, value in body.items() if key != "action"}
    try:
        if action == "enabled" and set(values) == {"enabled"}:
            memory.set_enabled(values["enabled"])
        elif action == "save":
            memory.save(values)
        elif action == "delete" and set(values) == {"id", "revision"}:
            memory.delete(values["id"], values["revision"])
        elif action == "suggest" and set(values) == {"text"}:
            text = values["text"]
            if not isinstance(text, str) or len(text) > 800:
                raise ValueError("Enter a short remember request.")
            return ok_response({"suggestion": suggest_memory(text)})
        else:
            raise ValueError("Unsupported memory action or fields.")
        return ok_response(memory.snapshot())
    except ValueError as exc:
        return err_response("NOUS_INVALID_REQUEST", str(exc))


MEMORY_ROUTES = {
    ("GET", "/api/v1/memory"): memory_snapshot,
    ("POST", "/api/v1/memory"): memory_action,
}
