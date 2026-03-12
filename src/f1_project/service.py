from __future__ import annotations

from typing import Any

from .api import OpenF1Client, OpenF1NoDataError
from .models import DashboardData, DriverStanding, SessionInfo, WeatherInfo


class F1LiveService:
    def __init__(self, client: OpenF1Client | None = None) -> None:
        self.client = client or OpenF1Client()

    def fetch_dashboard_data(self) -> DashboardData:
        session_payload = self.client.get_latest_session()
        session_key = int(session_payload["session_key"])

        drivers = self.client.get_drivers(session_key)
        positions = self.client.get_positions(session_key)
        weather = self.client.get_weather(session_key)

        if not drivers and not positions and not weather:
            msg = "OpenF1 e raggiungibile, ma al momento non ci sono dati disponibili per la sessione piu recente."
            raise OpenF1NoDataError(msg)

        return DashboardData(
            session=self._parse_session(session_payload),
            weather=self._parse_weather(weather),
            standings=self._build_standings(drivers, positions),
        )

    def _parse_session(self, payload: dict[str, Any]) -> SessionInfo:
        return SessionInfo(
            name=str(payload.get("session_name", "Sessione sconosciuta")),
            meeting_name=str(payload.get("meeting_name", "Meeting sconosciuto")),
            country_name=str(payload.get("country_name", "Paese sconosciuto")),
            location=str(payload.get("location", "Localita sconosciuta")),
            date_start=str(payload.get("date_start", "N/D")),
            status=str(payload.get("session_type", "Unknown")),
        )

    def _parse_weather(self, payload: list[dict[str, Any]]) -> WeatherInfo:
        if not payload:
            return WeatherInfo()

        latest = max(payload, key=lambda item: item.get("date", ""))
        return WeatherInfo(
            air_temperature=_safe_float(latest.get("air_temperature")),
            track_temperature=_safe_float(latest.get("track_temperature")),
            rainfall=latest.get("rainfall"),
            humidity=_safe_float(latest.get("humidity")),
        )

    def _build_standings(
        self,
        drivers_payload: list[dict[str, Any]],
        positions_payload: list[dict[str, Any]],
    ) -> list[DriverStanding]:
        drivers_by_number = {
            int(driver["driver_number"]): driver
            for driver in drivers_payload
            if driver.get("driver_number") is not None
        }

        latest_positions: dict[int, dict[str, Any]] = {}
        for item in positions_payload:
            number = item.get("driver_number")
            if number is None:
                continue

            driver_number = int(number)
            current = latest_positions.get(driver_number)
            if current is None or str(item.get("date", "")) > str(current.get("date", "")):
                latest_positions[driver_number] = item

        standings: list[DriverStanding] = []
        for driver_number, item in latest_positions.items():
            driver = drivers_by_number.get(driver_number, {})
            position = int(item.get("position", 999))
            standings.append(
                DriverStanding(
                    position=position,
                    driver_number=driver_number,
                    full_name=_driver_name(driver, driver_number),
                    team_name=str(driver.get("team_name", "Unknown")),
                    gap_to_leader=_gap_label(position),
                )
            )

        standings.sort(key=lambda item: (item.position, item.full_name))
        return standings


def _driver_name(driver: dict[str, Any], driver_number: int) -> str:
    first_name = str(driver.get("first_name", "")).strip()
    last_name = str(driver.get("last_name", "")).strip()
    full_name = f"{first_name} {last_name}".strip()
    return full_name or str(driver.get("full_name") or f"Driver #{driver_number}")


def _gap_label(position: int) -> str:
    if position <= 1:
        return "Leader"
    return f"+{position - 1} pos"


def _safe_float(value: Any) -> float | None:
    if value in (None, ""):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None
