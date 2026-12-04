"""Trusted identity and namespace used by the conversation projections."""

from __future__ import annotations


def conversation_scope(
    authorization_context,
    workspace_id: str = "",
    *,
    local_owner: str = "local",
) -> tuple[str, str]:
    """Resolve a conversation namespace without selecting a filesystem root."""
    namespace = workspace_id or "default"
    if (
        not isinstance(namespace, str)
        or len(namespace) > 512
        or not namespace.strip()
        or any(ord(char) < 32 for char in namespace)
    ):
        raise ValueError("Invalid conversation workspace namespace")
    if authorization_context is None:
        return namespace, local_owner
    subject = authorization_context.subject_id
    subject_type = authorization_context.subject_type
    if not subject or not subject_type:
        raise PermissionError("Conversation access requires an authenticated owner")
    # Retain ordinary bearer-token owners. Reserve an unambiguous typed
    # namespace so a human and a service cannot share an owner by name.
    if subject_type == "service" and not subject.startswith("principal:"):
        return namespace, subject
    return namespace, f"principal:{subject_type}:{subject}"
