"""Computer control (master plan Phase 6).

Lets JARVIS operate parts of the host safely: open and close whitelisted
applications, perform file operations inside a small set of whitelisted
folders, and run scoped browser tasks (web search, open URL). The permission
model follows Section 18 exactly — app launches, folder opens, non-destructive
file ops, and browser tasks run unconfirmed; close_app (risk "system") and
delete_file (risk "delete") are routed through the Phase 8 confirmation modal
by the tool registry itself. This module never calls the safety layer directly.

parse_command() is a pure function used by the conversation core to turn
spoken phrases ("open the calculator", "search for lithium batteries") into
tool invocations before the LLM is consulted. It is deliberately conservative:
anything ambiguous returns None and the LLM handles it.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
from pathlib import Path
from typing import Any

try:  # close_app degrades gracefully if psutil is unavailable
    import psutil
except Exception:  # pragma: no cover - defensive
    psutil = None  # type: ignore[assignment]

from .tools import register

log = logging.getLogger("jarvis.computer")

REPO_DIR = Path(__file__).resolve().parent.parent


# --------------------------------------------------------------------- apps
def _resolve_edge() -> list[str] | None:
    """Full path to msedge.exe, or None when Edge is not installed.

    None means open_app falls back to os.startfile("https://") so the default
    browser handles it.
    """
    candidates = [
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        os.environ.get("ProgramFiles", r"C:\Program Files"),
    ]
    for base in candidates:
        try:
            exe = Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe"
            if exe.exists():
                return [str(exe)]
        except OSError:  # pragma: no cover - malformed env var
            continue
    return None


_EDGE_SPEC = _resolve_edge()

# Phase 6 step 4 — the whitelist defining exactly which apps launch without
# confirmation. Spoken alias -> Popen argv (None = default browser fallback).
APPS: dict[str, list[str] | None] = {
    "calculator": ["calc.exe"],
    "calc": ["calc.exe"],
    "notepad": ["notepad.exe"],
    "file explorer": ["explorer.exe"],
    "files": ["explorer.exe"],
    "explorer": ["explorer.exe"],
    "browser": _EDGE_SPEC,
    "edge": _EDGE_SPEC,
    "chrome": _EDGE_SPEC,
    "settings": ["cmd", "/c", "start", "ms-settings:"],
    "task manager": ["taskmgr.exe"],
    "terminal": ["cmd.exe", "/c", "start", "cmd"],
    "command prompt": ["cmd.exe", "/c", "start", "cmd"],
    "paint": ["mspaint.exe"],
    "snipping tool": ["snippingtool.exe"],
}

# Spoken labels for replies — persona voice, lowercase where natural.
_LABELS: dict[str, str] = {
    "calculator": "the calculator",
    "calc": "the calculator",
    "notepad": "Notepad",
    "file explorer": "File Explorer",
    "files": "File Explorer",
    "explorer": "File Explorer",
    "browser": "the browser",
    "edge": "Edge",
    "chrome": "the browser",
    "settings": "Settings",
    "task manager": "Task Manager",
    "terminal": "the terminal",
    "command prompt": "the command prompt",
    "paint": "Paint",
    "snipping tool": "the snipping tool",
}

# close_app matches process names against the whitelist target executables.
_PROC_TARGETS: dict[str, tuple[str, ...]] = {
    "calculator": ("calculatorapp.exe", "calculator.exe", "calc.exe", "win32calc.exe"),
    "calc": ("calculatorapp.exe", "calculator.exe", "calc.exe", "win32calc.exe"),
    "notepad": ("notepad.exe",),
    "file explorer": ("explorer.exe",),
    "files": ("explorer.exe",),
    "explorer": ("explorer.exe",),
    "browser": ("msedge.exe",),
    "edge": ("msedge.exe",),
    "chrome": ("msedge.exe", "chrome.exe"),
    "settings": ("systemsettings.exe",),
    "task manager": ("taskmgr.exe",),
    "terminal": ("cmd.exe",),
    "command prompt": ("cmd.exe",),
    "paint": ("mspaint.exe",),
    "snipping tool": ("snippingtool.exe", "screenclippinghost.exe", "screensketch.exe"),
}


# ------------------------------------------------------------------ folders
def _resolve_folders() -> dict[str, Path]:
    """Folder whitelist, resolving OneDrive Desktop redirection."""
    home = Path(os.environ.get("USERPROFILE", "") or Path.home())
    onedrive_desktop = home / "OneDrive" / "Desktop"
    desktop = onedrive_desktop if onedrive_desktop.exists() else home / "Desktop"
    folders = {
        "downloads": home / "Downloads",
        "documents": home / "Documents",
        "desktop": desktop,
        "pictures": home / "Pictures",
        "jarvis": REPO_DIR,
    }
    resolved: dict[str, Path] = {}
    for name, path in folders.items():
        try:
            resolved[name] = path.resolve()
        except OSError:  # pragma: no cover - defensive
            resolved[name] = path
    return resolved


FOLDERS: dict[str, Path] = _resolve_folders()
_HOME = Path(os.environ.get("USERPROFILE", "") or Path.home())


# ------------------------------------------------------------ path plumbing
def _resolve_user_path(raw: Any) -> Path | None:
    """Expand a user-supplied path; relative paths anchor to home or an alias."""
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = os.path.expandvars(raw.strip().strip('"').strip("'"))
    try:
        p = Path(text).expanduser()
        if not p.is_absolute():
            parts = p.parts
            alias = parts[0].lower() if parts else ""
            if alias in FOLDERS:
                p = FOLDERS[alias].joinpath(*parts[1:])
            else:
                p = _HOME / p
        return p.resolve()
    except (OSError, RuntimeError, ValueError):
        return None


def _within_roots(p: Path) -> bool:
    """True when p sits under a whitelisted folder (FILE-OP ROOTS)."""
    try:
        return any(p.is_relative_to(root) for root in FOLDERS.values())
    except (TypeError, ValueError):  # pragma: no cover - defensive
        return False


def _is_root(p: Path) -> bool:
    return any(p == root for root in FOLDERS.values())


_ROOTS_ERR = (
    "outside the whitelisted folders (Downloads, Documents, Desktop, "
    "Pictures, the JARVIS folder)"
)


def _checked_path(raw: Any, label: str = "path") -> tuple[Path | None, str | None]:
    """Resolve and validate one file-op path; (path, None) or (None, error)."""
    p = _resolve_user_path(raw)
    if p is None:
        return None, f"invalid {label}"
    if not _within_roots(p):
        return None, f"{label} is {_ROOTS_ERR}"
    if _is_root(p):
        return None, f"{label} is a protected folder, not a file"
    return p, None


# ------------------------------------------------------------- app matching
def _norm(text: Any) -> str:
    if not isinstance(text, str):
        return ""
    text = re.sub(r"[^a-z0-9 :./\\-]", " ", text.lower())
    return re.sub(r"\s+", " ", text).strip()


_ALIASES_BY_LENGTH = sorted(APPS, key=len, reverse=True)


def _match_app(name: Any) -> str | None:
    """Canonical APPS alias for a spoken name, matched on word boundaries."""
    t = _norm(name)
    if not t:
        return None
    t = re.sub(r"^(?:the|my|a)\s+", "", t)
    if t in APPS:
        return t
    for alias in _ALIASES_BY_LENGTH:
        if re.search(rf"\b{re.escape(alias)}\b", t):
            return alias
    return None


def _match_folder(name: Any) -> str | None:
    t = _norm(name)
    if not t:
        return None
    t = re.sub(r"^(?:the|my)\s+", "", t)
    if t in FOLDERS:
        return t
    for alias in FOLDERS:
        if re.search(rf"\b{re.escape(alias)}\b", t):
            return alias
    return None


def _open_in_browser(url: str) -> str:
    """Open a URL in Edge, or the default browser. Returns how it was opened."""
    if _EDGE_SPEC:
        try:
            subprocess.Popen(_EDGE_SPEC + [url])
            return "edge"
        except Exception:
            log.exception("edge launch failed; falling back to startfile")
    os.startfile(url)  # noqa: S606 - intentional shell association
    return "default browser"


# ------------------------------------------------------------ tool handlers
async def _open_app(args: dict) -> dict:
    canon = _match_app((args or {}).get("name"))
    if canon is None:
        return {
            "ok": False,
            "error": "unknown app",
            "known_apps": sorted(set(APPS)),
        }
    spec = APPS[canon]
    try:
        if spec is None:  # no Edge install — hand "https://" to the default browser
            os.startfile("https://")
            return {"ok": True, "opened": canon, "via": "default browser"}
        subprocess.Popen(spec)
        return {"ok": True, "opened": canon}
    except Exception as exc:
        log.exception("open_app failed for %s", canon)
        return {"ok": False, "error": f"could not open {canon}: {exc}"}


async def _close_app(args: dict) -> dict:
    canon = _match_app((args or {}).get("name"))
    if canon is None:
        return {
            "ok": False,
            "error": "unknown app",
            "known_apps": sorted(set(APPS)),
        }
    if psutil is None:
        return {"ok": False, "error": "psutil unavailable — cannot close apps"}
    targets = _PROC_TARGETS.get(canon, ())
    count = 0
    try:
        for proc in psutil.process_iter(["name"]):
            try:
                pname = (proc.info.get("name") or "").lower()
                if pname in targets:
                    proc.terminate()
                    count += 1
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
    except Exception as exc:  # pragma: no cover - defensive
        log.exception("close_app failed for %s", canon)
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "closed": canon, "processes": count}


async def _open_folder(args: dict) -> dict:
    alias = _match_folder((args or {}).get("name"))
    if alias is None:
        return {
            "ok": False,
            "error": "unknown folder",
            "known_folders": sorted(FOLDERS),
        }
    folder = FOLDERS[alias]
    try:
        subprocess.Popen(["explorer.exe", str(folder)])
        return {"ok": True, "opened": alias, "path": str(folder)}
    except Exception as exc:
        log.exception("open_folder failed for %s", alias)
        return {"ok": False, "error": str(exc)}


async def _create_file(args: dict) -> dict:
    path, err = _checked_path((args or {}).get("path"))
    if err:
        return {"ok": False, "error": err}
    assert path is not None
    if path.exists():
        # Phase 6 step 2 — never silently clobber an existing file.
        return {
            "ok": False,
            "error": "exists — deletion/overwrite requires the delete_file flow",
        }
    content = (args or {}).get("content", "")
    if not isinstance(content, str):
        content = str(content)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return {"ok": True, "created": str(path), "bytes": len(content.encode("utf-8"))}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}


async def _move_file(args: dict) -> dict:
    src, err = _checked_path((args or {}).get("src"), "src")
    if err:
        return {"ok": False, "error": err}
    dst, err = _checked_path((args or {}).get("dst"), "dst")
    if err:
        return {"ok": False, "error": err}
    assert src is not None and dst is not None
    if not src.exists():
        return {"ok": False, "error": f"src not found: {src}"}
    if not src.is_file():
        return {"ok": False, "error": "src is not a file"}
    if dst.exists():
        return {"ok": False, "error": "dst exists — refusing to overwrite"}
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        return {"ok": True, "moved": str(src), "to": str(dst)}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}


async def _rename_file(args: dict) -> dict:
    path, err = _checked_path((args or {}).get("path"))
    if err:
        return {"ok": False, "error": err}
    assert path is not None
    new_name = (args or {}).get("new_name")
    if not isinstance(new_name, str) or not new_name.strip():
        return {"ok": False, "error": "new_name required"}
    new_name = new_name.strip().strip('"').strip("'")
    if re.search(r"[/\\]", new_name) or new_name in (".", ".."):
        return {"ok": False, "error": "new_name must be a bare file name"}
    if not path.exists():
        return {"ok": False, "error": f"file not found: {path}"}
    if not path.is_file():
        return {"ok": False, "error": "path is not a file"}
    dst = path.with_name(new_name)
    if not _within_roots(dst):
        return {"ok": False, "error": f"target is {_ROOTS_ERR}"}
    if dst.exists():
        return {"ok": False, "error": "a file with that name exists — refusing to overwrite"}
    try:
        path.rename(dst)
        return {"ok": True, "renamed": str(path), "to": str(dst)}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}


def _recycle(path: Path) -> bool:
    """Best-effort send-to-Recycle-Bin via SHFileOperationW (FOF_ALLOWUNDO)."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        class SHFILEOPSTRUCTW(ctypes.Structure):
            _fields_ = [
                ("hwnd", wintypes.HWND),
                ("wFunc", wintypes.UINT),
                ("pFrom", ctypes.c_wchar_p),
                ("pTo", ctypes.c_wchar_p),
                ("fFlags", ctypes.c_ushort),
                ("fAnyOperationsAborted", wintypes.BOOL),
                ("hNameMappings", ctypes.c_void_p),
                ("lpszProgressTitle", ctypes.c_wchar_p),
            ]

        FO_DELETE = 3
        FOF_ALLOWUNDO = 0x0040
        FOF_NOCONFIRMATION = 0x0010
        FOF_SILENT = 0x0004
        FOF_NOERRORUI = 0x0400

        op = SHFILEOPSTRUCTW()
        op.hwnd = None
        op.wFunc = FO_DELETE
        op.pFrom = str(path) + "\0"  # ctypes adds the second terminating NUL
        op.pTo = None
        op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
        rc = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
        return rc == 0 and not op.fAnyOperationsAborted and not path.exists()
    except Exception:  # pragma: no cover - defensive
        log.exception("recycle-bin delete failed for %s", path)
        return False


async def _delete_file(args: dict) -> dict:
    # Risk "delete": the tool registry has already routed this through the
    # Phase 8 confirmation modal before the handler runs.
    path, err = _checked_path((args or {}).get("path"))
    if err:
        return {"ok": False, "error": err}
    assert path is not None
    if not path.exists():
        return {"ok": False, "error": f"file not found: {path}"}
    if not path.is_file():
        return {"ok": False, "error": "only single files can be deleted"}
    if _recycle(path):
        return {"ok": True, "deleted": str(path), "method": "recycle bin"}
    try:
        os.remove(path)
        return {"ok": True, "deleted": str(path), "method": "permanent"}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}


async def _web_search(args: dict) -> dict:
    query = (args or {}).get("query")
    if not isinstance(query, str) or not query.strip():
        return {"ok": False, "error": "query required"}
    query = query.strip()
    url = "https://www.bing.com/search?q=" + urllib.parse.quote_plus(query)
    try:
        via = _open_in_browser(url)
        return {"ok": True, "query": query, "url": url, "via": via}
    except Exception as exc:
        log.exception("web_search failed")
        return {"ok": False, "error": str(exc)}


async def _open_url(args: dict) -> dict:
    url = (args or {}).get("url")
    if not isinstance(url, str) or not url.strip():
        return {"ok": False, "error": "url required"}
    url = url.strip()
    try:
        scheme = urllib.parse.urlsplit(url).scheme.lower()
    except ValueError:
        return {"ok": False, "error": "invalid url"}
    if scheme not in ("http", "https"):
        return {"ok": False, "error": "only http and https URLs are allowed"}
    try:
        via = _open_in_browser(url)
        return {"ok": True, "url": url, "via": via}
    except Exception as exc:
        log.exception("open_url failed")
        return {"ok": False, "error": str(exc)}


async def _browser_open(args: dict) -> dict:
    """Open an http/https URL in the browser (alias of open_url, browser-scoped).

    Safe: opening a page cannot submit a form or make a purchase. Deeper in-page
    automation (clicking results, filling forms) is the documented next tier —
    see browser_automate below and docs/PC_CONTROL.md.
    """
    url = (args or {}).get("url")
    if not isinstance(url, str) or not url.strip():
        return {"ok": False, "error": "url required"}
    url = url.strip()
    try:
        scheme = urllib.parse.urlsplit(url).scheme.lower()
    except ValueError:
        return {"ok": False, "error": "invalid url"}
    if scheme not in ("http", "https"):
        return {"ok": False, "error": "only http and https URLs are allowed"}
    try:
        via = _open_in_browser(url)
        return {"ok": True, "url": url, "via": via}
    except Exception as exc:
        log.exception("browser_open failed")
        return {"ok": False, "error": str(exc)}


async def _browser_search_google(args: dict) -> dict:
    """Open a Google search results page for a query."""
    query = (args or {}).get("query")
    if not isinstance(query, str) or not query.strip():
        return {"ok": False, "error": "query required"}
    query = query.strip()
    url = "https://www.google.com/search?q=" + urllib.parse.quote_plus(query)
    try:
        via = _open_in_browser(url)
        return {"ok": True, "query": query, "url": url, "via": via}
    except Exception as exc:
        log.exception("browser_search_google failed")
        return {"ok": False, "error": str(exc)}


async def _browser_automate(args: dict) -> dict:
    """Stub: deeper in-page automation (click results, fill forms) needs Playwright.

    Kept as a registered tool so the capability is discoverable to the LLM and
    the docs. Installing Playwright is the documented next tier — see
    docs/PC_CONTROL.md.
    """
    return {
        "ok": False,
        "error": "Playwright browser automation not yet installed — see docs",
    }


async def _list_capabilities(args: dict) -> dict:
    return {
        "ok": True,
        "apps": sorted(set(APPS)),
        "folders": {name: str(path) for name, path in FOLDERS.items()},
        "file_ops": {
            "create_file": "safe — refuses to overwrite existing files",
            "move_file": "safe — within whitelisted folders, refuses to overwrite",
            "rename_file": "safe — within whitelisted folders, refuses to overwrite",
            "delete_file": "requires confirmation — recycle bin when possible",
        },
        "browser": [
            "web_search (Bing)",
            "open_url (http/https only)",
            "browser_open (http/https only)",
            "browser_search_google",
            "browser_automate (stub — needs Playwright)",
        ],
        "confirmed_actions": ["close_app", "delete_file"],
    }


# ---------------------------------------------------- spoken-command parser
# Words that belong to other JARVIS surfaces (panels, holograms, whiteboard).
# The conversation core handles those before calling us; be conservative anyway.
_EXCLUDED_WORDS = {
    "app", "display", "portal", "screen", "interface", "window", "hub", "ui",
    "hologram", "whiteboard", "tutor", "budget", "lab", "projection", "model",
    "board",
}

_OPEN_RE = re.compile(
    r"^(?:please\s+)?(?:open|launch|start)(?:\s+up)?\s+(?:the\s+|my\s+|a\s+)?(.+)$",
    re.IGNORECASE,
)
_CLOSE_RE = re.compile(
    r"^(?:please\s+)?(?:close|quit|kill)\s+(?:the\s+|my\s+)?(.+)$", re.IGNORECASE
)
_SEARCH_RE = re.compile(
    r"^(?:please\s+)?(?:search(?:\s+the\s+web)?\s+for|google|look\s+up)\s+(.+)$",
    re.IGNORECASE,
)
_DELETE_RE = re.compile(
    r"^(?:please\s+)?delete\s+(?:the\s+file\s+|the\s+|file\s+)?(.+)$", re.IGNORECASE
)
_FOLDER_RE = re.compile(r"^(.*?)\s*\bfolder\b\s*$", re.IGNORECASE)
_PATHISH_RE = re.compile(r"[/\\]|\.[A-Za-z0-9]{1,6}\s*$")


def _has_excluded_word(text: str) -> bool:
    return any(w in _EXCLUDED_WORDS for w in re.findall(r"[a-z]+", text.lower()))


def parse_command(text: str) -> tuple[str, dict, str] | None:
    """Map a spoken phrase to (tool_name, args, spoken_reply), or None.

    Pure function, never raises. None means the phrase is not a computer
    command and the LLM should handle it.
    """
    try:
        if not isinstance(text, str):
            return None
        cleaned = text.strip().strip(".!?").strip()
        if not cleaned:
            return None

        m = _SEARCH_RE.match(cleaned)
        if m:
            query = m.group(1).strip(" .!?")
            if query:
                return ("web_search", {"query": query}, f"Searching for {query}, sir.")
            return None

        m = _DELETE_RE.match(cleaned)
        if m:
            target = m.group(1).strip().strip('"').strip("'")
            # Only when it looks like a real path — otherwise let the LLM talk.
            if target and _PATHISH_RE.search(target):
                return (
                    "delete_file",
                    {"path": target},
                    "That requires confirmation, sir.",
                )
            return None

        m = _CLOSE_RE.match(cleaned)
        if m:
            target = m.group(1).strip()
            if _has_excluded_word(target):
                return None
            canon = _match_app(target)
            if canon:
                label = _LABELS.get(canon, canon)
                return (
                    "close_app",
                    {"name": canon},
                    f"Closing {label} — confirm on screen, sir.",
                )
            return None

        m = _OPEN_RE.match(cleaned)
        if m:
            target = m.group(1).strip()
            if _has_excluded_word(target):
                return None
            fm = _FOLDER_RE.match(target)
            if fm:
                folder = _match_folder(fm.group(1))
                if folder:
                    return (
                        "open_folder",
                        {"name": folder},
                        f"Opening your {folder} folder, sir.",
                    )
                return None
            canon = _match_app(target)
            if canon:
                label = _LABELS.get(canon, canon)
                return ("open_app", {"name": canon}, f"Opening {label}, sir.")
            return None

        return None
    except Exception:  # pragma: no cover - parser must never raise
        log.exception("parse_command failed")
        return None


# -------------------------------------------------- desktop-command parser
# Phase 6 (PC control) parse hook. Handles browser + screen + typing phrases the
# orchestrator will route from conversation.py later. EXPORTED, never edits
# conversation.py. Pure and never raises — None means "not a desktop command".
_GOOGLE_SEARCH_RE = re.compile(
    r"^(?:please\s+)?(?:search\s+google\s+for|google)\s+(.+)$", re.IGNORECASE
)
_OPEN_GOOGLE_RE = re.compile(
    r"^(?:please\s+)?open\s+google(?:\.com)?\s*$", re.IGNORECASE
)
_OPEN_SITE_RE = re.compile(
    r"^(?:please\s+)?(?:open|go\s+to|navigate\s+to)\s+(.+)$", re.IGNORECASE
)
_SCREENSHOT_RE = re.compile(
    r"^(?:please\s+)?(?:take\s+a\s+screenshot|screenshot|what(?:'s|\s+is)\s+on\s+my\s+screen|"
    r"look\s+at\s+(?:my|the)\s+screen|see\s+(?:my|the)\s+screen|show\s+me\s+(?:my|the)\s+screen)"
    r"\s*[.?!]*$",
    re.IGNORECASE,
)
_TYPE_RE = re.compile(
    r"^(?:please\s+)?type\s+(?:out\s+)?(.+)$", re.IGNORECASE
)
# A bare domain like "youtube.com" or a full URL.
_URLISH_RE = re.compile(
    r"^(?:https?://)?(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$", re.IGNORECASE
)


def parse_desktop(text: str) -> tuple[str, dict, str] | None:
    """Map a spoken phrase to a desktop/browser (tool, args, reply), or None.

    Exported for the orchestrator to call from conversation.py. Pure, never
    raises. Recognizes: "open google", "search google for X" / "google X",
    "open <site>", "take a screenshot" / "look at my screen", "type X".
    """
    try:
        if not isinstance(text, str):
            return None
        cleaned = text.strip()
        if not cleaned:
            return None
        stripped = cleaned.strip(".!?").strip()

        # take a screenshot / what's on my screen -> see_screen
        if _SCREENSHOT_RE.match(cleaned):
            return ("see_screen", {}, "Taking a look at your screen, sir.")

        # search google for X / google X -> browser_search_google
        m = _GOOGLE_SEARCH_RE.match(stripped)
        if m:
            query = m.group(1).strip(" .!?")
            if query:
                return (
                    "browser_search_google",
                    {"query": query},
                    f"Searching Google for {query}, sir.",
                )
            return None

        # open google -> browser_open google.com
        if _OPEN_GOOGLE_RE.match(stripped):
            return (
                "browser_open",
                {"url": "https://www.google.com"},
                "Opening Google, sir.",
            )

        # type X -> type_text (risk system — confirmation fires)
        m = _TYPE_RE.match(stripped)
        if m:
            payload = m.group(1).strip().strip('"').strip("'")
            if payload:
                return (
                    "type_text",
                    {"text": payload},
                    "That requires confirmation, sir.",
                )
            return None

        # open <site> -> browser_open, ONLY when it clearly looks like a URL.
        m = _OPEN_SITE_RE.match(stripped)
        if m:
            target = m.group(1).strip().strip('"').strip("'")
            if _has_excluded_word(target):
                return None
            # An app/folder phrase is handled by parse_command, not here.
            if _match_app(target) or _match_folder(target):
                return None
            if _URLISH_RE.match(target):
                url = target if target.lower().startswith(("http://", "https://")) \
                    else "https://" + target
                return ("browser_open", {"url": url}, f"Opening {target}, sir.")
            return None

        return None
    except Exception:  # pragma: no cover - parser must never raise
        log.exception("parse_desktop failed")
        return None


# ------------------------------------------------------------- registration
class ComputerControl:
    """Phase 6 computer control — registers its tools and keeps no other state."""

    def __init__(self, bus) -> None:
        self._bus = bus
        register(
            "open_app",
            "Open a whitelisted application (calculator, notepad, browser, "
            "settings, task manager, terminal, paint, snipping tool, explorer).",
            {
                "type": "object",
                "properties": {"name": {"type": "string"}},
                "required": ["name"],
            },
            _open_app,
        )
        register(
            "close_app",
            "Close a whitelisted application by terminating its processes. "
            "Always requires on-screen confirmation.",
            {
                "type": "object",
                "properties": {"name": {"type": "string"}},
                "required": ["name"],
            },
            _close_app,
            risk="system",
        )
        register(
            "open_folder",
            "Open a whitelisted folder in File Explorer (downloads, documents, "
            "desktop, pictures, jarvis).",
            {
                "type": "object",
                "properties": {"name": {"type": "string"}},
                "required": ["name"],
            },
            _open_folder,
        )
        register(
            "create_file",
            "Create a new text file inside a whitelisted folder. Never "
            "overwrites an existing file.",
            {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                },
                "required": ["path"],
            },
            _create_file,
        )
        register(
            "move_file",
            "Move a file between whitelisted folders. Refuses to overwrite.",
            {
                "type": "object",
                "properties": {
                    "src": {"type": "string"},
                    "dst": {"type": "string"},
                },
                "required": ["src", "dst"],
            },
            _move_file,
        )
        register(
            "rename_file",
            "Rename a file in place inside a whitelisted folder. Refuses to "
            "overwrite.",
            {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "new_name": {"type": "string"},
                },
                "required": ["path", "new_name"],
            },
            _rename_file,
        )
        register(
            "delete_file",
            "Delete a file inside a whitelisted folder — sent to the Recycle "
            "Bin when possible. Always requires confirmation.",
            {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            },
            _delete_file,
            risk="delete",
        )
        register(
            "web_search",
            "Open a Bing web search for a query in the browser.",
            {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
            _web_search,
        )
        register(
            "open_url",
            "Open an http or https URL in the browser.",
            {
                "type": "object",
                "properties": {"url": {"type": "string"}},
                "required": ["url"],
            },
            _open_url,
        )
        register(
            "browser_open",
            "Open an http or https URL in the browser (browser-scoped alias of "
            "open_url). Safe — cannot submit forms or purchase.",
            {
                "type": "object",
                "properties": {"url": {"type": "string"}},
                "required": ["url"],
            },
            _browser_open,
        )
        register(
            "browser_search_google",
            "Open a Google search results page for a query.",
            {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
            _browser_search_google,
        )
        register(
            "browser_automate",
            "Deeper in-page browser automation (click results, fill forms). "
            "Stub — needs Playwright; returns an error until installed.",
            {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "steps": {"type": "array", "items": {"type": "object"}},
                },
            },
            _browser_automate,
        )
        register(
            "list_capabilities",
            "List the computer-control whitelist: apps, folders, and file ops.",
            {"type": "object", "properties": {}},
            _list_capabilities,
        )
        log.info(
            "computer control online — %d apps, %d folders", len(APPS), len(FOLDERS)
        )
