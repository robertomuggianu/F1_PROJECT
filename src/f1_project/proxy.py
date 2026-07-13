from __future__ import annotations

import hashlib
import json
import os
import ssl
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Callable
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import certifi


SESSION_RESOURCES = {
    "drivers": "drivers",
    "results": "session_result",
    "laps": "laps",
    "weather": "weather",
    "pit": "pit",
    "control": "race_control",
    "stints": "stints",
    "intervals": "intervals",
    "grid": "starting_grid",
    "overtakes": "overtakes",
}

HTTPS_CONTEXT = ssl.create_default_context(cafile=certifi.where())


def verified_urlopen(request: Request, timeout: float):
    """Open HTTPS requests with a portable, maintained CA bundle.

    Some Windows MSYS Python installations do not ship the cert.pem referenced
    by OpenSSL. Certifi keeps verification enabled without depending on that
    machine-specific file.
    """

    return urlopen(request, timeout=timeout, context=HTTPS_CONTEXT)


@dataclass(frozen=True, slots=True)
class ProxyResponse:
    payload: bytes
    status: int
    cached: bool = False
    stale: bool = False


@dataclass(frozen=True, slots=True)
class CacheEntry:
    expires_at: float
    stale_until: float
    response: ProxyResponse


class ResponseCache:
    """Thread-safe TTL/LRU cache with an optional persistent stale layer."""

    def __init__(
        self,
        max_entries: int = 512,
        cache_dir: Path | None = None,
        clock: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
    ) -> None:
        self.max_entries = max_entries
        self.cache_dir = cache_dir
        self._clock = clock
        self._wall_clock = wall_clock
        self._items: OrderedDict[str, CacheEntry] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str, *, allow_stale: bool = False) -> ProxyResponse | None:
        with self._lock:
            entry = self._items.get(key) or self._load(key)
            if entry is None:
                return None

            now = self._clock()
            if entry.expires_at > now:
                self._items.move_to_end(key)
                response = entry.response
                return ProxyResponse(response.payload, response.status, cached=True)

            if allow_stale and entry.stale_until > now:
                self._items.move_to_end(key)
                response = entry.response
                return ProxyResponse(response.payload, response.status, cached=True, stale=True)

            if entry.stale_until <= now:
                self._items.pop(key, None)
                self._delete_file(key)
            return None

    def put(
        self,
        key: str,
        response: ProxyResponse,
        ttl: float,
        stale_ttl: float = 7 * 24 * 60 * 60,
    ) -> None:
        with self._lock:
            now = self._clock()
            entry = CacheEntry(now + ttl, now + max(ttl, stale_ttl), response)
            self._items[key] = entry
            self._items.move_to_end(key)
            while len(self._items) > self.max_entries:
                self._items.popitem(last=False)
            self._write(key, response, ttl, stale_ttl)

    def _path(self, key: str) -> Path | None:
        if self.cache_dir is None:
            return None
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        return self.cache_dir / f"{digest}.cache"

    def _load(self, key: str) -> CacheEntry | None:
        path = self._path(key)
        if path is None or not path.is_file():
            return None
        try:
            header_bytes, payload = path.read_bytes().split(b"\n", 1)
            header = json.loads(header_bytes)
            now_wall = self._wall_clock()
            now = self._clock()
            entry = CacheEntry(
                now + (float(header["expires_at"]) - now_wall),
                now + (float(header["stale_until"]) - now_wall),
                ProxyResponse(payload, int(header["status"])),
            )
            self._items[key] = entry
            return entry
        except (OSError, ValueError, KeyError, json.JSONDecodeError):
            return None

    def _write(
        self,
        key: str,
        response: ProxyResponse,
        ttl: float,
        stale_ttl: float,
    ) -> None:
        path = self._path(key)
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            now = self._wall_clock()
            header = json.dumps(
                {
                    "status": response.status,
                    "expires_at": now + ttl,
                    "stale_until": now + max(ttl, stale_ttl),
                },
                separators=(",", ":"),
            ).encode("utf-8")
            temporary = path.with_suffix(".tmp")
            temporary.write_bytes(header + b"\n" + response.payload)
            temporary.replace(path)
        except OSError:
            # The in-memory cache still works when the user cache directory is read-only.
            return

    def _delete_file(self, key: str) -> None:
        path = self._path(key)
        if path is None:
            return
        try:
            path.unlink(missing_ok=True)
        except OSError:
            return


class RequestRateLimiter:
    """Strict rolling-window limiter for OpenF1 request starts.

    The second and minute quotas are enforced independently. A request is
    admitted only when it fits in both rolling windows, so an initial burst can
    never leak extra requests into the first minute.
    """

    def __init__(
        self,
        per_second: int = 2,
        per_minute: int = 27,
        safety_delay: float = 0.05,
        clock: Callable[[], float] = time.monotonic,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        if per_second < 1 or per_minute < 1:
            raise ValueError("I limiti devono essere maggiori di zero")
        self.per_second = per_second
        self.per_minute = per_minute
        self.safety_delay = max(0.0, safety_delay)
        self._clock = clock
        self._sleeper = sleeper
        self._second_window: deque[float] = deque()
        self._minute_window: deque[float] = deque()
        self._blocked_until = 0.0
        self._lock = threading.Lock()

    def acquire(self) -> None:
        while True:
            with self._lock:
                now = self._clock()
                self._discard_expired(self._second_window, now - 1.0)
                self._discard_expired(self._minute_window, now - 60.0)

                waits = [max(0.0, self._blocked_until - now)]
                if len(self._second_window) >= self.per_second:
                    waits.append(self._second_window[0] + 1.0 - now)
                if len(self._minute_window) >= self.per_minute:
                    waits.append(self._minute_window[0] + 60.0 - now)

                wait_for = max(waits)
                if wait_for <= 0:
                    self._second_window.append(now)
                    self._minute_window.append(now)
                    return

            self._sleeper(max(self.safety_delay, wait_for + self.safety_delay))

    def penalize(self, seconds: float) -> None:
        with self._lock:
            self._blocked_until = max(self._blocked_until, self._clock() + seconds)

    @staticmethod
    def _discard_expired(window: deque[float], cutoff: float) -> None:
        while window and window[0] <= cutoff:
            window.popleft()


class NoopRateLimiter:
    def acquire(self) -> None:
        return

    def penalize(self, seconds: float) -> None:
        return


class OpenF1Proxy:
    """Cached OpenF1 proxy with request coalescing and admission control.

    Network calls remain concurrent after admission. Only their start time is
    paced, so a slow upstream response never holds a global request lock.
    """

    def __init__(
        self,
        base_url: str,
        timeout: float = 25.0,
        cache: ResponseCache | None = None,
        opener=verified_urlopen,
        rate_limits_enabled: bool = True,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        default_cache_dir = _default_cache_dir() if rate_limits_enabled else None
        self.cache = cache or ResponseCache(cache_dir=default_cache_dir)
        self._opener = opener
        self._rate_limits_enabled = rate_limits_enabled
        self._limiters: dict[str, RequestRateLimiter | NoopRateLimiter] = {}
        self._limiters_lock = threading.Lock()
        self._inflight: dict[str, threading.Event] = {}
        self._inflight_lock = threading.Lock()

    def fetch(
        self,
        url: str,
        headers: dict[str, str],
        ttl: float = 30.0,
        stale_ttl: float = 7 * 24 * 60 * 60,
    ) -> ProxyResponse:
        cache_key = self._cache_key(url, headers)
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached

        with self._inflight_lock:
            event = self._inflight.get(cache_key)
            owner = event is None
            if owner:
                event = self._inflight[cache_key] = threading.Event()

        assert event is not None
        if not owner:
            if not event.wait(self.timeout + 90):
                raise TimeoutError("Timeout in attesa della richiesta OpenF1 condivisa")
            cached = self.cache.get(cache_key, allow_stale=True)
            if cached is not None:
                return cached
            return self.fetch(url, headers, ttl, stale_ttl)

        limiter = self._limiter(headers)
        try:
            for attempt in range(2):
                limiter.acquire()
                try:
                    result = self._request(url, headers)
                except HTTPError as exc:
                    if exc.code != 429:
                        raise
                    stale = self.cache.get(cache_key, allow_stale=True)
                    if stale is not None:
                        return stale
                    if attempt == 1:
                        raise
                    limiter.penalize(_retry_after(exc))
                    continue

                if 200 <= result.status < 300:
                    self.cache.put(cache_key, result, ttl, stale_ttl)
                return result
        finally:
            with self._inflight_lock:
                self._inflight.pop(cache_key, None)
                event.set()

        raise RuntimeError("Richiesta OpenF1 non completata")

    def aggregate_session(
        self,
        session_key: int,
        headers: dict[str, str],
        *,
        live: bool = False,
        resources: Iterable[str] | None = None,
    ) -> ProxyResponse:
        ttl = 5.0 if live else 6 * 60 * 60
        stale_ttl = 3 * 60 if live else 7 * 24 * 60 * 60
        selected = (
            [(name, SESSION_RESOURCES[name]) for name in resources]
            if resources is not None
            else list(SESSION_RESOURCES.items())
        )

        def fetch_resource(item: tuple[str, str]) -> tuple[str, object, ProxyResponse]:
            name, endpoint = item
            url = f"{self.base_url}/{endpoint}?session_key={session_key}"
            response = self.fetch(url, headers, ttl=ttl, stale_ttl=stale_ttl)
            return name, json.loads(response.payload.decode("utf-8")), response

        with ThreadPoolExecutor(max_workers=min(3, max(1, len(selected)))) as executor:
            results = list(executor.map(fetch_resource, selected))

        data = {name: value for name, value, _ in results}
        responses = [response for _, _, response in results]
        stale = any(response.stale for response in responses)
        cached = all(response.cached for response in responses)
        payload = json.dumps(
            {
                "data": data,
                "meta": {
                    "cache": "stale" if stale else "fresh",
                    "resources": [name for name, _ in selected],
                },
            },
            separators=(",", ":"),
        ).encode("utf-8")
        return ProxyResponse(payload, 200, cached=cached, stale=stale)

    def _request(self, url: str, headers: dict[str, str]) -> ProxyResponse:
        with self._opener(Request(url, headers=headers), timeout=self.timeout) as response:
            return ProxyResponse(response.read(), response.status)

    def _limiter(self, headers: dict[str, str]) -> RequestRateLimiter | NoopRateLimiter:
        if not self._rate_limits_enabled:
            return NoopRateLimiter()
        identity = self._identity(headers)
        with self._limiters_lock:
            limiter = self._limiters.get(identity)
            if limiter is None:
                # Keep a 10%+ safety margin below OpenF1's documented tiers.
                limits = (5, 54) if headers.get("Authorization") else (2, 27)
                limiter = self._limiters[identity] = RequestRateLimiter(*limits)
            return limiter

    @classmethod
    def _cache_key(cls, url: str, headers: dict[str, str]) -> str:
        return f"{url}\n{cls._identity(headers)}"

    @staticmethod
    def _identity(headers: dict[str, str]) -> str:
        authorization = headers.get("Authorization", "").encode("utf-8")
        return hashlib.sha256(authorization).hexdigest() if authorization else "anonymous"


def _default_cache_dir() -> Path:
    root = os.getenv("LOCALAPPDATA")
    if root:
        return Path(root) / "F1Pulse" / "cache" / "openf1"
    return Path.home() / ".cache" / "f1-pulse" / "openf1"


def _retry_after(error: HTTPError) -> float:
    value = error.headers.get("Retry-After") if error.headers else None
    try:
        return max(1.0, min(60.0, float(value)))
    except (TypeError, ValueError):
        return 10.0
