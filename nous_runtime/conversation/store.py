"""SQLite-backed Conversation Runtime store."""

from __future__ import annotations

from contextlib import contextmanager
from collections.abc import Iterator

import hashlib
import json
import logging
import sqlite3
import time
from pathlib import Path
from typing import Any

from nous_runtime.conversation.models import (
    Citation,
    Conversation,
    ConversationMessage,
    utc_now,
)


EXPORT_SCHEMA = "nous.conversation.export"
EXPORT_VERSION = "2.0"
_log = logging.getLogger(__name__)


@contextmanager
def _sqlite_phase(phase: str):
    started = time.monotonic()
    try:
        yield
    finally:
        elapsed = time.monotonic() - started
        if elapsed >= 1.0:
            _log.warning(
                "Slow conversation SQLite phase: phase=%s elapsed_ms=%.3f",
                phase,
                elapsed * 1000,
            )


class ConversationStore:
    def __init__(
        self,
        root: str | Path = ".",
        *,
        active_window: int = 100,
        context_budget_chars: int = 32_000,
    ):
        self.root = Path(root).resolve()
        self.path = self.root / ".nous" / "conversations.db"
        self.active_window = max(1, active_window)
        self.context_budget_chars = max(1, context_budget_chars)
        from nous_runtime.security.private_files import validate_private_database_path

        validate_private_database_path(self.path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    @contextmanager
    def _db(self):
        connection = self._connect()
        try:
            yield connection
            with _sqlite_phase("commit"):
                connection.commit()
        except Exception:
            with _sqlite_phase("rollback"):
                connection.rollback()
            raise
        finally:
            with _sqlite_phase("close"):
                connection.close()

    def _connect(self) -> sqlite3.Connection:
        from nous_runtime.security.private_files import validate_private_database_path

        validate_private_database_path(self.path)
        connection = None
        try:
            with _sqlite_phase("connect"):
                connection = sqlite3.connect(self.path, timeout=30)
            with _sqlite_phase("configure"):
                connection.row_factory = sqlite3.Row
                checkpoint_option = getattr(
                    sqlite3, "SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE", None
                )
                if checkpoint_option is not None and hasattr(connection, "setconfig"):
                    connection.setconfig(checkpoint_option, True)
                connection.execute("PRAGMA journal_mode=WAL")
                connection.execute("PRAGMA foreign_keys=ON")
                connection.execute("PRAGMA busy_timeout=30000")
            return connection
        except Exception:
            if connection is not None:
                with _sqlite_phase("close"):
                    connection.close()
            raise

    def _initialize(self) -> None:
        with self._db() as connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS conversations (
                    conversation_id TEXT PRIMARY KEY,
                    workspace_id TEXT NOT NULL,
                    owner_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    summary TEXT NOT NULL DEFAULT '',
                    archived_count INTEGER NOT NULL DEFAULT 0,
                    deleted_at TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS messages (
                    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                    message_id TEXT NOT NULL UNIQUE,
                    conversation_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    event_id TEXT,
                    run_id TEXT NOT NULL DEFAULT '',
                    task_id TEXT NOT NULL DEFAULT '',
                    attachment_ids_json TEXT NOT NULL DEFAULT '[]',
                    citations_json TEXT NOT NULL DEFAULT '[]',
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    FOREIGN KEY(conversation_id) REFERENCES conversations(conversation_id) ON DELETE CASCADE,
                    UNIQUE(conversation_id, event_id)
                );
                CREATE INDEX IF NOT EXISTS idx_messages_conversation_sequence
                    ON messages(conversation_id, sequence);
                CREATE INDEX IF NOT EXISTS idx_messages_run_conversation
                    ON messages(run_id, conversation_id) WHERE run_id <> '';
                CREATE INDEX IF NOT EXISTS idx_conversations_workspace_owner
                    ON conversations(workspace_id, owner_id, updated_at);
                CREATE TABLE IF NOT EXISTS personal_memory_settings (
                    owner TEXT PRIMARY KEY,
                    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
                );
                CREATE TABLE IF NOT EXISTS personal_memory (
                    id TEXT PRIMARY KEY,
                    owner TEXT NOT NULL,
                    scope TEXT NOT NULL CHECK (scope IN ('personal', 'project')),
                    title TEXT NOT NULL,
                    normalized_title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
                    revision INTEGER NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(owner, scope, normalized_title)
                );
                CREATE TABLE IF NOT EXISTS chat_turns (
                    request_id TEXT PRIMARY KEY,
                    request_digest TEXT NOT NULL,
                    conversation_id TEXT NOT NULL,
                    intent TEXT NOT NULL,
                    assistant_message_id TEXT,
                    outcome_json TEXT
                );
                CREATE TABLE IF NOT EXISTS temporary_memory_conversations (
                    conversation_id TEXT PRIMARY KEY REFERENCES conversations(conversation_id) ON DELETE CASCADE
                );
                """
            )

    def create(
        self,
        workspace_id: str,
        owner_id: str,
        *,
        title: str = "",
        conversation_id: str = "",
    ) -> Conversation:
        conversation = Conversation(
            workspace_id=workspace_id,
            owner_id=owner_id,
            title=title,
            **({"conversation_id": conversation_id} if conversation_id else {}),
        )
        if not workspace_id or not owner_id:
            raise ValueError("workspace_id and owner_id are required")
        with self._db() as connection:
            self._insert_conversation(connection, conversation)
        return conversation

    @staticmethod
    def _insert_conversation(connection, conversation):
        connection.execute(
            "INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                conversation.conversation_id,
                conversation.workspace_id,
                conversation.owner_id,
                conversation.title,
                conversation.created_at,
                conversation.updated_at,
                "",
                0,
                "",
            ),
        )

    def get(
        self,
        conversation_id: str,
        *,
        workspace_id: str = "",
        owner_id: str = "",
        include_deleted: bool = False,
    ) -> Conversation | None:
        clauses = ["conversation_id = ?"]
        values: list[Any] = [conversation_id]
        if workspace_id:
            clauses.append("workspace_id = ?")
            values.append(workspace_id)
        if owner_id:
            clauses.append("owner_id = ?")
            values.append(owner_id)
        if not include_deleted:
            clauses.append("deleted_at = ''")
        with self._db() as connection:
            row = connection.execute(
                "SELECT * FROM conversations WHERE " + " AND ".join(clauses), values
            ).fetchone()
        return self._conversation(row) if row else None

    def list(
        self,
        *,
        workspace_id: str = "",
        owner_id: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> list[Conversation]:
        clauses = ["deleted_at = ''"]
        values: list[Any] = []
        if workspace_id:
            clauses.append("workspace_id = ?")
            values.append(workspace_id)
        if owner_id:
            clauses.append("owner_id = ?")
            values.append(owner_id)
        values.extend([max(1, min(limit, 500)), max(0, offset)])
        with self._db() as connection:
            rows = connection.execute(
                "SELECT * FROM conversations WHERE "
                + " AND ".join(clauses)
                + " ORDER BY updated_at DESC LIMIT ? OFFSET ?",
                values,
            ).fetchall()
        return [self._conversation(row) for row in rows]

    def append(self, message: ConversationMessage) -> ConversationMessage:
        with self._db() as connection:
            connection.execute("BEGIN IMMEDIATE")
            return self._append_locked(connection, message)

    def _append_locked(self, connection, message):
        conversation = connection.execute(
            "SELECT deleted_at FROM conversations WHERE conversation_id = ?",
            (message.conversation_id,),
        ).fetchone()
        if conversation is None or conversation["deleted_at"]:
            raise KeyError(f"conversation is unavailable: {message.conversation_id}")
        if message.event_id:
            existing = connection.execute(
                "SELECT * FROM messages WHERE conversation_id = ? AND event_id = ?",
                (message.conversation_id, message.event_id),
            ).fetchone()
            if existing:
                return self._message(existing)
        connection.execute(
            """INSERT INTO messages (
                message_id, conversation_id, role, content, created_at, event_id,
                run_id, task_id, attachment_ids_json, citations_json, metadata_json
            ) VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, ?)""",
            (
                message.message_id,
                message.conversation_id,
                message.role,
                message.content,
                message.created_at,
                message.event_id,
                message.run_id,
                message.task_id,
                json.dumps(message.attachment_ids),
                json.dumps(
                    [item.to_dict() for item in message.citations],
                    ensure_ascii=False,
                ),
                json.dumps(message.metadata, ensure_ascii=False),
            ),
        )
        now = utc_now()
        connection.execute(
            "UPDATE conversations SET updated_at = ? WHERE conversation_id = ?",
            (now, message.conversation_id),
        )
        count = int(
            connection.execute(
                "SELECT COUNT(*) FROM messages WHERE conversation_id = ?",
                (message.conversation_id,),
            ).fetchone()[0]
        )
        archived = max(0, count - self.active_window)
        if archived:
            summary = self._summarize_locked(
                connection, message.conversation_id, archived
            )
            connection.execute(
                "UPDATE conversations SET summary = ?, archived_count = ? WHERE conversation_id = ?",
                (summary, archived, message.conversation_id),
            )
        return message

    def history(
        self,
        conversation_id: str,
        *,
        limit: int = 50,
        offset: int = 0,
        newest_first: bool = False,
    ) -> list[ConversationMessage]:
        direction = "DESC" if newest_first else "ASC"
        with self._db() as connection:
            rows = connection.execute(
                f"SELECT * FROM messages WHERE conversation_id = ? ORDER BY sequence {direction} LIMIT ? OFFSET ?",
                (conversation_id, max(1, min(limit, 1000)), max(0, offset)),
            ).fetchall()
        return [self._message(row) for row in rows]

    def list_summaries(
        self, *, workspace_id: str, owner_id: str, limit: int, offset: int
    ) -> tuple[list[dict[str, Any]], int]:
        """Page one owner's metadata without reading message bodies."""
        with self._db() as connection:
            connection.execute("BEGIN")
            scope = (workspace_id, owner_id)
            total = connection.execute(
                """SELECT COUNT(*) FROM conversations
                   WHERE workspace_id = ? AND owner_id = ? AND deleted_at = ''""",
                scope,
            ).fetchone()[0]
            rows = connection.execute(
                """SELECT c.*, (SELECT COUNT(*) FROM messages m
                            WHERE m.conversation_id = c.conversation_id) AS message_count,
                          (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.conversation_id
                            ORDER BY m.sequence DESC LIMIT 1) AS last_message_at
                   FROM conversations c
                   WHERE c.workspace_id = ? AND c.owner_id = ? AND c.deleted_at = ''
                   ORDER BY c.updated_at DESC, c.conversation_id LIMIT ? OFFSET ?""",
                (*scope, max(1, min(limit, 500)), max(0, min(offset, 2**63 - 1))),
            ).fetchall()
            return [dict(row) for row in rows], total

    def history_page(
        self,
        conversation_id: str,
        *,
        workspace_id: str,
        owner_id: str,
        limit: int = 1000,
        before_sequence: int | None = None,
    ) -> tuple[dict[str, Any], list[ConversationMessage], int | None] | None:
        """Read the latest visible messages and page older messages by sequence."""
        limit = max(1, min(limit, 1000))
        with self._db() as connection:
            connection.execute("BEGIN")
            row = connection.execute(
                """SELECT c.*, (SELECT COUNT(*) FROM messages m
                            WHERE m.conversation_id = c.conversation_id) AS message_count,
                          (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.conversation_id
                            ORDER BY m.sequence DESC LIMIT 1) AS last_message_at,
                          EXISTS(SELECT 1 FROM temporary_memory_conversations t
                            WHERE t.conversation_id = c.conversation_id) AS temporary_memory
                   FROM conversations c WHERE c.conversation_id = ? AND c.workspace_id = ?
                     AND c.owner_id = ? AND c.deleted_at = ''""",
                (conversation_id, workspace_id, owner_id),
            ).fetchone()
            if row is None:
                return None
            cursor_clause = " AND sequence < ?" if before_sequence is not None else ""
            cursor_values = (before_sequence,) if before_sequence is not None else ()
            messages = connection.execute(
                "SELECT * FROM messages WHERE conversation_id = ?"
                + cursor_clause
                + " ORDER BY sequence DESC LIMIT ?",
                (conversation_id, *cursor_values, limit + 1),
            ).fetchall()
            next_before = (
                messages[limit - 1]["sequence"] if len(messages) > limit else None
            )
            return (
                dict(row),
                [self._message(item) for item in reversed(messages[:limit])],
                next_before,
            )

    def linked_run_visibility(
        self, run_ids: list[str], *, workspace_id: str, owner_id: str
    ) -> dict[str, bool]:
        """Resolve owner-bound runs, including older runs linked by their messages."""
        if not run_ids:
            return {}
        placeholders = ", ".join("?" for _ in run_ids)
        with self._db() as connection:
            rows = connection.execute(
                f"""WITH bindings AS (
                    SELECT request_id AS run_id, conversation_id FROM chat_turns
                    WHERE request_id IN ({placeholders})
                    UNION
                    SELECT run_id, conversation_id FROM messages
                    WHERE run_id IN ({placeholders})
                )
                SELECT b.run_id, MIN(CASE WHEN c.workspace_id = ? AND c.owner_id = ?
                    AND c.deleted_at = '' THEN 1 ELSE 0 END) AS visible
                FROM bindings b LEFT JOIN conversations c USING(conversation_id)
                GROUP BY b.run_id""",
                (*run_ids, *run_ids, workspace_id, owner_id),
            ).fetchall()
        return {row["run_id"]: bool(row["visible"]) for row in rows}

    def search_messages(
        self,
        query: str,
        *,
        conversation_id: str = "",
        workspace_id: str = "",
        owner_id: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> list[ConversationMessage]:
        """Search bounded conversation logs without exposing another store."""
        if not query.strip():
            return []
        clauses = ["instr(lower(m.content), lower(?)) > 0", "c.deleted_at = ''"]
        values: list[Any] = [query]
        if conversation_id:
            clauses.append("m.conversation_id = ?")
            values.append(conversation_id)
        if workspace_id:
            clauses.append("c.workspace_id = ?")
            values.append(workspace_id)
        if owner_id:
            clauses.append("c.owner_id = ?")
            values.append(owner_id)
        values.extend([max(1, min(limit, 500)), max(0, offset)])
        with self._db() as connection:
            rows = connection.execute(
                "SELECT m.* FROM messages m JOIN conversations c USING(conversation_id) WHERE "
                + " AND ".join(clauses)
                + " ORDER BY m.sequence DESC LIMIT ? OFFSET ?",
                values,
            ).fetchall()
        return [self._message(row) for row in rows]

    def context_window(
        self, conversation_id: str, *, workspace_id: str = "", owner_id: str = ""
    ) -> dict[str, Any]:
        # One WAL read snapshot binds the excerpt and recent messages to the
        # same conversation revision, even while another request appends.
        with self._db() as connection:
            connection.execute("BEGIN")
            query = "SELECT * FROM conversations WHERE conversation_id = ? AND deleted_at = ''"
            values = [conversation_id]
            if workspace_id:
                query += " AND workspace_id = ?"
                values.append(workspace_id)
            if owner_id:
                query += " AND owner_id = ?"
                values.append(owner_id)
            row = connection.execute(query, values).fetchone()
            if row is None:
                raise KeyError(conversation_id)
            conversation = self._conversation(row)
            rows = connection.execute(
                "SELECT * FROM messages WHERE conversation_id = ? ORDER BY sequence DESC LIMIT ?",
                (conversation_id, max(1, min(self.active_window, 500))),
            ).fetchall()
            messages = [self._message(item) for item in reversed(rows)]
        selected: list[ConversationMessage] = []
        used = 0
        for message in reversed(messages):
            if selected and used + len(message.content) > self.context_budget_chars:
                break
            selected.append(message)
            used += len(message.content)
        selected.reverse()
        # Keep the latest intent whole. Historical excerpts are optional input,
        # not a semantic memory or a substitute for the original stored messages.
        remaining = max(0, self.context_budget_chars - used)
        summary = conversation.summary[-remaining:] if remaining else ""
        used += len(summary)
        return {
            "summary": summary,
            "messages": [item.to_dict() for item in selected],
            "used_chars": used,
            "budget_chars": self.context_budget_chars,
            "selection": {
                "schema_version": 1,
                "summary_kind": "historical_excerpt",
                "summary_characters_total": len(conversation.summary),
                "summary_characters_included": len(summary),
                "omitted_recent_messages": len(messages) - len(selected),
                "budget_exceeded": used > self.context_budget_chars,
                "latest_message_preserved": True,
            },
        }

    def claim_chat_turn(
        self,
        request_id,
        digest,
        conversation,
        message,
        intent,
        *,
        temporary_memory,
        creating,
        original_run=None,
    ):
        with self._db() as connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = self._chat_turn_row(connection, request_id)
            if existing is not None:
                if (
                    existing["owner_id"] != conversation.owner_id
                    or existing["workspace_id"] != conversation.workspace_id
                    or existing["deleted_at"] != ""
                    or existing["request_digest"] != digest
                ):
                    raise ValueError(
                        "Original chat request is unavailable or has different inputs."
                    )
                return self._chat_turn_outcome(existing)
            if original_run is not None and original_run(request_id) is not None:
                raise ValueError(
                    "Original chat request is unavailable or has different inputs."
                )
            stored = connection.execute(
                "SELECT owner_id, workspace_id, deleted_at FROM conversations "
                "WHERE conversation_id = ?",
                (conversation.conversation_id,),
            ).fetchone()
            if stored is None:
                if not creating:
                    raise PermissionError("Conversation is unavailable in this scope.")
                self._insert_conversation(connection, conversation)
            elif (
                stored["owner_id"] != conversation.owner_id
                or stored["workspace_id"] != conversation.workspace_id
                or stored["deleted_at"]
            ):
                raise PermissionError("Conversation is unavailable in this scope.")
            connection.execute(
                "INSERT INTO chat_turns (request_id, request_digest, conversation_id, intent) "
                "VALUES (?, ?, ?, ?)",
                (request_id, digest, conversation.conversation_id, intent),
            )
            if temporary_memory:
                connection.execute(
                    "INSERT OR IGNORE INTO temporary_memory_conversations VALUES (?)",
                    (conversation.conversation_id,),
                )
            self._append_locked(connection, message)
        return None

    def get_chat_turn(self, request_id, *, owner_id, workspace_id):
        with self._db() as connection:
            row = self._chat_turn_row(connection, request_id)
        if (
            row is None
            or row["owner_id"] != owner_id
            or row["workspace_id"] != workspace_id
            or row["deleted_at"] != ""
        ):
            return None
        return self._chat_turn_outcome(row)

    @staticmethod
    def _chat_turn_row(connection, request_id):
        return connection.execute(
            """SELECT t.*, c.owner_id, c.workspace_id, c.deleted_at, m.content
               FROM chat_turns t LEFT JOIN conversations c USING (conversation_id)
               LEFT JOIN messages m ON m.message_id = t.assistant_message_id
               WHERE t.request_id = ?""",
            (request_id,),
        ).fetchone()

    @staticmethod
    def _chat_turn_outcome(row):
        outcome = json.loads(row["outcome_json"]) if row["outcome_json"] else None
        return {
            "conversation_id": row["conversation_id"],
            "intent": row["intent"],
            "status": "pending",
            "message": "The original request has no confirmed outcome yet.",
            **(outcome or {}),
            **({"message": row["content"]} if outcome is not None else {}),
            "run_id": row["request_id"],
        }

    def complete_chat_turn(self, request_id, message, outcome):
        with self._db() as connection:
            connection.execute("BEGIN IMMEDIATE")
            cursor = connection.execute(
                "UPDATE chat_turns SET assistant_message_id = ?, outcome_json = ? "
                "WHERE request_id = ? AND conversation_id = ? AND outcome_json IS NULL",
                (
                    message.message_id,
                    json.dumps(outcome, ensure_ascii=False),
                    request_id,
                    message.conversation_id,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError(
                    "Original chat request is unavailable or already completed."
                )
            self._append_locked(connection, message)

    def disable_conversation_memory(self, conversation_id: str) -> None:
        with self._db() as connection:
            connection.execute(
                "INSERT OR IGNORE INTO temporary_memory_conversations VALUES (?)",
                (conversation_id,),
            )

    def conversation_memory_disabled(self, conversation_id: str) -> bool:
        with self._db() as connection:
            return (
                connection.execute(
                    "SELECT 1 FROM temporary_memory_conversations WHERE conversation_id = ?",
                    (conversation_id,),
                ).fetchone()
                is not None
            )

    def iter_messages(
        self,
        conversation_id: str,
        *,
        page_size: int = 500,
        last_sequence: int | None = None,
        cancel: Any = None,
    ) -> Iterator[ConversationMessage]:
        """Iterate a stable message snapshot using bounded keyset pages."""
        page_size = max(1, min(int(page_size), 1000))
        if last_sequence is None:
            _, last_sequence = self._export_bounds(conversation_id)
        cursor = 0
        while cursor < last_sequence and not self._cancelled(cancel):
            with self._db() as connection:
                rows = connection.execute(
                    """SELECT * FROM messages
                       WHERE conversation_id = ? AND sequence > ? AND sequence <= ?
                       ORDER BY sequence ASC LIMIT ?""",
                    (conversation_id, cursor, last_sequence, page_size),
                ).fetchall()
            if not rows:
                return
            for row in rows:
                if self._cancelled(cancel):
                    return
                cursor = int(row["sequence"])
                yield self._message(row)

    def iter_export(
        self, conversation_id: str, *, page_size: int = 500, cancel: Any = None
    ) -> Iterator[dict[str, Any]]:
        """Yield a versioned export envelope, messages, and integrity summary."""
        conversation = self.get(conversation_id, include_deleted=True)
        if conversation is None:
            raise KeyError(conversation_id)
        expected_count, last_sequence = self._export_bounds(conversation_id)
        yield {
            "type": "metadata",
            "schema": EXPORT_SCHEMA,
            "version": EXPORT_VERSION,
            "generated_at": utc_now(),
            "conversation": conversation.to_dict(),
            "snapshot": {
                "message_count": expected_count,
                "last_sequence": last_sequence,
            },
        }
        digest = hashlib.sha256()
        exported_count = 0
        first_message_id = ""
        last_message_id = ""
        for message in self.iter_messages(
            conversation_id,
            page_size=page_size,
            last_sequence=last_sequence,
            cancel=cancel,
        ):
            payload = message.to_dict()
            canonical = json.dumps(
                payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            ).encode("utf-8")
            digest.update(canonical)
            digest.update(b"\n")
            exported_count += 1
            first_message_id = first_message_id or message.message_id
            last_message_id = message.message_id
            yield {"type": "message", "message": payload}
        cancelled = self._cancelled(cancel)
        yield {
            "type": "summary",
            "message_count": exported_count,
            "expected_message_count": expected_count,
            "first_message_id": first_message_id,
            "last_message_id": last_message_id,
            "content_sha256": digest.hexdigest(),
            "complete": not cancelled and exported_count == expected_count,
            "cancelled": cancelled,
        }

    def stream_export(
        self, conversation_id: str, *, page_size: int = 500, cancel: Any = None
    ) -> Iterator[str]:
        """Stream a bounded-memory JSON Lines export."""
        for record in self.iter_export(
            conversation_id, page_size=page_size, cancel=cancel
        ):
            yield (
                json.dumps(
                    record, ensure_ascii=False, sort_keys=True, separators=(",", ":")
                )
                + "\n"
            )

    def export(
        self, conversation_id: str, *, page_size: int = 500, cancel: Any = None
    ) -> dict[str, Any]:
        """Compatibility dictionary export without silent message truncation.

        Large callers should use ``stream_export`` to keep memory bounded.
        """
        metadata: dict[str, Any] | None = None
        summary: dict[str, Any] | None = None
        messages: list[dict[str, Any]] = []
        for record in self.iter_export(
            conversation_id, page_size=page_size, cancel=cancel
        ):
            record_type = record["type"]
            if record_type == "metadata":
                metadata = record
            elif record_type == "message":
                messages.append(dict(record["message"]))
            else:
                summary = record
        if metadata is None or summary is None:
            raise RuntimeError(
                "conversation export did not produce a complete envelope"
            )
        return {
            "schema_version": EXPORT_VERSION,
            "export": {
                key: value
                for key, value in metadata.items()
                if key not in {"type", "conversation"}
            },
            "conversation": metadata["conversation"],
            "messages": messages,
            "integrity": {
                key: value for key, value in summary.items() if key != "type"
            },
        }

    def _export_bounds(self, conversation_id: str) -> tuple[int, int]:
        with self._db() as connection:
            row = connection.execute(
                "SELECT COUNT(*) AS message_count, COALESCE(MAX(sequence), 0) AS last_sequence FROM messages WHERE conversation_id = ?",
                (conversation_id,),
            ).fetchone()
        return int(row["message_count"]), int(row["last_sequence"])

    @staticmethod
    def _cancelled(cancel: Any) -> bool:
        if cancel is None:
            return False
        is_set = getattr(cancel, "is_set", None)
        return (
            bool(is_set())
            if callable(is_set)
            else bool(cancel())
            if callable(cancel)
            else bool(cancel)
        )

    def import_data(
        self, data: dict[str, Any], *, workspace_id: str, owner_id: str
    ) -> Conversation:
        source = dict(data.get("conversation") or {})
        conversation = self.create(
            workspace_id, owner_id, title=str(source.get("title") or "")
        )
        for item in data.get("messages") or []:
            citations = tuple(
                Citation(**entry) for entry in item.get("citations") or []
            )
            self.append(
                ConversationMessage(
                    conversation.conversation_id,
                    str(item["role"]),
                    str(item["content"]),
                    event_id=str(item.get("event_id") or ""),
                    run_id=str(item.get("run_id") or ""),
                    task_id=str(item.get("task_id") or ""),
                    attachment_ids=tuple(item.get("attachment_ids") or ()),
                    citations=citations,
                    metadata=dict(item.get("metadata") or {}),
                )
            )
        return conversation

    def delete(self, conversation_id: str, *, hard: bool = False) -> bool:
        with self._db() as connection:
            if hard:
                cursor = connection.execute(
                    "DELETE FROM conversations WHERE conversation_id = ?",
                    (conversation_id,),
                )
            else:
                cursor = connection.execute(
                    "UPDATE conversations SET deleted_at = ? WHERE conversation_id = ? AND deleted_at = ''",
                    (utc_now(), conversation_id),
                )
        return cursor.rowcount == 1

    def _summarize_locked(
        self, connection: sqlite3.Connection, conversation_id: str, archived: int
    ) -> str:
        if archived <= 0:
            return ""
        # Find the archive boundary using the covering sequence index, then
        # materialize only enough newest archived text for the existing excerpt.
        # Keep the exact original suffix; this is not a semantic summary.
        boundary = connection.execute(
            "SELECT sequence FROM messages WHERE conversation_id = ? "
            "ORDER BY sequence ASC LIMIT 1 OFFSET ?",
            (conversation_id, archived - 1),
        ).fetchone()
        if boundary is None:
            return ""
        cursor = connection.execute(
            "SELECT role, content "
            "FROM messages WHERE conversation_id = ? AND sequence <= ? "
            "ORDER BY sequence DESC",
            (conversation_id, boundary["sequence"]),
        )
        parts: list[str] = []
        characters = 0
        try:
            for row in cursor:
                # Slice in Python: SQLite text substr stops at embedded NULs.
                excerpt = f"{row['role']}: {row['content']}"[-8_000:]
                characters += len(excerpt) + bool(parts)
                parts.append(excerpt)
                if characters >= 8_000:
                    break
        finally:
            cursor.close()
        return "\n".join(reversed(parts))[-8_000:]

    @staticmethod
    def _conversation(row: sqlite3.Row) -> Conversation:
        return Conversation(**dict(row))

    @staticmethod
    def _message(row: sqlite3.Row) -> ConversationMessage:
        return ConversationMessage(
            conversation_id=row["conversation_id"],
            role=row["role"],
            content=row["content"],
            message_id=row["message_id"],
            created_at=row["created_at"],
            event_id=row["event_id"] or "",
            run_id=row["run_id"],
            task_id=row["task_id"],
            attachment_ids=tuple(json.loads(row["attachment_ids_json"])),
            citations=tuple(
                Citation(**item) for item in json.loads(row["citations_json"])
            ),
            metadata=dict(json.loads(row["metadata_json"])),
        )
