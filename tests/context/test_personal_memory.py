from types import SimpleNamespace

import pytest

from nous_runtime.api.routes import route_server
from nous_runtime.chat import ChatRequest, ChatRuntime
from nous_runtime.conversation.personal_memory import PersonalMemory
from nous_runtime.conversation.store import ConversationStore
from nous_runtime.events import EventStream
from nous_runtime.governance.contracts import AuthorizationContext
from nous_runtime.model_runtime.bridges import GatewayChatHandler
from nous_runtime.model_runtime.facade import GatewayResponse

ENTRY = {
    "scope": "personal",
    "title": "Reply locale",
    "content": "Reply in Chinese.",
    "pinned": True,
}


def owner(subject="primary"):
    return AuthorizationContext(
        subject_type="service",
        subject_id=subject,
        authn_method="api_bearer_token",
        authn_confidence=0.9,
        session_locality="local",
    )


def test_memory_api_persists_owner_revision_and_local_opt_in(tmp_path, monkeypatch):
    monkeypatch.setenv("NOUS_API_TOKEN", "fake-memory-test-token")
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    monkeypatch.setenv("NOUS_API_SUBJECT", "primary")
    auth = {"token": "fake-memory-test-token", "loopback": True}

    def request(body=None, request_auth=auth):
        return route_server(
            "POST" if body else "GET", "/api/v1/memory", body=body, auth=request_auth
        )

    assert request()["data"] == {"enabled": False, "items": []}
    assert request(request_auth={"token": auth["token"]})["ok"] is False
    assert request(request_auth={})["ok"] is False
    assert (
        request({"action": "suggest", "text": "记住：用中文回复。"})["data"][
            "suggestion"
        ]["content"]
        == "用中文回复。"
    )
    assert request()["data"]["items"] == []
    assert request({"action": "save", **ENTRY, "owner": "forged"})["ok"] is False
    assert (
        request({"action": "save", **ENTRY, "content": "my password is fake"})["ok"]
        is False
    )
    created = request({"action": "save", **ENTRY})["data"]["items"][0]
    assert request({"action": "save", **ENTRY})["ok"] is False
    assert request({"action": "enabled", "enabled": True})["data"]["enabled"] is True
    updated = request(
        {
            "action": "save",
            **ENTRY,
            "id": created["id"],
            "revision": 1,
            "content": "Reply in English.",
        }
    )["data"]["items"][0]
    assert updated["revision"] == 2
    assert (
        request({"action": "delete", "id": created["id"], "revision": 1})["ok"] is False
    )
    monkeypatch.setenv("NOUS_API_SUBJECT", "another")
    assert request()["data"]["items"] == []
    assert (
        request({"action": "delete", "id": updated["id"], "revision": 2})["ok"] is False
    )
    monkeypatch.setenv("NOUS_API_SUBJECT", "primary")
    assert (
        request({"action": "delete", "id": updated["id"], "revision": 2})["data"][
            "items"
        ]
        == []
    )


def test_chat_remember_prompt_requires_review_without_calling_model(tmp_path):
    runtime = ChatRuntime(str(tmp_path), orchestrator=object())
    text = "Remember: Prefer small test fixtures."

    request = ChatRequest(text, "default", "primary")
    response = runtime.send(request, authenticated_context=owner())
    assert response.status == "memory_suggestion"
    assert not response.conversation_id
    assert response.data["memory_suggestion"]["content"] == text.split(": ", 1)[1]
    assert not PersonalMemory(runtime.conversations, "primary").snapshot()["items"]
    with pytest.raises(PermissionError, match="local Runtime"):
        runtime.send(request, authenticated_context=owner("other"))
    with pytest.raises(ValueError, match="disabled for this conversation"):
        runtime.send(
            ChatRequest(text, "default", "primary", temporary_memory=True),
            authenticated_context=owner(),
        )


def test_recall_reaches_gateway_across_conversations_and_stays_out_of_events(tmp_path):
    store = ConversationStore(tmp_path)
    memory = PersonalMemory(store, "primary")
    memory.set_enabled(True)
    memory.save(ENTRY)
    memory.save(
        {
            **ENTRY,
            "scope": "project",
            "pinned": False,
            "title": "pytest",
            "content": "Use a single worker for the fixture.",
        }
    )

    class Facade:
        def try_invoke_sync(self, request):
            self.request = request
            return GatewayResponse(
                request_id="fake-reply",
                model_id=request.preferred_models[0],
                content="Fixture answer.",
            )

    facade = Facade()
    stream = EventStream(str(tmp_path))
    ordinary = store.create("default", "primary").conversation_id
    restored = ConversationStore(tmp_path)
    handler = GatewayChatHandler(facade, memory_store=restored)

    def invoke(run, session, model, context):
        result = handler(
            SimpleNamespace(
                request_id=run,
                user_input="Review pytest",
                session=session,
                authenticated_context=context,
                constraints={"model_id": model, "agent_mode": "chat"},
            ),
            {"event_stream": stream},
        )
        assert result["ok"]
        return str(facade.request.messages)

    assert "Reply in Chinese." in invoke("memory-1", ordinary, "fixture/first", owner())
    second = restored.create("default", "primary").conversation_id
    messages = invoke("memory-2", second, "fixture/second", owner())
    assert "Reply in Chinese." in messages and "Use a single worker" in messages
    events = stream.load_events("memory-2")
    assert "Reply in Chinese." not in str(events)
    manifest = next(
        event.payload["input_manifest"]
        for event in events
        if event.event_type == "model.invocation.started"
    )
    source = next(
        item["source"]
        for item in manifest["messages"]
        if item["source"]["kind"] == "saved_memory"
    )
    assert {item["reason"] for item in source["items"]} == {"pinned", "matched"}
    assert "Reply in Chinese." not in invoke(
        "memory-3", second, "fixture/second", owner("another")
    )
    restored.disable_conversation_memory(second)
    assert "Reply in Chinese." not in invoke(
        "memory-4", second, "fixture/second", owner()
    )
    memory.set_enabled(False)
    assert "Reply in Chinese." not in invoke(
        "memory-5", ordinary, "fixture/second", owner()
    )
    memory.set_enabled(True)
    item = next(
        item for item in memory.snapshot()["items"] if item["scope"] == "personal"
    )
    memory.delete(item["id"], item["revision"])
    assert "Reply in Chinese." not in invoke(
        "memory-6", ordinary, "fixture/second", owner()
    )


def test_temporary_choice_remains_durable_when_client_omits_it_after_restart(tmp_path):
    class Orchestrator:
        def run(self, request):
            return SimpleNamespace(
                message="Fixture reply",
                result={},
                status="ok",
                trace_id="fixture-trace",
                to_dict=dict,
            )

    chat = ChatRuntime(str(tmp_path), orchestrator=Orchestrator())
    first = chat.send(ChatRequest("First", "default", "primary", temporary_memory=True))
    reopened = ChatRuntime(str(tmp_path), orchestrator=Orchestrator())
    reopened.send(
        ChatRequest(
            "Second", "default", "primary", conversation_id=first.conversation_id
        )
    )
    assert reopened.conversations.conversation_memory_disabled(first.conversation_id)
