"""HTTP projections share canonical conversation scope."""

from nous_runtime.api.routes import route_server
from nous_runtime.conversation.models import ConversationMessage
from nous_runtime.conversation.store import ConversationStore


def test_read_search_and_append_require_the_same_conversation_owner(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    monkeypatch.setenv("NOUS_API_TOKEN", "fake-http-scope-token")
    auth = {"token": "fake-http-scope-token", "loopback": True}
    store = ConversationStore(tmp_path)
    first = store.create("default", "owner-a", title="Fixture marker quartz")
    second = store.create("default", "owner-b", title="Fixture marker mica")
    store.append(
        ConversationMessage(first.conversation_id, "user", "Fixture marker quartz")
    )
    store.append(
        ConversationMessage(second.conversation_id, "user", "Fixture marker mica")
    )

    monkeypatch.setenv("NOUS_API_SUBJECT", "owner-a")
    listing = route_server("GET", "/api/v1/conversations", auth=auth)
    assert [item["id"] for item in listing["data"]["conversations"]] == [
        first.conversation_id
    ]
    detail = route_server(
        "GET", f"/api/v1/conversations/{second.conversation_id}", auth=auth
    )
    assert detail["error"]["code"] == "NOUS_NOT_FOUND"
    search = route_server(
        "GET",
        "/api/v1/search",
        params={"q": "fixture marker", "scope": "conversation"},
        auth=auth,
    )
    assert search["ok"]
    assert {item["id"] for item in search["data"]["results"]} == {first.conversation_id}
    append = route_server(
        "POST",
        f"/api/v1/conversations/{second.conversation_id}/messages",
        body={"content": "Fixture", "role": "user"},
        auth=auth,
    )
    assert not append["ok"]
    assert len(store.history(second.conversation_id)) == 1


def test_conversation_lookup_returns_newest_window_and_stable_older_cursor(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("NOUS_WORKSPACE_ROOT", str(tmp_path))
    monkeypatch.setenv("NOUS_API_TOKEN", "fake-history-cursor-token")
    monkeypatch.setenv("NOUS_API_SUBJECT", "owner-a")
    auth = {"token": "fake-history-cursor-token", "loopback": True}
    store = ConversationStore(tmp_path)
    original = store.create("default", "owner-a")
    for n in range(5):
        store.append(
            ConversationMessage(original.conversation_id, "user", f"Message {n}")
        )
    path = f"/api/v1/conversations/{original.conversation_id}"

    newest = route_server("GET", path, params={"limit": 2}, auth=auth)["data"]
    assert [item["content"] for item in newest["messages"]] == [
        "Message 3",
        "Message 4",
    ]
    older = route_server(
        "GET",
        path,
        params={"limit": 2, "before_sequence": newest["next_before_sequence"]},
        auth=auth,
    )["data"]
    assert [item["content"] for item in older["messages"]] == ["Message 1", "Message 2"]
    assert newest["message_count"] == 5
