from __future__ import annotations

import json
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import urlopen


class OpenF1Error(RuntimeError):
    """Base error for OpenF1 client failures."""


class OpenF1ConnectionError(OpenF1Error):
    """Raised when the API cannot be reached."""


class OpenF1NoDataError(OpenF1Error):
    """Raised when the API answers but there is no useful data."""


class OpenF1RateLimitError(OpenF1Error):
    """Raised when OpenF1 rejects a request because of its rate limit."""

    def __init__(self, message: str, retry_after: str | None = None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


class OpenF1Client:
    """Tiny wrapper around the public OpenF1 API."""

    def __init__(self, base_url: str = "https://api.openf1.org/v1", timeout: float = 10.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def get_latest_session(self) -> dict[str, Any]:
        sessions = self._get("sessions", params={"session_key": "latest"})
        if not sessions:
            msg = "Nessuna sessione trovata sull'API OpenF1."
            raise OpenF1NoDataError(msg)
        return sessions[0]

    def get_drivers(self, session_key: int) -> list[dict[str, Any]]:
        return self._get("drivers", params={"session_key": session_key})

    def get_positions(self, session_key: int) -> list[dict[str, Any]]:
        return self._get("position", params={"session_key": session_key})

    def get_weather(self, session_key: int) -> list[dict[str, Any]]:
        return self._get("weather", params={"session_key": session_key})

    def _get(self, resource: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        query = f"?{urlencode(params)}" if params else ""
        url = f"{self.base_url}/{resource}{query}"

        try:
            with urlopen(url, timeout=self.timeout) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except HTTPError as exc:
            if exc.code == 429:
                retry_after = exc.headers.get("Retry-After") if exc.headers else None
                msg = "Limite richieste OpenF1 raggiunto. Riprova più tardi."
                raise OpenF1RateLimitError(msg, retry_after) from exc
            msg = f"Errore HTTP OpenF1 ({exc.code}) su '{resource}'."
            raise OpenF1Error(msg) from exc
        except URLError as exc:
            msg = "Impossibile raggiungere OpenF1. Controlla connessione o disponibilita del servizio."
            raise OpenF1ConnectionError(msg) from exc

        if not isinstance(payload, list):
            msg = f"Risposta inattesa da OpenF1 per '{resource}'."
            raise OpenF1Error(msg)
        return payload
