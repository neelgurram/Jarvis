"""JARVIS host server — FastAPI app, WebSocket event-bus bridge, static client.

The WebSocket IS the event bus extended to clients:
  client -> server : {"topic": "chat.user", "data": {...}}   (allowlisted topics)
  server -> client : {"topic": "chat.reply", "data": {...}}  (forwarded patterns)

The HP Victus is the canonical host (master plan 4.5); MacBook/iPad/etc. connect
to this same server over LAN or Tailscale and get the same holographic client.
"""
from __future__ import annotations

import asyncio
import fnmatch
import json
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response


def _pin_ok(request: "Request") -> bool:
    import hmac

    from .config import settings as s

    return not s.pin or hmac.compare_digest(
        request.headers.get("x-jarvis-pin", ""), s.pin
    )
from fastapi.staticfiles import StaticFiles

from .config import CLIENT_DIR, settings
from .event_bus import bus
from .image_holo import router as image_holo_router

from .config import DATA_DIR as _DATA_DIR

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(name)s %(message)s",
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler(_DATA_DIR / "jarvis.log", encoding="utf-8"),
    ],
)
log = logging.getLogger("jarvis.main")

# Topics clients may publish INTO the bus.
CLIENT_PUB_ALLOW = (
    "chat.user", "confirm.response", "gesture.event", "client.hello",
    "smarthome.command", "lab.command", "tutor.command", "teach.request",
    "style.command", "research.request", "simulate.request", "code.request",
    "rnd.request", "scenario.request", "design.adjust", "design.request",
    "hologram.request", "hologram.state", "whiteboard.command",
    "edit.save", "edit.command",
    "budget.get", "telemetry.get", "memory.command", "voice.transcript",
    "voice.interrupt", "voice.command", "screen.stream", "desktop.abort",
    "lecture.command", "lecture.frame", "study.command",
    # A remote device reporting its own audio state. Without this the only
    # way to tell why an iPad is silent is to guess, and iOS has several
    # distinct ways to be silent while every request returns 200.
    "client.diag",
)

# Topic patterns forwarded OUT to every connected client.
# A remote device tells us how its audio actually went. iOS can return 200 for
# every request, decode the audio, report a running AudioContext, and still play
# nothing — the silent switch mutes WebAudio (but not <audio> elements), and a
# context created before the first tap stays suspended. Guessing between those
# from the server is impossible, so the device says which one it is.
async def _log_client_diag(topic, data) -> None:
    d = data if isinstance(data, dict) else {}
    logging.getLogger("jarvis.client").warning("client diag: %s", d)


bus.subscribe("client.diag", _log_client_diag)


CLIENT_FWD_PATTERNS = (
    "chat.*", "ui.*", "confirm.request", "hologram.*", "molsim.*", "whiteboard.*",
    "telemetry.update", "budget.*", "smarthome.*", "lab.*", "tutor.*",
    "style.*", "research.*", "simulation.*", "sim.*", "scenario.*", "design.*", "code.*", "rnd.*",
    "toast", "gesture.key", "gesture.toggle", "ui.theme", "memory.state", "agent.*", "edit.*",
    "voice.*", "screen.*", "lecture.state", "lecture.saved", "lecture.capture", "study.state",
)


class ClientHub:
    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()  # authenticated only
        self.sockets: int = 0                 # every connection, incl. locked

    async def broadcast(self, topic: str, data) -> None:
        if not self.clients:
            return
        msg = json.dumps({"topic": topic, "data": data}, default=str)
        dead = []
        # Snapshot: a client (dis)connecting mid-broadcast mutates the set and
        # raised "Set changed size during iteration" (found by scripts/validate.py).
        for ws in list(self.clients):
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


hub = ClientHub()


async def _forward(topic: str, data) -> None:
    if any(fnmatch.fnmatch(topic, p) for p in CLIENT_FWD_PATTERNS):
        await hub.broadcast(topic, data)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Import wires each module's bus subscriptions and tool registrations.
    from . import wiring

    await wiring.startup(bus)
    bus.subscribe("*", _forward)
    log.info("JARVIS online at http://%s:%s", settings.host, settings.port)
    yield
    await wiring.shutdown()


app = FastAPI(title="JARVIS", lifespan=lifespan)
app.include_router(image_holo_router)  # image -> hologram (drop/paste pipeline)


@app.middleware("http")
async def cache_policy(request: Request, call_next):
    """App code must revalidate on every load (updates land instantly);
    the vendored libraries are immutable-ish and cache for a week."""
    response = await call_next(request)
    path = request.url.path
    if path.startswith(("/vendor/", "/assets/")):
        response.headers["Cache-Control"] = "public, max-age=604800"
    elif path.startswith(("/js/", "/css/")) or path in (
        "/", "/hologram", "/simulation", "/sw.js", "/index.html"
    ):
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.get("/api/health")
async def health():
    return {"status": "online", "name": "JARVIS"}


def _pin_ok_screen(request: "Request") -> bool:
    """Pin check for /api/screen. An <img> tag can't set headers, so we also
    accept the code via the ?pin= query param (same constant-time compare)."""
    import hmac

    from .config import settings as s

    if not s.pin:
        return True
    supplied = request.headers.get("x-jarvis-pin", "") or request.query_params.get("pin", "")
    return hmac.compare_digest(supplied, s.pin)


@app.get("/api/screen")
async def screen_frame(request: Request):
    """Return the latest captured screenshot as a JPEG (local only).

    The frame is produced by server/desktop_control.py's see_screen / stream.
    Never leaves the machine except through this pin-checked LAN endpoint.
    """
    if not _pin_ok_screen(request):
        return JSONResponse({"error": "access code required"}, status_code=401)
    from .desktop_control import get_last_frame

    frame = get_last_frame()
    if not frame:
        return JSONResponse(
            {"error": "no screen frame yet — run see_screen"}, status_code=404
        )
    return Response(
        content=frame[0],
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/hologram")
async def hologram_display():
    """Dedicated projection screen — same client, pure-hologram mode.

    Open on a second monitor: it joins the same event bus, so 'show me a
    rocket' by voice renders here while the main screen stays conversational.
    """
    from fastapi.responses import FileResponse

    return FileResponse(CLIENT_DIR / "index.html")


@app.get("/simulation")
async def simulation_display():
    """Dedicated SIMULATION screen — same client, pure-simulation mode.

    The sibling of /hologram: open it on a second monitor (or pop it out with
    the SIM chip in the status bar) and it joins the same event bus, so a
    spoken "simulate a web that holds me" runs the swing/process animation
    here — subject header, instrument rail, verdict — while the main screen
    stays conversational. Both windows stay in sync because every sim topic
    (simulation.*, sim.*, molsim.*) is broadcast to every connected client.
    """
    from fastapi.responses import FileResponse

    return FileResponse(CLIENT_DIR / "index.html")


@app.get("/api/status")
async def status(request: Request):
    from . import wiring

    if not _pin_ok(request):
        return JSONResponse({"error": "access code required"}, status_code=401)
    return JSONResponse(await wiring.status_snapshot())


# Set by run.py once the uvicorn Server instance exists, so /api/quit and the
# tray icon's "Quit" both have a real handle to ask it to shut down.
_server_handle: dict = {"server": None}


def set_server_handle(server) -> None:
    _server_handle["server"] = server


@app.post("/api/quit")
async def quit_host(request: Request):
    """Actually turn JARVIS off (master plan 4.1: closing the client window is
    NOT the same as quitting — the host is designed to keep listening for other
    devices and standby wake-word. This is the real off switch)."""
    if not _pin_ok(request):
        return JSONResponse({"error": "access code required"}, status_code=401)
    srv = _server_handle.get("server")
    if srv is None:
        return JSONResponse({"ok": False, "error": "no server handle"}, status_code=503)
    srv.should_exit = True
    return JSONResponse({"ok": True})


@app.get("/api/tts")
async def tts_endpoint(request: Request, text: str = "", voice: str = ""):
    if not _pin_ok(request):
        return JSONResponse({"error": "access code required"}, status_code=401)
    """Synthesize speech with the local Piper voice (Phase 23).

    Used by remote clients (which can't hear the host's speakers) and by
    verification scripts. 503 with install hint when Piper isn't set up.
    """
    from .voice import tts as voice_tts

    text = text.strip()[:1000]
    if not text:
        return JSONResponse({"error": "no text"}, status_code=400)
    try:
        wav = await asyncio.to_thread(
            voice_tts.synthesize, text, *((voice,) if voice else ())
        )
    except RuntimeError as e:
        return JSONResponse({"error": str(e)}, status_code=503)
    return Response(content=wav, media_type="audio/wav")


@app.post("/api/budget/simulate")
async def budget_simulate(payload: dict, request: Request = None):
    if request is not None and not _pin_ok(request):
        return JSONResponse({"error": "access code required"}, status_code=401)
    """Prove the Phase 5 hard cap without spending a cent.

    Body: {"api": "grok"|"perplexity"|"gen3d", "amount": 4.0} books simulated
    spend; {"api": ..., "reset": true} zeroes it back. Response shows whether
    the next paid call would be blocked.
    """
    from . import wiring

    if not wiring.budget:
        return JSONResponse({"error": "budget governor offline"}, status_code=503)
    api = str(payload.get("api", ""))
    if api not in ("grok", "perplexity", "gen3d"):
        return JSONResponse({"error": "api must be grok|perplexity|gen3d"}, status_code=400)
    booked = blocked_reason = None
    if payload.get("reset"):
        wiring.budget.reset_api(api)
    else:
        amount = float(payload.get("amount", 0))
        if not 0 < amount <= 10:
            return JSONResponse({"error": "amount must be 0-10"}, status_code=400)
        # Mirror the real call flow exactly: gate first, book only if allowed.
        allowed, reason = wiring.budget.can_spend(api, amount)
        if allowed:
            wiring.budget.record(api, amount, note="SIMULATED (cap test)")
            booked = amount
        else:
            blocked_reason = reason
    allowed, reason = wiring.budget.can_spend(api)
    return {
        "api": api,
        "booked": booked,
        "call_was_blocked": blocked_reason,
        "next_call_allowed": allowed,
        "reason": reason,
        "status": wiring.budget.status()["apis"][api],
    }


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    import hmac

    await ws.accept()
    hub.sockets += 1
    authed = not settings.pin
    if authed:
        hub.clients.add(ws)
        await ws.send_text(json.dumps({"topic": "auth.result", "data": {"ok": True}}))
        log.info("client connected (%d online)", len(hub.clients))
    else:
        await ws.send_text(json.dumps({"topic": "auth.required", "data": {}}))
    bad_attempts = 0
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
                topic, data = msg.get("topic", ""), msg.get("data", {})
            except (json.JSONDecodeError, AttributeError):
                continue

            if not authed:
                # Unauthenticated sockets may ONLY attempt the access code.
                if topic == "auth":
                    ok = hmac.compare_digest(str(data.get("pin", "")), settings.pin)
                    if ok:
                        authed = True
                        hub.clients.add(ws)
                        log.info("client authenticated (%d online)", len(hub.clients))
                    else:
                        bad_attempts += 1
                        await asyncio.sleep(min(bad_attempts, 5))  # brute-force damper
                    await ws.send_text(
                        json.dumps({"topic": "auth.result", "data": {"ok": ok}})
                    )
                continue

            if topic in CLIENT_PUB_ALLOW:
                # Fire-and-forget: a long-running handler (e.g. a conversation
                # awaiting a safety confirmation) must never block this receive
                # loop — the confirmation answer arrives through it.
                asyncio.create_task(bus.publish(topic, data))
    except WebSocketDisconnect:
        pass
    finally:
        hub.sockets -= 1
        hub.clients.discard(ws)
        log.info("client disconnected (%d online)", len(hub.clients))


app.mount("/", StaticFiles(directory=str(CLIENT_DIR), html=True), name="client")
