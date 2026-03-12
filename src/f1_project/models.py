from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(slots=True)
class SessionInfo:
    name: str
    meeting_name: str
    country_name: str
    location: str
    date_start: str
    status: str = "Unknown"


@dataclass(slots=True)
class WeatherInfo:
    air_temperature: float | None = None
    track_temperature: float | None = None
    rainfall: bool | None = None
    humidity: float | None = None


@dataclass(slots=True)
class DriverStanding:
    position: int
    driver_number: int
    full_name: str
    team_name: str
    gap_to_leader: str


@dataclass(slots=True)
class DashboardData:
    session: SessionInfo
    weather: WeatherInfo
    standings: list[DriverStanding] = field(default_factory=list)
