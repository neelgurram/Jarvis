"""Image -> hologram pipeline (Phase 25) — drop or paste a photo, project the cutout.

POST /api/image2holo  {"name": "helicopter.jpg", "data": "<base64 or data URL>"}

Pipeline (all local, all free):
  decode -> rembg background removal (lazy; u2net downloads ~170 MB on first
  call) -> crop to the alpha bounding box (+4% pad) -> downscale longest side
  to 1024 -> save PNG under client/assets/models/images/ -> update index.json
  -> publish "hologram.load" {"object": "img:<slug>"} so every connected
  client projects it immediately.

Degrades by design: if rembg (or its model download) is unavailable the raw
image is hologramized without a cutout and the response says so. Nothing in
here may crash the server — every failure is a 4xx/5xx JSON + toast.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import re
import threading
import time

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from .config import CLIENT_DIR
from .event_bus import bus

log = logging.getLogger("jarvis.image_holo")

router = APIRouter()

IMAGES_DIR = CLIENT_DIR / "assets" / "models" / "images"
INDEX_PATH = IMAGES_DIR / "index.json"

MAX_DECODED_BYTES = 25 * 1024 * 1024  # 25 MB decoded image payload cap
MAX_SIDE = 1024                       # longest output side, px
PAD_FRACTION = 0.04                   # padding around the alpha bbox
SLUG_MAX = 48

_index_lock = threading.Lock()

# rembg is heavyweight (onnxruntime graph + 170 MB model): imported lazily,
# session cached, and permanently disabled for this process only when the
# package itself is missing. Transient failures (e.g. model download offline)
# may retry on the next request.
_rembg_lock = threading.Lock()
_rembg_session = None
_rembg_import_failed = False


def _pin_ok(request: Request) -> bool:
    import hmac

    from .config import settings as s

    return not s.pin or hmac.compare_digest(
        request.headers.get("x-jarvis-pin", ""), s.pin
    )


def _get_rembg():
    """Return (remove_fn, session) or (None, None) when rembg can't run."""
    global _rembg_session, _rembg_import_failed
    if _rembg_import_failed:
        return None, None
    try:
        from rembg import new_session, remove  # lazy: pulls onnxruntime
    except Exception:
        _rembg_import_failed = True
        log.warning(
            "rembg not installed — hologramizing raw images "
            "(pip install -r requirements-image.txt to enable cutouts)"
        )
        return None, None
    with _rembg_lock:
        if _rembg_session is None:
            try:
                # First call downloads u2net (~170 MB) to ~/.u2net.
                _rembg_session = new_session("u2net")
            except Exception:
                log.exception("rembg session init failed — will retry next call")
                return None, None
    return remove, _rembg_session


def _slugify(name: str) -> str:
    base = re.sub(r"\.[a-z0-9]{1,5}$", "", str(name).strip().lower())
    slug = re.sub(r"[^a-z0-9]+", "_", base).strip("_")
    return (slug or "image")[:SLUG_MAX].strip("_") or "image"


def _display_name(name: str, slug: str) -> str:
    base = re.sub(r"\.[a-zA-Z0-9]{1,5}$", "", str(name).strip())
    base = re.sub(r"[_\-.]+", " ", base).strip()
    if not base:
        base = slug.replace("_", " ")
    return " ".join(w[:1].upper() + w[1:] for w in base.split())[:60] or "Image"


def _update_index(entry: dict) -> None:
    """Append or replace this slug's entry in index.json (atomic-ish write)."""
    with _index_lock:
        images = []
        try:
            data = json.loads(INDEX_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("images"), list):
                images = [
                    e for e in data["images"]
                    if isinstance(e, dict) and e.get("id") != entry["id"]
                ]
        except (OSError, ValueError):
            pass  # missing or corrupt index -> start fresh
        images.append(entry)
        tmp = INDEX_PATH.with_suffix(".json.tmp")
        tmp.write_text(
            json.dumps({"images": images}, indent=2), encoding="utf-8"
        )
        tmp.replace(INDEX_PATH)


def process_image(name: str, raw: bytes) -> dict:
    """Full sync pipeline: bytes in -> PNG on disk + index entry + result dict.

    Callable directly (verification scripts run it without the server).
    Raises PIL.UnidentifiedImageError for data that isn't an image.
    """
    from PIL import Image

    t0 = time.perf_counter()
    img = Image.open(io.BytesIO(raw))
    img.load()
    img = img.convert("RGBA")
    src_size = img.size

    bg_removed = False
    bg_ms = 0
    remove_fn, session = _get_rembg()
    if remove_fn is not None:
        try:
            t_bg = time.perf_counter()
            cut = remove_fn(img, session=session).convert("RGBA")
            bg_ms = round((time.perf_counter() - t_bg) * 1000)
            # An empty alpha channel means the matting found nothing usable —
            # fall back to the raw image rather than projecting a blank.
            if cut.size == img.size and cut.getchannel("A").getbbox():
                img = cut
                bg_removed = True
        except Exception:
            log.exception("background removal failed — using raw image")

    # Crop to the alpha bbox with 4% padding on each side.
    bbox = img.getchannel("A").getbbox()
    if bbox:
        left, top, right, bottom = bbox
        pad_x = max(1, round((right - left) * PAD_FRACTION))
        pad_y = max(1, round((bottom - top) * PAD_FRACTION))
        img = img.crop((
            max(0, left - pad_x),
            max(0, top - pad_y),
            min(img.width, right + pad_x),
            min(img.height, bottom + pad_y),
        ))

    if max(img.size) > MAX_SIDE:
        img.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)

    slug = _slugify(name)
    display = _display_name(name, slug)
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    out_path = IMAGES_DIR / f"{slug}.png"
    img.save(out_path, "PNG")

    entry = {
        "id": slug,
        "name": display,
        "file": f"{slug}.png",
        "width": img.width,
        "height": img.height,
        "bg_removed": bg_removed,
        "v": int(time.time()),  # cache-buster: /assets/ is HTTP-cached a week
    }
    _update_index(entry)

    return {
        "slug": slug,
        "name": display,
        "file": f"images/{slug}.png",
        "width": img.width,
        "height": img.height,
        "source_size": list(src_size),
        "bg_removed": bg_removed,
        "bg_ms": bg_ms,
        "total_ms": round((time.perf_counter() - t0) * 1000),
    }


async def _toast(level: str, text: str) -> None:
    try:
        await bus.publish("toast", {"level": level, "text": text})
    except Exception:
        log.exception("toast publish failed")


@router.post("/api/image2holo")
async def image2holo(payload: dict, request: Request):
    if not _pin_ok(request):
        return JSONResponse({"error": "access code required"}, status_code=401)
    if not isinstance(payload, dict):
        return JSONResponse({"error": "JSON body required"}, status_code=400)

    name = str(payload.get("name") or "image").strip()[:120] or "image"
    data = payload.get("data")
    if not isinstance(data, str) or not data.strip():
        return JSONResponse({"error": "no image data"}, status_code=400)
    if data.lstrip().startswith("data:"):  # tolerate full data URLs
        data = data.split(",", 1)[-1]
    try:
        raw = base64.b64decode(data, validate=False)
    except (ValueError, TypeError):
        return JSONResponse({"error": "invalid base64 image data"}, status_code=400)
    if not raw:
        return JSONResponse({"error": "empty image data"}, status_code=400)
    if len(raw) > MAX_DECODED_BYTES:
        await _toast("warn", "Image too large to hologramize (25 MB max).")
        return JSONResponse({"error": "image exceeds 25 MB"}, status_code=413)

    from PIL import UnidentifiedImageError

    try:
        result = await asyncio.to_thread(process_image, name, raw)
    except UnidentifiedImageError:
        await _toast("warn", f"{name} isn't a readable image.")
        return JSONResponse({"error": "unrecognized image format"}, status_code=422)
    except Exception:
        log.exception("image2holo pipeline failed for %s", name)
        await _toast("error", f"Hologramize failed for {name}.")
        return JSONResponse({"error": "processing failed"}, status_code=500)

    object_id = f"img:{result['slug']}"
    note = "" if result["bg_removed"] else " (background removal unavailable — raw image)"
    await _toast("info", f"Projecting {result['name']}{note}")
    await bus.publish("hologram.load", {"object": object_id})
    log.info(
        "hologramized %s -> %s (%dx%d, bg_removed=%s, %d ms)",
        name, object_id, result["width"], result["height"],
        result["bg_removed"], result["total_ms"],
    )
    return {"ok": True, "object": object_id, **result}
