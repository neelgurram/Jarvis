"""The local floor: JARVIS must not get dumb when the cloud goes away.

Two failure modes this guards:

  * ONE local model was used. If it was missing, busy or corrupt, the answer
    came from the rule-based brain — "my local reasoning model appears to be
    offline" — even with three other perfectly good models installed.
  * Local models had NO tool support, so an offline host lost all 22 tools and
    could only talk ABOUT acting. Every installed qwen2.5/llama3.x supports
    Ollama's tools parameter, so that was a missing feature, not a limit.
"""
import pytest

from server.brains import ollama_client as oc
from server.llm_router import Router


# ------------------------------------------------------------------ ranking
def test_bigger_instruct_models_outrank_small_ones():
    order = sorted(["llama3.2:3b", "qwen2.5:14b-instruct", "qwen2.5:7b-instruct"],
                   key=Router._rank_local, reverse=True)
    assert order[0] == "qwen2.5:14b-instruct"
    assert order[-1] == "llama3.2:3b"


def test_instruct_tuned_beats_a_base_model_of_the_same_size():
    assert Router._rank_local("qwen2.5:7b-instruct") > Router._rank_local("qwen2.5:7b")


def test_coder_models_rank_last_for_general_reasoning():
    """A coder-tuned model is the wrong choice for 'how does a jet engine work'."""
    assert Router._rank_local("qwen2.5-coder:7b") < Router._rank_local("llama3.2:3b")


def test_an_unrecognised_name_still_ranks_without_crashing():
    Router._rank_local("some-exotic-model:latest")


# ------------------------------------------------- message translation
def test_tool_history_survives_the_trip_to_a_local_model():
    """A conversation that STARTED on Gemini must be continuable locally, or
    losing the cloud mid-task drops everything already done."""
    out = oc._to_ollama_messages([
        {"role": "system", "content": "you are JARVIS"},
        {"role": "user", "content": "simulate a punch"},
        {"role": "assistant", "content": "", "parts": [
            {"functionCall": {"id": "c1", "name": "simulate_impact",
                              "args": {"event": "punch"}}}]},
        {"role": "tool", "name": "simulate_impact", "tool_call_id": "c1",
         "content": {"peak_force_N": [3142, 6283]}},
    ])
    assistant = next(m for m in out if m["role"] == "assistant")
    assert assistant["tool_calls"][0]["function"]["name"] == "simulate_impact"
    assert assistant["tool_calls"][0]["function"]["arguments"] == {"event": "punch"}
    assert any(m["role"] == "tool" for m in out)


def test_plain_messages_pass_through_unharmed():
    out = oc._to_ollama_messages([
        {"role": "system", "content": "sys"},
        {"role": "user", "content": "hello"},
    ])
    assert [m["role"] for m in out] == ["system", "user"]


def test_assistant_without_tool_calls_has_no_tool_calls_key():
    out = oc._to_ollama_messages([{"role": "assistant", "content": "just talking"}])
    assert "tool_calls" not in out[0]


def test_malformed_history_entries_are_skipped_not_fatal():
    out = oc._to_ollama_messages([None, "nonsense", 42,
                                  {"role": "user", "content": "ok"}])
    assert out == [{"role": "user", "content": "ok"}]
