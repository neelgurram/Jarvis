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

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from .config import CLIENT_DIR, settings
from .event_bus import bus

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
log = logging.getLogger("jarvis.main")

# Topics clients may publish INTO the bus.
CLIENT_PUB_ALLOW = (
    "chat.user", "confirm.response", "gesture.event", "client.hello",
    "smarthome.command", "lab.command", "tutor.command", "style.command",
    "hologram.request", "hologram.state", "whiteboard.command",
    "budget.get", "telemetry.get", "memory.command", "voice.transcript",
    "voice.interrupt",
)

# Topic patterns forwarded OUT to every connected client.
CLIENT_FWD_PATTERNS = (
    "chat.*", "ui.*", "confirm.request", "hologram.*", "whiteboard.*",
    "telemetry.update", "budget.*", "smarthome.*", "lab.*", "tutor.*",
    "style.*", "toast", "gesture.key", "memory.state", "voice.*",
)


class ClientHub:
    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()

    async def broadcast(self, topic: str, data) -> None:
        if not self.clients:
            return
        msg = json.dumps({"topic": topic, "data": data}, default=str)
        dead = []
        for ws in self.clients:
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


@app.get("/api/health")
async def health():
    return {"status": "online", "name": "JARVIS"}


@app.get("/api/status")
async def status():
    from . import wiring

    return JSONResponse(await wiring.status_snapshot())


@app.get("/api/tts")
async def tts_endpoint(text: str = "", voice: str = ""):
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


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    hub.clients.add(ws)
    log.info("client connected (%d online)", len(hub.clients))
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
                topic, data = msg.get("topic", ""), msg.get("data", {})
            except (json.JSONDecodeError, AttributeError):
                continue
            if topic in CLIENT_PUB_ALLOW:
                await bus.publish(topic, data)
    except WebSocketDisconnect:
        pass
    finally:
        hub.clients.discard(ws)
        log.info("client disconnected (%d online)", len(hub.clients))


app.mount("/", StaticFiles(directory=str(CLIENT_DIR), html=True), name="client")
