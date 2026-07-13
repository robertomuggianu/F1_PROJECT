import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from f1_project.proxy import OpenF1Proxy, ResponseCache


class FakeResponse:
    def __init__(self, payload=b"[]", status=200):
        self.payload = payload
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self):
        return self.payload


def test_proxy_caches_successful_response():
    calls = []

    def opener(request, timeout):
        calls.append((request.full_url, timeout))
        return FakeResponse(b'[{"driver_number":16}]')

    proxy = OpenF1Proxy("https://example.test/v1", opener=opener)
    first = proxy.fetch("https://example.test/v1/drivers?session_key=1", {}, ttl=30)
    second = proxy.fetch("https://example.test/v1/drivers?session_key=1", {}, ttl=30)

    assert first.cached is False
    assert second.cached is True
    assert first.payload == second.payload
    assert len(calls) == 1


def test_cache_expires_entries():
    now = [10.0]
    cache = ResponseCache(clock=lambda: now[0])
    proxy = OpenF1Proxy("https://example.test/v1", cache=cache, opener=lambda *_args, **_kwargs: FakeResponse())

    proxy.fetch("https://example.test/v1/weather?session_key=1", {}, ttl=2)
    assert cache.get("https://example.test/v1/weather?session_key=1\nanonymous") is not None
    now[0] = 12.1
    assert cache.get("https://example.test/v1/weather?session_key=1\nanonymous") is None


def test_different_requests_are_not_globally_serialized():
    barrier = threading.Barrier(2)
    active = 0
    max_active = 0
    guard = threading.Lock()

    def opener(request, timeout):
        nonlocal active, max_active
        with guard:
            active += 1
            max_active = max(max_active, active)
        barrier.wait(timeout=1)
        time.sleep(0.01)
        with guard:
            active -= 1
        return FakeResponse()

    proxy = OpenF1Proxy("https://example.test/v1", opener=opener)
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [
            executor.submit(proxy.fetch, "https://example.test/v1/laps?session_key=1", {}),
            executor.submit(proxy.fetch, "https://example.test/v1/weather?session_key=1", {}),
        ]
        [future.result() for future in futures]

    assert max_active == 2


def test_session_aggregation_returns_named_resources():
    def opener(request, timeout):
        endpoint = request.full_url.split("/")[-1].split("?")[0]
        return FakeResponse(json.dumps([{"resource": endpoint}]).encode())

    proxy = OpenF1Proxy("https://example.test/v1", opener=opener)
    response = proxy.aggregate_session(123, {})
    body = json.loads(response.payload)

    assert set(body["data"]) == {"drivers", "results", "laps", "weather", "pit", "control", "stints", "intervals", "grid", "overtakes"}
    assert body["data"]["results"] == [{"resource": "session_result"}]
