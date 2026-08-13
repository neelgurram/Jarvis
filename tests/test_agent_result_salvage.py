"""Finished work must never be thrown away because the narrator died.

Observed live: "simulate someone falling off a two story building" ran
simulate_impact successfully, then every language tier went down while writing
the sentence — and the user was told "My local reasoning model appears to be
offline, sir." The numbers existed. They were discarded in favour of an apology.

The tools are the part that can't be faked; if they ran, their output is the
answer and it gets read out verbatim.
"""
import json

from server.agent import _summarize_results


def _tool_msg(result):
    return {"role": "tool", "name": "simulate_impact",
            "content": {"result": result}}


IMPACT = {
    "ok": True, "event": "punch",
    "steps": ["Strike type: punch; target: jaw",
              "Kinetic energy  E = 1/2 m v^2  -> 160 J",
              "Peak force  ~ (pi/2) x average -> 3142-6283 N",
              "Rigid-body mechanics only — this does NOT predict injury."],
}


def test_finished_tool_results_are_read_out_when_the_narrator_dies():
    text = _summarize_results(
        [{"role": "user", "content": "punch"}, _tool_msg(IMPACT)],
        [{"tool": "simulate_impact", "ok": True}],
    )
    assert "160 J" in text and "3142-6283 N" in text
    assert "simulate_impact" in text


def test_it_says_the_models_are_down_rather_than_pretending():
    text = _summarize_results([_tool_msg(IMPACT)],
                              [{"tool": "simulate_impact", "ok": True}])
    assert "unreachable" in text.lower()


def test_the_caveat_survives_the_salvage():
    """A stripped-down answer must not quietly drop the honesty line."""
    text = _summarize_results([_tool_msg(IMPACT)],
                              [{"tool": "simulate_impact", "ok": True}])
    assert "injury" in text.lower()


def test_json_encoded_results_are_still_read():
    text = _summarize_results([_tool_msg(json.dumps(IMPACT))],
                              [{"tool": "simulate_impact", "ok": True}])
    assert "160 J" in text


def test_nothing_to_salvage_returns_empty_so_the_normal_apology_runs():
    assert _summarize_results([{"role": "user", "content": "hi"}], []) == ""
    assert _summarize_results([_tool_msg({"ok": True})], [{"tool": "x", "ok": True}]) == ""


def test_malformed_results_do_not_crash_the_salvage():
    msgs = [_tool_msg("not json at all"), _tool_msg(None), _tool_msg([1, 2, 3]),
            _tool_msg(IMPACT)]
    text = _summarize_results(msgs, [{"tool": "simulate_impact", "ok": True}])
    assert "160 J" in text


def test_duplicate_lines_are_not_repeated():
    msgs = [_tool_msg(IMPACT), _tool_msg(IMPACT)]
    text = _summarize_results(msgs, [{"tool": "simulate_impact", "ok": True}])
    assert text.count("160 J") == 1
