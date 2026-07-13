from email.message import Message
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import pytest

from f1_project.api import OpenF1Client, OpenF1ConnectionError, OpenF1RateLimitError


def test_api_distinguishes_rate_limit():
    headers = Message()
    headers["Retry-After"] = "7"
    error = HTTPError("https://example.test", 429, "limited", headers, None)

    with patch("f1_project.api.urlopen", side_effect=error):
        with pytest.raises(OpenF1RateLimitError) as caught:
            OpenF1Client(base_url="https://example.test").get_drivers(1)

    assert caught.value.retry_after == "7"


def test_api_distinguishes_connection_error():
    with patch("f1_project.api.urlopen", side_effect=URLError("offline")):
        with pytest.raises(OpenF1ConnectionError):
            OpenF1Client(base_url="https://example.test").get_drivers(1)

