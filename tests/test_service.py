import pytest

from f1_project.api import OpenF1NoDataError
from f1_project.service import F1LiveService


class FakeClient:
    def get_latest_session(self):
        return {
            "session_key": 9999,
            "session_name": "Race",
            "meeting_name": "Italian Grand Prix",
            "country_name": "Italy",
            "location": "Monza",
            "date_start": "2026-09-06T13:00:00Z",
            "session_type": "Race",
        }

    def get_drivers(self, session_key: int):
        assert session_key == 9999
        return [
            {
                "driver_number": 16,
                "first_name": "Charles",
                "last_name": "Leclerc",
                "team_name": "Ferrari",
            },
            {
                "driver_number": 1,
                "first_name": "Max",
                "last_name": "Verstappen",
                "team_name": "Red Bull Racing",
            },
        ]

    def get_positions(self, session_key: int):
        assert session_key == 9999
        return [
            {"driver_number": 16, "position": 2, "date": "2026-09-06T13:15:00Z"},
            {"driver_number": 16, "position": 1, "date": "2026-09-06T13:20:00Z"},
            {"driver_number": 1, "position": 1, "date": "2026-09-06T13:10:00Z"},
            {"driver_number": 1, "position": 2, "date": "2026-09-06T13:20:00Z"},
        ]

    def get_weather(self, session_key: int):
        assert session_key == 9999
        return [
            {"date": "2026-09-06T13:10:00Z", "air_temperature": 24.5, "track_temperature": 31.0, "humidity": 40},
            {"date": "2026-09-06T13:20:00Z", "air_temperature": 25.0, "track_temperature": 32.5, "humidity": 38},
        ]


def test_fetch_dashboard_data_builds_sorted_standings():
    service = F1LiveService(client=FakeClient())

    data = service.fetch_dashboard_data()

    assert data.session.meeting_name == "Italian Grand Prix"
    assert data.weather.air_temperature == 25.0
    assert [item.full_name for item in data.standings] == ["Charles Leclerc", "Max Verstappen"]
    assert [item.position for item in data.standings] == [1, 2]


class FakeEmptyClient(FakeClient):
    def get_drivers(self, session_key: int):
        assert session_key == 9999
        return []

    def get_positions(self, session_key: int):
        assert session_key == 9999
        return []

    def get_weather(self, session_key: int):
        assert session_key == 9999
        return []


def test_fetch_dashboard_data_raises_when_latest_session_has_no_data():
    service = F1LiveService(client=FakeEmptyClient())

    with pytest.raises(OpenF1NoDataError, match="non ci sono dati disponibili"):
        service.fetch_dashboard_data()
