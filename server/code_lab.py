"""Code Lab — JARVIS writes, RUNS, and tests code (master plan: "developing code").

The pipeline for a ``code.request {query, language?, session?}``:

    1. chat.ack       — JARVIS acknowledges immediately (spoken)
    2. LLM WRITE      — router (deep) returns ONLY a fenced code block + one-line
                        summary of what it does
    3. RUN            — run_code() executes it SAFELY in a fresh temp dir with a
                        hard timeout, capturing stdout/stderr/exit
    4. ITERATE        — on error, feed stderr back to the model and retry (<= 2x)
    5. PUBLISH        — chat.reply (spoken summary) + code.result (panel) +
                        whiteboard.draw (final code + result)

Safety: OS-level network isolation isn't available here, so run_code() instead
(a) runs in a fresh temp dir, (b) enforces a hard kill-on-overrun timeout, and
(c) STATICALLY SCANS the code and FLAGS anything that imports os/subprocess/
socket/shutil/ctypes/sys.exit or writes files. Flagged code is never executed
silently — the engine routes it through server/safety.py require_confirmation
(exactly as the tool registry gates risky tools). run_code() itself returns
``flagged=True`` and refuses to run unless the caller passes allow_flagged=True.

Constructed in wiring.py as CodeLab(memory, router, bus). memory and router may
be absent; every path degrades gracefully and never raises out of a bus handler.
"""
from __future__ import annotations

import ast
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile

from . import persona
from .event_bus import bus as _bus

log = logging.getLogger("jarvis.code_lab")

# --- Safety scan ----------------------------------------------------------
# Imports that let code touch the OS, network, or filesystem outside its temp
# dir. Importing any of these flags the code for confirmation before it runs.
DANGEROUS_IMPORTS = {
    "os", "subprocess", "socket", "shutil", "ctypes", "sys",
    "requests", "urllib", "urllib2", "urllib3", "http", "httpx",
    "ftplib", "telnetlib", "smtplib", "pathlib", "pickle", "multiprocessing",
    "signal", "resource", "winreg", "webbrowser", "importlib",
}
# Names that, if imported, still get a pass because they're computational and
# common in legitimate answers. (kept explicit so the scan stays honest.)
_ALLOWED_EVEN_IF_FLAGGED: set[str] = set()

# Substrings that indicate a write/exec/delete attempt even without an import.
_DANGEROUS_CALLS = (
    "os.system", "os.remove", "os.rmdir", "os.unlink", "os.popen",
    "subprocess.", "shutil.rmtree", "shutil.move", "shutil.copy",
    "sys.exit", "__import__", "eval(", "exec(", "compile(",
    "socket.", "ctypes.", "open(",  # open( is checked more precisely below
)

MAX_CODE_CHARS = 20000
DEFAULT_TIMEOUT = 8


def _py_import_names(code: str) -> set[str]:
    """Top-level module names imported by the code, via AST when parseable."""
    names: set[str] = set()
    try:
        tree = ast.parse(code)
    except SyntaxError:
        # Can't parse — fall back to a coarse regex so we still catch obvious
        # dangerous imports in code that also has a syntax error.
        for m in re.finditer(r"^\s*(?:import|from)\s+([a-zA-Z_][\w.]*)", code, re.M):
            names.add(m.group(1).split(".")[0])
        return names
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                names.add(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                names.add(node.module.split(".")[0])
    return names


def _writes_files(code: str) -> bool:
    """True if the code opens a file for writing/appending or uses Path.write*."""
    # open(..., "w"/"a"/"x"/"+") — match the mode argument specifically so a
    # read-only open() (very common, harmless) doesn't trip the scan.
    for m in re.finditer(r"open\s*\([^)]*", code):
        seg = m.group(0)
        if re.search(r"""['"][rbtU]*[wax+][rbtU+]*['"]""", seg):
            return True
    if re.search(r"\.write_text\s*\(|\.write_bytes\s*\(|\.open\s*\([^)]*['\"][wax+]", code):
        return True
    return False


def scan_code(code: str, language: str = "python") -> dict:
    """Static safety scan. Returns {flagged: bool, reasons: [str]}.

    Honest and specific: each reason names exactly what tripped the flag.
    """
    reasons: list[str] = []
    code = code or ""
    if language == "python":
        imports = _py_import_names(code)
        bad = sorted((imports & DANGEROUS_IMPORTS) - _ALLOWED_EVEN_IF_FLAGGED)
        for name in bad:
            reasons.append(f"imports '{name}'")
        for token in _DANGEROUS_CALLS:
            if token == "open(":
                continue  # handled precisely by _writes_files
            if token in code:
                reasons.append(f"uses {token.rstrip('(')}")
        if _writes_files(code):
            reasons.append("opens a file for writing")
    else:  # node/js — coarser but still catches the obvious dangerous surface
        for token in (
            "require('fs')", 'require("fs")', "require('child_process')",
            'require("child_process")', "require('net')", 'require("net")',
            "require('os')", 'require("os")', "process.exit", "execSync",
            "writeFile", "unlink", "rmdir", "rmSync",
        ):
            if token in code:
                reasons.append(f"uses {token}")
    # de-dup, preserve order
    seen: set[str] = set()
    uniq = [r for r in reasons if not (r in seen or seen.add(r))]
    return {"flagged": bool(uniq), "reasons": uniq}


def run_code(
    code: str,
    language: str = "python",
    stdin: str = "",
    timeout: int = DEFAULT_TIMEOUT,
    allow_flagged: bool = False,
) -> dict:
    """Execute code SAFELY and return the outcome.

    Returns::

        {ok, stdout, stderr, exit_code, timed_out, flagged, reasons, language,
         unsupported?}

    Sandbox: a FRESH temp working directory (deleted after), a HARD timeout that
    kills the process on overrun, and a static safety scan. If the scan flags the
    code and allow_flagged is False, the code is NOT executed — ``flagged`` is
    True and the caller must obtain confirmation and re-call with allow_flagged.

    Synchronous by design so it can be called from anywhere, including
    accuracy.check_code. Python runs on the SAME interpreter (sys.executable).
    """
    language = (language or "python").strip().lower()
    if language in ("py", "python3"):
        language = "python"
    if language in ("js", "javascript"):
        language = "node"

    base = {
        "language": language,
        "ok": False,
        "stdout": "",
        "stderr": "",
        "exit_code": None,
        "timed_out": False,
        "flagged": False,
        "reasons": [],
    }

    code = code or ""
    if not code.strip():
        base["stderr"] = "no code provided"
        return base
    if len(code) > MAX_CODE_CHARS:
        base["stderr"] = f"code too long ({len(code)} chars > {MAX_CODE_CHARS})"
        return base

    if language not in ("python", "node"):
        base["unsupported"] = True
        base["stderr"] = f"unsupported language: {language}"
        return base
    if language == "node" and not shutil.which("node"):
        base["unsupported"] = True
        base["stderr"] = "node is not on PATH — JavaScript execution unavailable"
        return base

    scan = scan_code(code, language)
    if scan["flagged"] and not allow_flagged:
        base["flagged"] = True
        base["reasons"] = scan["reasons"]
        base["stderr"] = (
            "code flagged by safety scan (" + "; ".join(scan["reasons"]) + ") — "
            "confirmation required before it will run"
        )
        return base
    base["reasons"] = scan["reasons"]

    try:
        timeout = int(timeout)
    except (TypeError, ValueError):
        timeout = DEFAULT_TIMEOUT
    timeout = max(1, min(timeout, 30))

    workdir = tempfile.mkdtemp(prefix="jarvis_codelab_")
    try:
        if language == "python":
            src = os.path.join(workdir, "snippet.py")
            with open(src, "w", encoding="utf-8") as fh:
                fh.write(code)
            cmd = [sys.executable, "-I", src]
        else:  # node
            src = os.path.join(workdir, "snippet.js")
            with open(src, "w", encoding="utf-8") as fh:
                fh.write(code)
            cmd = ["node", src]

        # Minimal, non-inherited environment; cwd pinned to the throwaway dir.
        env = {
            "PATH": os.environ.get("PATH", ""),
            "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
            "PYTHONIOENCODING": "utf-8",
            "PYTHONDONTWRITEBYTECODE": "1",
        }
        try:
            proc = subprocess.run(
                cmd,
                input=stdin or "",
                capture_output=True,
                text=True,
                cwd=workdir,
                env=env,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as exc:
            base["timed_out"] = True
            out = exc.stdout or ""
            err = exc.stderr or ""
            base["stdout"] = out.decode() if isinstance(out, bytes) else out
            base["stderr"] = (
                (err.decode() if isinstance(err, bytes) else err)
                + f"\n[killed: exceeded {timeout}s timeout]"
            ).strip()
            return base

        base["stdout"] = proc.stdout or ""
        base["stderr"] = proc.stderr or ""
        base["exit_code"] = proc.returncode
        base["ok"] = proc.returncode == 0
        return base
    except Exception as exc:  # never raise out of the sandbox
        base["stderr"] = f"execution harness error: {exc}"
        return base
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


# --- LLM prompts ----------------------------------------------------------

WRITE_SYSTEM = (
    "You are the code-writing stage of JARVIS's Code Lab. Given a programming "
    "task, write correct, self-contained {LANG} code that solves it and PRINTS "
    "its result to standard output so it can be verified. Constraints: no network "
    "access, no reading or writing files, no shell/subprocess calls — pure "
    "computation only. Do not wrap the answer in a function that is never called; "
    "the program must actually run and print when executed.\n\n"
    "Output EXACTLY a single fenced code block and then, on one final line after "
    "it, 'WHAT: <one sentence describing what it does>'. Nothing else.\n"
    "Example:\n```{LANG}\nprint(sum(range(10)))\n```\nWHAT: sums 0..9 and prints 45."
)

FIX_SYSTEM = (
    "You are the debugging stage of JARVIS's Code Lab. Your previous {LANG} code "
    "failed when executed. You are given the code and the exact error output. "
    "Return a corrected version that runs cleanly and prints its result. Same "
    "constraints: no network, no file I/O, no subprocess. Output EXACTLY one fenced "
    "code block, then a final line 'WHAT: <one sentence>'. Nothing else."
)

_FENCE_RE = re.compile(r"```(?:[a-zA-Z0-9_+-]*)\n?(.*?)```", re.S)
_WHAT_RE = re.compile(r"WHAT:\s*(.+)\s*$", re.S)


def extract_code(raw: str, language: str = "python") -> tuple[str, str]:
    """Pull (code, what) out of the model's reply. Robust to missing fences."""
    raw = raw or ""
    m = _FENCE_RE.search(raw)
    if m:
        code = m.group(1).strip("\n")
    else:
        # No fence — treat the whole thing as code minus any WHAT: line.
        code = _WHAT_RE.sub("", raw).strip()
    what = ""
    wm = _WHAT_RE.search(raw)
    if wm:
        what = wm.group(1).strip().splitlines()[0].strip()
    return code, what


class CodeLab:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus or _bus
        try:
            self.bus.subscribe("code.request", self.on_request)
        except Exception:
            log.exception("code_lab failed to subscribe to code.request")
        try:
            self._register_tools()
        except Exception:
            log.exception("code_lab tool registration failed")

    # ------------------------------------------------------------------ bus in
    async def on_request(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        query = str(data.get("query", "")).strip()
        language = str(data.get("language", "python")).strip().lower() or "python"
        session = str(data.get("session", "default")) or "default"
        if not query:
            return
        try:
            await self.run(query, language, session)
        except Exception:
            log.exception("code_lab pipeline failed for query %r", query)
            await self._fail(query, "an internal fault in the code pipeline")

    # ------------------------------------------------------------------ pipeline
    async def run(self, query: str, language: str = "python", session: str = "default") -> dict:
        if language in ("py", "python3"):
            language = "python"
        if language in ("js", "javascript"):
            language = "node"
        if language not in ("python", "node"):
            language = "python"

        await self._publish("chat.ack", {"text": persona.acknowledgment(), "speak": True})

        # 1. write
        code, what = await self._write(query, language)
        if not code:
            await self._fail(query, "I could not produce runnable code for that request.")
            return {"query": query, "code": "", "ok": False, "iterations": 0}

        # 2. run + iterate on failure (up to 2 repairs = 3 total attempts)
        iterations = 0
        result = self._safe_run(query, code, language)
        while not result.get("ok") and iterations < 2 and not result.get("flagged"):
            iterations += 1
            new_code, new_what = await self._fix(query, code, result, language)
            if not new_code or new_code.strip() == code.strip():
                break
            code, what = new_code, (new_what or what)
            result = self._safe_run(query, code, language)

        explanation = what or "Code generated by JARVIS Code Lab."
        speak = self._spoken_summary(query, code, result, iterations, language)

        # 3. publish
        await self._publish(
            "chat.reply", {"text": speak, "speak": True, "tier": "code"}
        )
        await self._publish(
            "code.result",
            {
                "language": language,
                "code": code,
                "stdout": result.get("stdout", ""),
                "stderr": result.get("stderr", ""),
                "ok": bool(result.get("ok")),
                "iterations": iterations,
                "explanation": explanation,
                "flagged": bool(result.get("flagged")),
                "reasons": result.get("reasons", []),
                "timed_out": bool(result.get("timed_out")),
                "exit_code": result.get("exit_code"),
            },
        )
        await self._publish(
            "whiteboard.draw",
            {"ops": self._whiteboard_ops(query, code, result, explanation, language)},
        )

        if self.memory:
            try:
                self.memory.add_message("assistant", speak, session)
            except Exception:
                log.exception("code_lab: memory write failed")

        return {
            "query": query,
            "language": language,
            "code": code,
            "stdout": result.get("stdout", ""),
            "stderr": result.get("stderr", ""),
            "ok": bool(result.get("ok")),
            "iterations": iterations,
            "explanation": explanation,
            "flagged": bool(result.get("flagged")),
            "reasons": result.get("reasons", []),
        }

    # ------------------------------------------------------------------ run (safety-gated)
    def _safe_run(self, query: str, code: str, language: str) -> dict:
        """Run code; flagged code is returned unrun for the caller to confirm."""
        return run_code(code, language=language, timeout=DEFAULT_TIMEOUT)

    # ------------------------------------------------------------------ write
    async def _write(self, query: str, language: str) -> tuple[str, str]:
        raw = ""
        if self.router:
            system = WRITE_SYSTEM.replace("{LANG}", language)
            messages = [
                {"role": "system", "content": system},
                {"role": "user", "content": query},
            ]
            try:
                result = await self.router.generate(messages, path="deep")
                raw = result[0] if isinstance(result, (tuple, list)) and result else str(result)
            except Exception:
                log.exception("code_lab: write generation failed")
                raw = ""
        return extract_code(raw, language)

    async def _fix(self, query: str, code: str, result: dict, language: str) -> tuple[str, str]:
        if not self.router:
            return "", ""
        err = (result.get("stderr") or "").strip()[:1500] or "no output / wrong result"
        system = FIX_SYSTEM.replace("{LANG}", language)
        user = (
            f"Task: {query}\n\nCurrent {language} code:\n```{language}\n{code}\n```\n\n"
            f"Error / failure output:\n{err}\n\nReturn the corrected code."
        )
        messages = [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ]
        try:
            out = await self.router.generate(messages, path="deep")
            raw = out[0] if isinstance(out, (tuple, list)) and out else str(out)
        except Exception:
            log.exception("code_lab: fix generation failed")
            return "", ""
        return extract_code(raw, language)

    # ------------------------------------------------------------------ summary
    @staticmethod
    def _spoken_summary(query, code, result, iterations, language) -> str:
        if result.get("flagged"):
            reasons = ", ".join(result.get("reasons", [])) or "an unsafe operation"
            return (
                f"I wrote the {language} code, sir, but it {reasons}. "
                "I've held it for your confirmation before running."
            )
        if result.get("timed_out"):
            return (
                "The code compiled but exceeded its time limit and was stopped, sir. "
                "It may contain an unbounded loop."
            )
        out = (result.get("stdout") or "").strip()
        first = out.splitlines()[0][:120] if out else ""
        if result.get("ok"):
            fixed = f" after {iterations} self-repair{'s' if iterations != 1 else ''}" if iterations else ""
            tail = f" It printed: {first}" if first else ""
            return f"Done, sir. The {language} code ran cleanly{fixed}.{tail}"
        err = (result.get("stderr") or "").strip().splitlines()
        why = err[-1][:120] if err else "an unspecified error"
        return f"The code did not run cleanly, sir, even after {iterations} repair attempts. Last error: {why}"

    # ------------------------------------------------------------------ whiteboard
    @staticmethod
    def _whiteboard_ops(query, code, result, explanation, language) -> list[dict]:
        ops: list[dict] = [{"op": "clear"}, {"op": "title", "text": "CODE LAB"}]
        ops.append({"op": "section", "x": 6, "y": 9, "text": "TASK"})
        ops.append({"op": "text", "x": 6, "y": 13, "text": query[:180], "size": 13})

        ops.append({"op": "section", "x": 6, "y": 20, "text": f"CODE ({language})"})
        y = 24.0
        for line in (code or "").splitlines()[:16]:
            if y > 66:
                ops.append({"op": "text", "x": 6, "y": y, "text": "...", "size": 12})
                break
            ops.append({"op": "text", "x": 6, "y": y, "text": line[:88].rstrip() or " ", "size": 11})
            y += 3.0

        y = max(y, 68.0)
        status = (
            "FLAGGED — held for confirmation" if result.get("flagged")
            else "TIMED OUT" if result.get("timed_out")
            else "RAN OK" if result.get("ok")
            else "ERROR"
        )
        ops.append({"op": "section", "x": 6, "y": y, "text": f"RESULT — {status}"})
        y += 4.0
        body = (
            "; ".join(result.get("reasons", [])) if result.get("flagged")
            else (result.get("stdout") or "").strip() or (result.get("stderr") or "").strip()
        )
        for line in str(body).splitlines()[:6]:
            if y > 96:
                break
            ops.append({"op": "text", "x": 6, "y": y, "text": line[:88], "size": 12})
            y += 3.4
        return ops

    # ------------------------------------------------------------------ helpers
    async def _publish(self, topic: str, data: dict) -> None:
        try:
            await self.bus.publish(topic, data)
        except Exception:
            log.exception("code_lab publish failed for %s", topic)

    async def _fail(self, query: str, reason: str) -> None:
        text = f"I could not complete that coding task, sir. {reason}".strip()
        await self._publish("chat.reply", {"text": text, "speak": True, "tier": "code"})
        await self._publish(
            "code.result",
            {
                "language": "python", "code": "", "stdout": "", "stderr": reason,
                "ok": False, "iterations": 0, "explanation": text,
            },
        )
        await self._publish("whiteboard.draw", {"ops": [
            {"op": "clear"},
            {"op": "title", "text": "CODE LAB — NO RESULT"},
            {"op": "section", "x": 6, "y": 12, "text": "TASK"},
            {"op": "text", "x": 6, "y": 17, "text": query[:180], "size": 13},
            {"op": "section", "x": 6, "y": 30, "text": "WHY"},
            {"op": "text", "x": 6, "y": 35, "text": reason[:220], "size": 13},
        ]})

    # ------------------------------------------------------------------ tools
    def _register_tools(self) -> None:
        from .tools import register

        lab_self = self

        async def run_code_tool(args: dict):
            args = args or {}
            code = str(args.get("code", ""))
            language = str(args.get("language", "python")).strip().lower() or "python"
            if not code.strip():
                return {"error": "no code"}
            scan = scan_code(code, "python" if language in ("py", "python3") else
                             "node" if language in ("js", "javascript") else language)
            if scan["flagged"]:
                # Gate exactly like the tool registry gates risky tools.
                try:
                    from .safety import safety
                    approved = await safety.require_confirmation(
                        "system",
                        "Run code flagged by the safety scan",
                        "; ".join(scan["reasons"]),
                    )
                except Exception:
                    log.exception("code_lab: safety confirmation failed")
                    return {"error": "safety layer unavailable", "flagged": True,
                            "reasons": scan["reasons"]}
                if not approved:
                    return {"ok": False, "flagged": True, "reasons": scan["reasons"],
                            "error": "confirmation denied"}
                out = run_code(code, language=language, allow_flagged=True)
            else:
                out = run_code(code, language=language)
            return {
                "ok": bool(out.get("ok")),
                "stdout": out.get("stdout", ""),
                "stderr": out.get("stderr", ""),
                "exit_code": out.get("exit_code"),
                "timed_out": bool(out.get("timed_out")),
                "flagged": bool(out.get("flagged")),
                "reasons": out.get("reasons", []),
            }

        register(
            "run_code",
            "Execute a snippet of code (Python or JavaScript) in a sandboxed temp "
            "directory with a hard timeout, and return its stdout, stderr, and exit "
            "code. Code that touches the OS, network, or filesystem is flagged and "
            "requires confirmation before it runs.",
            {
                "type": "object",
                "properties": {
                    "code": {"type": "string"},
                    "language": {"type": "string", "enum": ["python", "javascript"]},
                },
                "required": ["code"],
            },
            run_code_tool,
            risk="system",
        )
