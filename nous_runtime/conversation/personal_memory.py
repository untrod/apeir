"""Owner-bound, explicitly curated memory over the existing conversation database."""

from __future__ import annotations

import re
import sqlite3
import unicodedata
from typing import TYPE_CHECKING
from uuid import uuid4

from nous_runtime.core.redaction import contains_sensitive_value, redact_sensitive_text
from nous_runtime.conversation.models import utc_now

if TYPE_CHECKING:
    from nous_runtime.conversation.store import ConversationStore
    from nous_runtime.governance.contracts import AuthorizationContext

MAX_MEMORIES = 256
MAX_MEMORY_TOKENS = 400
MAX_RECALLED = 4
_FIELDS = "id, scope, title, content, pinned, revision, updated_at"
_SENSITIVE = re.compile(
    r"(?i)\b(?:api[ _-]?key|password|access[ _-]?token|secret[ _-]?key|private[ _-]?key)\b|密码|私钥|访问令牌"
)
_REMEMBER = re.compile(r"^(?:remember|记住(?:我)?)\s*[:：]\s*(.+)$", re.I)


def local_memory_owner(context: AuthorizationContext | None) -> str | None:
    """The local authenticated controller is the first supported owner scope."""
    from nous_runtime.governance.contracts import AuthorizationContext

    if (
        isinstance(context, AuthorizationContext)
        and context.subject_type == "service"
        and context.authn_method == "api_bearer_token"
        and context.session_locality == "local"
        and context.subject_id
    ):
        return context.subject_id
    return None


def _checked_text(value: object, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError("Memory text is empty or too long.")
    value = unicodedata.normalize("NFKC", value).strip()
    if (
        any(ord(char) < 32 and char != "\n" for char in value)
        or len(value) > limit
        or _SENSITIVE.search(value)
        or contains_sensitive_value(value)
        or redact_sensitive_text(value) != value
    ):
        raise ValueError("Credentials and unsafe text cannot be saved as memory.")
    return value


def suggest_memory(text: str) -> dict | None:
    """Recognize explicit remember requests locally without writing or calling a model."""
    match = _REMEMBER.fullmatch(text.strip())
    if not match:
        return None
    content = _checked_text(match[1], 600)
    return {"title": content.splitlines()[0][:72], "content": content}


def _terms(text: str) -> set[str]:
    normalized = unicodedata.normalize("NFKC", text).casefold()
    tokens = set(re.findall(r"[a-z0-9_]{2,}", normalized))
    for chunk in re.findall(r"[\u3400-\u9fff]+", normalized):
        tokens.update(chunk[i : i + 2] for i in range(len(chunk) - 1))
    return tokens


class PersonalMemory:
    def __init__(self, store: ConversationStore, owner: str):
        if not owner:
            raise PermissionError("Authenticated memory owner required.")
        self.store = store
        self.owner = owner

    def snapshot(self) -> dict:
        with self.store._db() as db:
            db.execute("BEGIN")
            return {"enabled": self._enabled(db), "items": self._items(db)}

    def _enabled(self, db: sqlite3.Connection) -> bool:
        row = db.execute(
            "SELECT enabled FROM personal_memory_settings WHERE owner=?", (self.owner,)
        ).fetchone()
        return bool(row and row["enabled"])

    def _items(self, db: sqlite3.Connection) -> list[dict]:
        return [
            {**dict(row), "pinned": bool(row["pinned"])}
            for row in db.execute(
                f"SELECT {_FIELDS} FROM personal_memory WHERE owner=? ORDER BY updated_at DESC, id",
                (self.owner,),
            )
        ]

    def set_enabled(self, enabled: object) -> None:
        if type(enabled) is not bool:
            raise ValueError("Memory setting must be boolean.")
        with self.store._db() as db:
            db.execute(
                "INSERT INTO personal_memory_settings VALUES (?, ?) "
                "ON CONFLICT(owner) DO UPDATE SET enabled=excluded.enabled",
                (self.owner, enabled),
            )

    def save(self, data: dict) -> None:
        if set(data) - {"scope", "title", "content", "pinned", "id", "revision"}:
            raise ValueError("Unknown memory fields.")
        title = _checked_text(data.get("title"), 80)
        content = _checked_text(data.get("content"), 600)
        scope, pinned = data.get("scope"), data.get("pinned")
        if scope not in ("personal", "project") or type(pinned) is not bool:
            raise ValueError("Choose a memory scope and pin setting.")
        if "\n" in title:
            raise ValueError("Memory title must be one line.")
        key = " ".join(title.casefold().split())
        item_id, revision = data.get("id"), data.get("revision")
        with self.store._db() as db:
            db.execute("PRAGMA secure_delete=ON")
            db.execute("BEGIN IMMEDIATE")
            try:
                if item_id is None and revision is None:
                    count = db.execute(
                        "SELECT count(*) FROM personal_memory WHERE owner=?",
                        (self.owner,),
                    ).fetchone()[0]
                    if count >= MAX_MEMORIES:
                        raise ValueError("Memory limit reached.")
                    db.execute(
                        "INSERT INTO personal_memory VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)",
                        (
                            uuid4().hex,
                            self.owner,
                            scope,
                            title,
                            key,
                            content,
                            pinned,
                            utc_now(),
                        ),
                    )
                elif isinstance(item_id, str) and type(revision) is int:
                    updated = db.execute(
                        "UPDATE personal_memory SET scope=?, title=?, normalized_title=?, content=?, "
                        "pinned=?, revision=revision+1, updated_at=? WHERE id=? AND owner=? AND revision=?",
                        (
                            scope,
                            title,
                            key,
                            content,
                            pinned,
                            utc_now(),
                            item_id,
                            self.owner,
                            revision,
                        ),
                    )
                    if updated.rowcount != 1:
                        raise ValueError(
                            "Memory is unavailable or has changed. Reload it."
                        )
                else:
                    raise ValueError("Updating memory requires its current revision.")
            except sqlite3.IntegrityError as exc:
                raise ValueError(
                    "This scope already has a memory with that title. Edit it instead."
                ) from exc

    def delete(self, item_id: object, revision: object) -> None:
        if not isinstance(item_id, str) or type(revision) is not int:
            raise ValueError("Deleting memory requires its current revision.")
        with self.store._db() as db:
            db.execute("PRAGMA secure_delete=ON")
            deleted = db.execute(
                "DELETE FROM personal_memory WHERE id=? AND owner=? AND revision=?",
                (item_id, self.owner, revision),
            )
            if deleted.rowcount != 1:
                raise ValueError("Memory is unavailable or has changed. Reload it.")

    def _available(self, db: sqlite3.Connection, conversation_id: str) -> bool:
        return (
            self._enabled(db)
            and not db.execute(
                "SELECT 1 FROM temporary_memory_conversations WHERE conversation_id=?",
                (conversation_id,),
            ).fetchone()
        )

    def revisions_are_current(
        self, conversation_id: str, revisions: tuple[tuple[str, int], ...]
    ) -> bool:
        with self.store._db() as db:
            db.execute("BEGIN")
            if not self._available(db, conversation_id):
                return False
            return all(
                db.execute(
                    "SELECT 1 FROM personal_memory WHERE id=? AND owner=? AND revision=?",
                    (item_id, self.owner, revision),
                ).fetchone()
                is not None
                for item_id, revision in revisions
            )

    def recall(self, text: str, conversation_id: str) -> list[dict]:
        from nous_runtime.context.token_estimator import estimate_tokens

        words = _terms(text[:4_000])
        with self.store._db() as db:
            db.execute("BEGIN")
            if not self._available(db, conversation_id):
                return []
            items = self._items(db)
        ranked = []
        for item in items:
            matches = len(words & _terms(item["title"] + " " + item["content"]))
            if item["pinned"] or matches:
                ranked.append((item["pinned"], matches, item))
        ranked.sort(key=lambda record: (record[0], record[1]), reverse=True)
        result = []
        remaining = MAX_MEMORY_TOKENS
        for pinned, _, item in ranked:
            cost = estimate_tokens(item["title"] + " " + item["content"]) + 12
            if cost <= remaining:
                result.append({**item, "reason": "pinned" if pinned else "matched"})
                remaining -= cost
                if len(result) == MAX_RECALLED:
                    break
        return result
