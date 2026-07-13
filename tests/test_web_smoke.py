import json
import threading
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import urlopen

from f1_project.proxy import ProxyResponse
from f1_project.web_server import DashboardHandler


class FakeProxy:
    def aggregate_session(self, session_key, headers):
        payload = json.dumps({"data": {"drivers": [{"driver_number": 16}], "laps": []}}).encode()
        return ProxyResponse(payload, 200)


@contextmanager
def running_server(monkeypatch):
    monkeypatch.setattr("f1_project.web_server.PROXY", FakeProxy())
    server = ThreadingHTTPServer(("127.0.0.1", 0), DashboardHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_frontend_and_es_modules_are_served(monkeypatch):
    with running_server(monkeypatch) as base_url:
        index = urlopen(f"{base_url}/", timeout=2).read().decode()
        app = urlopen(f"{base_url}/app.js", timeout=2).read().decode()
        api_client = urlopen(f"{base_url}/core/api-client.js", timeout=2).read().decode()

    assert '<script type="module" src="/app.js"></script>' in index
    assert "from './core/api-client.js'" in app
    assert "export async function aggregateSession" in api_client


def test_aggregated_api_smoke(monkeypatch):
    with running_server(monkeypatch) as base_url:
        response = urlopen(f"{base_url}/api/session?session_key=42", timeout=2)
        body = json.loads(response.read())

    assert response.status == 200
    assert body["data"]["drivers"][0]["driver_number"] == 16


def test_api_errors_are_structured(monkeypatch):
    with running_server(monkeypatch) as base_url:
        try:
            urlopen(f"{base_url}/api/session?session_key=not-a-number", timeout=2)
        except HTTPError as error:
            status = error.code
            body = json.loads(error.read())
        else:
            raise AssertionError("La richiesta non valida doveva fallire")

    assert status == 400
    assert body["error"]["code"] == "invalid_request"
