from __future__ import annotations

import json
import hashlib
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Callable
from urllib.request import Request, urlopen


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


@dataclass(frozen=True, slots=True)
class ProxyResponse:
    payload: bytes
    status: int
    cached: bool = False


class ResponseCache:
    """Small thread-safe TTL/LRU cache for successful upstream responses."""

    def __init__(self, max_entries: int = 256, clock: Callable[[], float] = time.monotonic) -> None:
        self.max_entries = max_entries
        self._clock = clock
        self._items: OrderedDict[str, tuple[float, ProxyResponse]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> ProxyResponse | None:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                return None
            expires_at, response = item
            if expires_at <= self._clock():
                del self._items[key]
                return None
            self._items.move_to_end(key)
            return ProxyResponse(response.payload, response.status, cached=True)

    def put(self, key: str, response: ProxyResponse, ttl: float) -> None:
        with self._lock:
            self._items[key] = (self._clock() + ttl, response)
            self._items.move_to_end(key)
            while len(self._items) > self.max_entries:
                self._items.popitem(last=False)


class OpenF1Proxy:
    """Concurrent OpenF1 proxy with caching and per-request coalescing.

    Only identical in-flight requests wait for one another. Different resources are
    never serialized behind a process-wide lock.
    """

    def __init__(
        self,
        base_url: str,
        timeout: float = 25.0,
        cache: ResponseCache | None = None,
        opener=urlopen,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.cache = cache or ResponseCache()
        self._opener = opener
        self._inflight: dict[str, threading.Event] = {}
        self._inflight_lock = threading.Lock()

    def fetch(self, url: str, headers: dict[str, str], ttl: float = 5.0) -> ProxyResponse:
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
            if not event.wait(self.timeout + 2):
                raise TimeoutError("Timeout in attesa della richiesta OpenF1 condivisa")
            cached = self.cache.get(cache_key)
            if cached is not None:
                return cached
            # The owner failed: retry independently so callers receive the real error.
            return self.fetch(url, headers, ttl)

        try:
            with self._opener(Request(url, headers=headers), timeout=self.timeout) as response:
                result = ProxyResponse(response.read(), response.status)
            if 200 <= result.status < 300:
                self.cache.put(cache_key, result, ttl)
            return result
        finally:
            with self._inflight_lock:
                self._inflight.pop(cache_key, None)
                event.set()

    def aggregate_session(self, session_key: int, headers: dict[str, str]) -> ProxyResponse:
        def fetch_resource(item: tuple[str, str]) -> tuple[str, object]:
            name, endpoint = item
            url = f"{self.base_url}/{endpoint}?session_key={session_key}"
            response = self.fetch(url, headers, ttl=5.0)
            return name, json.loads(response.payload.decode("utf-8"))

        with ThreadPoolExecutor(max_workers=len(SESSION_RESOURCES)) as executor:
            data = dict(executor.map(fetch_resource, SESSION_RESOURCES.items()))
        payload = json.dumps({"data": data}, separators=(",", ":")).encode("utf-8")
        return ProxyResponse(payload, 200)

    @staticmethod
    def _cache_key(url: str, headers: dict[str, str]) -> str:
        # Keep authenticated and anonymous representations isolated.
        authorization = headers.get("Authorization", "").encode("utf-8")
        identity = hashlib.sha256(authorization).hexdigest() if authorization else "anonymous"
        return f"{url}\n{identity}"
