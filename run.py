"""Launch the JARVIS host server:  python run.py"""
import uvicorn

from server.config import settings

if __name__ == "__main__":
    uvicorn.run(
        "server.main:app",
        host=settings.host,
        port=settings.port,
        log_level="info",
    )
