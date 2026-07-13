import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from email.message import Message
from urllib.error import HTTPError

from f1_project.proxy import OpenF1Proxy, ProxyResponse, RequestRateLimiter, ResponseCache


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


class FakeClock:
    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


def test_proxy_caches_successful_response():
    calls = []

    def opener(request, timeout):
        calls.append((request.full_url, timeout))
        return FakeResponse(b'[{"driver_number":16}]')

    proxy = OpenF1Proxy("https://example.test/v1", opener=opener, rate_limits_enabled=False)
    first = proxy.fetch("https://example.test/v1/drivers?session_key=1", {}, ttl=30)
    second = proxy.fetch("https://example.test/v1/drivers?session_key=1", {}, ttl=30)

    assert first.cached is False
    assert second.cached is True
    assert first.payload == second.payload
    assert len(calls) == 1


def test_cache_expires_entries():
    now = [10.0]
    cache = ResponseCache(clock=lambda: now[0])
    proxy = OpenF1Proxy(
        "https://example.test/v1",
        cache=cache,
        opener=lambda *_args, **_kwargs: FakeResponse(),
        rate_limits_enabled=False,
    )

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

    proxy = OpenF1Proxy("https://example.test/v1", opener=opener, rate_limits_enabled=False)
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

    proxy = OpenF1Proxy("https://example.test/v1", opener=opener, rate_limits_enabled=False)
    response = proxy.aggregate_session(123, {})
    body = json.loads(response.payload)

    assert set(body["data"]) == {"drivers", "results", "laps", "weather", "pit", "control", "stints", "intervals", "grid", "overtakes"}
    assert body["data"]["results"] == [{"resource": "session_result"}]


def test_session_aggregation_fetches_only_requested_resources():
    calls = []

    def opener(request, timeout):
        endpoint = request.full_url.split("/")[-1].split("?")[0]
        calls.append(endpoint)
        return FakeResponse(json.dumps([{"resource": endpoint}]).encode())

    proxy = OpenF1Proxy("https://example.test/v1", opener=opener, rate_limits_enabled=False)
    response = proxy.aggregate_session(123, {}, resources=["drivers", "laps"])
    body = json.loads(response.payload)

    assert set(body["data"]) == {"drivers", "laps"}
    assert set(calls) == {"drivers", "laps"}
    assert body["meta"]["resources"] == ["drivers", "laps"]


def test_stale_cache_survives_process_restart(tmp_path):
    monotonic = [10.0]
    wall = [1_000.0]
    key = "https://example.test/v1/laps?session_key=1\nanonymous"
    first = ResponseCache(
        cache_dir=tmp_path,
        clock=lambda: monotonic[0],
        wall_clock=lambda: wall[0],
    )
    first.put(key, ProxyResponse(b"[1]", 200), ttl=2, stale_ttl=100)

    monotonic[0] = 20.0
    wall[0] = 1_003.0
    restarted = ResponseCache(
        cache_dir=tmp_path,
        clock=lambda: monotonic[0],
        wall_clock=lambda: wall[0],
    )
    response = restarted.get(key, allow_stale=True)

    assert response is not None
    assert response.payload == b"[1]"
    assert response.stale is True


def test_rate_limiter_never_exceeds_the_rolling_second_limit():
    clock = FakeClock()
    limiter = RequestRateLimiter(
        per_second=3,
        per_minute=100,
        safety_delay=0.01,
        clock=clock,
        sleeper=clock.sleep,
    )

    starts = []
    for _ in range(10):
        limiter.acquire()
        starts.append(clock.now)

    for current in starts:
        assert sum(current - 1.0 < started <= current for started in starts) <= 3


def test_rate_limiter_never_exceeds_the_rolling_minute_limit():
    clock = FakeClock()
    limiter = RequestRateLimiter(
        per_second=100,
        per_minute=30,
        safety_delay=0.01,
        clock=clock,
        sleeper=clock.sleep,
    )

    starts = []
    for _ in range(31):
        limiter.acquire()
        starts.append(clock.now)

    assert starts[:30] == [0.0] * 30
    assert starts[30] >= 60.0
    for current in starts:
        assert sum(current - 60.0 < started <= current for started in starts) <= 30


def test_rate_limiter_applies_a_shared_retry_after_cooldown():
    clock = FakeClock()
    limiter = RequestRateLimiter(
        per_second=100,
        per_minute=100,
        safety_delay=0.01,
        clock=clock,
        sleeper=clock.sleep,
    )

    limiter.penalize(7)
    limiter.acquire()

    assert clock.now >= 7


def test_proxy_retries_a_rate_limit_response_once():
    calls = 0
    headers = Message()
    headers["Retry-After"] = "0"

    def opener(request, timeout):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise HTTPError(request.full_url, 429, "limited", headers, None)
        return FakeResponse(b"[]")

    proxy = OpenF1Proxy(
        "https://example.test/v1",
        opener=opener,
        rate_limits_enabled=False,
    )

    response = proxy.fetch("https://example.test/v1/laps?session_key=1", {})

    assert response.status == 200
    assert calls == 2
