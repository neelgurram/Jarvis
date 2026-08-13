"""Launch the JARVIS host server:  python run.py

Runs uvicorn in a background thread and shows a system-tray icon so the host's
presence is visible and quittable — closing the app WINDOW does not stop him
(by design: he keeps listening for other devices and standby wake-word), so
the tray icon's "Quit JARVIS" is the actual off switch. Falls back to the old
blocking behavior if pystray/Pillow aren't installed — that's optional, never
a startup requirement.
"""
import threading
import webbrowser

import uvicorn

from server.config import settings


def _tray_icon_image():
    from PIL import Image, ImageDraw

    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((6, 6, 58, 58), outline=(31, 168, 201, 255), width=5)
    d.ellipse((20, 20, 44, 44), fill=(124, 235, 255, 255))
    return img


def main() -> None:
    config = uvicorn.Config(
        "server.main:app",
        host=settings.host,
        port=settings.port,
        log_level="info",
    )
    server = uvicorn.Server(config)

    try:
        import pystray

        from server import main as server_main
    except ImportError:
        server.run()  # no tray deps — run exactly as before, blocking
        return

    server_main.set_server_handle(server)
    thread = threading.Thread(target=server.run, name="jarvis-host", daemon=True)
    thread.start()

    def _open(icon=None, item=None):
        webbrowser.open(f"http://127.0.0.1:{settings.port}/")

    def _quit(icon, item):
        server.should_exit = True
        icon.stop()

    icon = pystray.Icon(
        "jarvis",
        _tray_icon_image(),
        "J.A.R.V.I.S. — online",
        menu=pystray.Menu(
            pystray.MenuItem("Open JARVIS", _open, default=True),
            pystray.MenuItem("Quit JARVIS", _quit),
        ),
    )
    icon.run()  # blocks until Quit; the host thread stops via should_exit
    thread.join(timeout=5)  # let uvicorn finish its own graceful shutdown


if __name__ == "__main__":
    main()
