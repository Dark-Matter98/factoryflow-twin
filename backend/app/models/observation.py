"""Time and identity rules shared by the floor and legacy Bay 04 receivers."""
import re
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from typing import Annotated

from pydantic import AwareDatetime, BeforeValidator, StringConstraints

Identifier = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
WindowId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,80}$")]


def explicit_zone(value: object) -> str:
    if not isinstance(value, str) or not re.search(r"(?:[Zz]|[+-]\d{2}:?\d{2})$", value):
        raise ValueError("Use a timestamp with an explicit UTC offset or Z.")
    return value


EventTime = Annotated[AwareDatetime, BeforeValidator(explicit_zone)]


def utc(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="microseconds")


def check_window(start: datetime, end: datetime, times: Iterable[datetime]) -> None:
    start, end = start.astimezone(timezone.utc), end.astimezone(timezone.utc)
    if not timedelta(0) < end - start <= timedelta(days=1):
        raise ValueError("Choose a continuous production window of up to 24 hours.")
    if any(not start <= stamp.astimezone(timezone.utc) <= end for stamp in times):
        raise ValueError("Every event must fall within the submitted production window.")
