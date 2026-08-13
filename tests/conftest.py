"""Shared pytest config. Tests import `server.*`, so the repo root must be on
sys.path, and every test must run against a THROWAWAY database — never the
real data/jarvis.db (memory is long-lived and user-owned)."""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Point memory at a temp file BEFORE server.config is imported anywhere.
os.environ.setdefault("JARVIS_DB", str(Path(tempfile.gettempdir()) / "jarvis_test.db"))
# Never start the mic/voice stack during tests.
os.environ.setdefault("JARVIS_VOICE", "0")
