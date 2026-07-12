from __future__ import annotations

import json
import mimetypes
import os
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import Request, urlopen


STATIC_DIR = Path(__file__).with_name("web")
OPENF1_BASE_URL = "https://api.openf1.org/v1"
ALLOWED_ENDPOINTS = {
    "car_data", "championship_drivers", "championship_teams", "drivers",
    "intervals", "laps", "location", "meetings", "overtakes", "pit",
    "position", "race_control", "sessions", "session_result", "starting_grid",
    "stints", "team_radio", "weather",
}
_api_lock = threading.Lock()
_last_api_call = 0.0


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "F1Pulse/1.0"

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        parsed = urlsplit(self.path)
        if parsed.path.startswith("/api/openf1/"):
            self._proxy_openf1(parsed)
            return
        self._serve_static(parsed.path)

    def _serve_static(self, path: str) -> None:
        relative = "index.html" if path in {"", "/"} else path.lstrip("/")
        target = (STATIC_DIR / relative).resolve()
        try:
            target.relative_to(STATIC_DIR.resolve())
        except ValueError:
            self.send_error(403)
            return
        if not target.is_file():
            self.send_error(404)
            return
        content = target.read_bytes()
        mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", f"{mime}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def _proxy_openf1(self, parsed) -> None:
        endpoint = parsed.path.rsplit("/", 1)[-1]
        if endpoint not in ALLOWED_ENDPOINTS:
            self._json_error(404, "Endpoint OpenF1 non supportato")
            return

        params = parse_qsl(parsed.query, keep_blank_values=True)
        url = f"{OPENF1_BASE_URL}/{endpoint}"
        if params:
            url += "?" + urlencode(params, doseq=True)

        headers = {"Accept": "application/json", "User-Agent": "F1-Pulse-Dashboard/1.0"}
        token = self.headers.get("X-OpenF1-Token") or os.getenv("OPENF1_TOKEN")
        if token:
            headers["Authorization"] = f"Bearer {token}"

        try:
            payload, status = _fetch_openf1(url, headers)
        except HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            if exc.code == 429:
                detail = "Limite richieste OpenF1 raggiunto. Attendi qualche secondo e riprova."
            self._json_error(exc.code, detail or "Errore OpenF1")
            return
        except (URLError, TimeoutError) as exc:
            self._json_error(502, f"OpenF1 non raggiungibile: {exc}")
            return

        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def _json_error(self, status: int, message: str) -> None:
        payload = json.dumps({"error": message}).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format: str, *args: object) -> None:
        return


def _fetch_openf1(url: str, headers: dict[str, str]) -> tuple[bytes, int]:
    """Serialize API calls and retry rate limits to be a polite OpenF1 client."""
    global _last_api_call
    with _api_lock:
        elapsed = time.monotonic() - _last_api_call
        if elapsed < 0.4:
            time.sleep(0.4 - elapsed)
        for attempt in range(3):
            try:
                with urlopen(Request(url, headers=headers), timeout=25) as response:
                    payload = response.read()
                    _last_api_call = time.monotonic()
                    return payload, response.status
            except HTTPError as exc:
                _last_api_call = time.monotonic()
                if exc.code != 429 or attempt == 2:
                    raise
                try:
                    retry_after = float(exc.headers.get("Retry-After", 1.5 * (attempt + 1)))
                except (TypeError, ValueError):
                    retry_after = 1.5 * (attempt + 1)
                time.sleep(min(retry_after, 8.0))
    raise RuntimeError("Richiesta OpenF1 non completata")


def run_dashboard(host: str = "127.0.0.1", port: int = 8765, open_browser: bool = True) -> None:
    server = ThreadingHTTPServer((host, port), DashboardHandler)
    url = f"http://{host}:{port}"
    print(f"F1 Pulse disponibile su {url} — premi Ctrl+C per arrestare.")
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
