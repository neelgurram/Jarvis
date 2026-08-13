"""Memory review + forget.

observe() once froze ONE-TIME requests into PERMANENT instructions and injected
them into every reply. The extraction rule is tighter now, but the real safety
net is being able to SEE and DELETE what was stored — these pin that path.
"""
import asyncio
import tempfile
import uuid
from pathlib import Path

import pytest

from server import conversation
from server.event_bus import bus
from server.memory import Memory


@pytest.fixture
def mem(monkeypatch):
    """A throwaway store — never the user's real long-lived memory."""
    path = Path(tempfile.gettempdir()) / f"jarvis_memtest_{uuid.uuid4().hex}.db"
    store = Memory(path)
    monkeypatch.setattr(conversation, "memory", store)
    yield store
    try:
        path.unlink(missing_ok=True)
    except Exception:
        pass


def send(action, **kw):
    """Run one memory.command and return the facts the server published back."""
    out = []

    async def capture(topic, data):
        if topic == "memory.state" and isinstance((data or {}).get("facts"), list):
            out.append(data["facts"])

    unsub = bus.subscribe("memory.state", capture)
    try:
        asyncio.run(conversation.on_memory_command(
            "memory.command", {"action": action, **kw}))
    finally:
        unsub()
    return out[-1] if out else None


def test_list_returns_stored_facts(mem):
    mem.remember_fact("identity", "name", "Neel")
    facts = send("list")
    assert any(f["key"] == "name" and f["value"] == "Neel" for f in facts)


def test_forget_removes_exactly_one_fact(mem):
    mem.remember_fact("identity", "name", "Neel")
    mem.remember_fact("instruction", "tone", "speak only about glue")  # the poison
    facts = send("forget", kind="instruction", key="tone")
    keys = {f["key"] for f in facts}
    assert "tone" not in keys, "the poisoned instruction survived"
    assert "name" in keys, "forget must not take unrelated facts with it"


def test_forget_all_clears_everything(mem):
    for i in range(3):
        mem.remember_fact("instruction", f"k{i}", "bad")
    assert send("forget_all") == []


def test_unknown_action_changes_nothing(mem):
    mem.remember_fact("identity", "name", "Neel")
    send("do_something_weird")
    assert len(mem.get_facts()) == 1


def test_forget_needs_both_kind_and_key(mem):
    """A malformed command must not silently wipe a fact."""
    mem.remember_fact("identity", "name", "Neel")
    send("forget", kind="identity")   # no key
    send("forget", key="name")         # no kind
    assert len(mem.get_facts()) == 1


def test_no_memory_configured_is_a_clean_noop(monkeypatch):
    monkeypatch.setattr(conversation, "memory", None)
    assert send("list") is None  # nothing published, nothing raised
