from __future__ import annotations

import json
import mimetypes
import os
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit

from .proxy import OpenF1Proxy, SESSION_RESOURCES


STATIC_DIR = Path(__file__).with_name("web")
OPENF1_BASE_URL = "https://api.openf1.org/v1"
ALLOWED_ENDPOINTS = {
    "car_data",
    "championship_drivers",
    "championship_teams",
    "drivers",
    "intervals",
    "laps",
    "location",
    "meetings",
    "overtakes",
    "pit",
    "position",
    "race_control",
    "sessions",
    "session_result",
    "starting_grid",
    "stints",
    "team_radio",
    "weather",
}
PROXY = OpenF1Proxy(OPENF1_BASE_URL)


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "F1Pulse/1.0"

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        parsed = urlsplit(self.path)
        if parsed.path == "/api/session":
            self._session_aggregate(parsed)
            return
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
            self._json_error(404, "unsupported_endpoint", "Endpoint OpenF1 non supportato")
            return

        params = parse_qsl(parsed.query, keep_blank_values=True)
        url = f"{OPENF1_BASE_URL}/{endpoint}"
        if params:
            url += "?" + urlencode(params, doseq=True)

        headers = _upstream_headers(self.headers.get("X-OpenF1-Token"))

        try:
            response = PROXY.fetch(
                url,
                headers,
                ttl=_cache_ttl(endpoint, params),
                stale_ttl=_stale_ttl(params),
            )
        except HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            if exc.code == 429:
                detail = "Limite richieste OpenF1 raggiunto. Attendi qualche secondo e riprova."
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            self._json_error(
                exc.code,
                "rate_limit" if exc.code == 429 else "upstream_error",
                detail or "Errore OpenF1",
                retry_after,
            )
            return
        except (URLError, TimeoutError) as exc:
            self._json_error(502, "connection_error", f"OpenF1 non raggiungibile: {exc}")
            return

        self.send_response(response.status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(response.payload)))
        self.send_header("Cache-Control", "private, max-age=2")
        self.send_header("X-Cache", _cache_status(response))
        self.end_headers()
        self.wfile.write(response.payload)

    def _session_aggregate(self, parsed) -> None:
        params = dict(parse_qsl(parsed.query, keep_blank_values=True))
        try:
            session_key = int(params.get("session_key", ""))
        except ValueError:
            self._json_error(400, "invalid_request", "session_key deve essere un intero")
            return
        headers = _upstream_headers(self.headers.get("X-OpenF1-Token"))
        live = params.get("live") == "1"
        requested = list(
            dict.fromkeys(
                name.strip()
                for name in params.get("resources", "").split(",")
                if name.strip()
            )
        )
        invalid = sorted(set(requested) - set(SESSION_RESOURCES))
        if invalid:
            self._json_error(
                400,
                "invalid_request",
                f"Risorse sessione non supportate: {', '.join(invalid)}",
            )
            return
        try:
            response = PROXY.aggregate_session(
                session_key,
                headers,
                live=live,
                resources=requested or None,
            )
        except HTTPError as exc:
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            code = "rate_limit" if exc.code == 429 else "upstream_error"
            message = (
                "Limite richieste OpenF1 raggiunto."
                if exc.code == 429
                else "Errore OpenF1 durante l'aggregazione."
            )
            self._json_error(exc.code, code, message, retry_after)
            return
        except (URLError, TimeoutError) as exc:
            self._json_error(502, "connection_error", f"OpenF1 non raggiungibile: {exc}")
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(response.payload)))
        self.send_header("Cache-Control", "private, max-age=2")
        self.send_header("X-Cache", _cache_status(response))
        self.end_headers()
        self.wfile.write(response.payload)

    def _json_error(
        self,
        status: int,
        code: str,
        message: str,
        retry_after: str | None = None,
    ) -> None:
        error = {"code": code, "message": message}
        if retry_after is not None:
            error["retry_after"] = retry_after
        payload = json.dumps({"error": error}).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format: str, *args: object) -> None:
        return


def _upstream_headers(request_token: str | None = None) -> dict[str, str]:
    headers = {"Accept": "application/json", "User-Agent": "F1-Pulse-Dashboard/1.0"}
    token = request_token or os.getenv("OPENF1_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _cache_ttl(endpoint: str, params: list[tuple[str, str]]) -> float:
    values = dict(params)
    if values.get("session_key") == "latest":
        return 2.0
    if endpoint in {"meetings", "sessions", "drivers"}:
        return 60 * 60
    if any(key.startswith("date<") for key in values):
        return 6 * 60 * 60
    return 5 * 60


def _stale_ttl(params: list[tuple[str, str]]) -> float:
    values = dict(params)
    if values.get("session_key") == "latest":
        return 3 * 60
    return 7 * 24 * 60 * 60


def _cache_status(response) -> str:
    if response.stale:
        return "STALE"
    return "HIT" if response.cached else "MISS"


def run_dashboard(
    host: str = "127.0.0.1",
    port: int = 8765,
    open_browser: bool = True,
) -> None:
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
