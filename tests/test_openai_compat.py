"""Cross-provider history replay.

The agent loop stores assistant turns in Gemini's `parts` shape and replays
them verbatim. For a Groq/Cerebras turn to continue a conversation Gemini
started (and vice versa), the translation both ways must be lossless — a
dropped tool_call id here would silently break multi-step tool use.
"""
import json

from server.brains import openai_compat as oc


def test_gemini_parts_become_openai_tool_calls():
    history = [
        {"role": "user", "content": "show me a rocket"},
        {"role": "assistant", "content": "", "parts": [
            {"functionCall": {"id": "c1", "name": "hologram_load",
                              "args": {"object": "rocket"}}}]},
        {"role": "tool", "name": "hologram_load", "tool_call_id": "c1",
         "content": {"loaded": "rocket"}},
    ]
    out = oc._to_messages(history)

    assistant = next(m for m in out if m["role"] == "assistant")
    assert assistant["tool_calls"][0]["id"] == "c1"
    assert assistant["tool_calls"][0]["function"]["name"] == "hologram_load"
    # arguments must be a JSON *string* per the OpenAI wire format
    assert json.loads(assistant["tool_calls"][0]["function"]["arguments"]) == {
        "object": "rocket"}

    tool = next(m for m in out if m["role"] == "tool")
    assert tool["tool_call_id"] == "c1", "tool result must bind to its call id"


def test_system_and_user_messages_survive():
    out = oc._to_messages([
        {"role": "system", "content": "you are JARVIS"},
        {"role": "user", "content": "hello"},
    ])
    assert [m["role"] for m in out] == ["system", "user"]


def test_response_parse_yields_calls_and_replayable_parts():
    """The parsed usage['parts'] must be re-readable by _to_messages, so the
    next turn can go to a DIFFERENT provider."""
    payload = {
        "model": "llama-3.3-70b-versatile",
        "choices": [{
            "finish_reason": "tool_calls",
            "message": {"content": "", "tool_calls": [{
                "id": "call_abc", "type": "function",
                "function": {"name": "get_time", "arguments": "{}"}}]},
        }],
        "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7},
    }
    text, calls, usage = oc._parse(payload, "llama-3.3-70b-versatile", "groq")

    assert calls == [{"id": "call_abc", "name": "get_time", "args": {}}]
    assert usage["provider"] == "groq"
    assert usage["total_tokens"] == 7

    # round-trip: feed our own parts back in and get the same call out
    replay = oc._to_messages([
        {"role": "user", "content": "what time is it"},
        {"role": "assistant", "content": text, "parts": usage["parts"]},
    ])
    assistant = next(m for m in replay if m["role"] == "assistant")
    assert assistant["tool_calls"][0]["function"]["name"] == "get_time"


def test_malformed_arguments_do_not_crash():
    payload = {
        "choices": [{"message": {"content": "hi", "tool_calls": [{
            "id": "x", "function": {"name": "f", "arguments": "not json"}}]}}],
    }
    _text, calls, _usage = oc._parse(payload, "m", "groq")
    assert calls[0]["args"] == {}, "bad JSON args must degrade to {}, not raise"


def test_empty_answer_raises_so_router_falls_through():
    payload = {"choices": [{"message": {"content": ""}, "finish_reason": "stop"}]}
    try:
        oc._parse(payload, "m", "groq")
    except RuntimeError:
        return
    raise AssertionError("an empty answer must raise so the router tries the next tier")
