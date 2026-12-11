"""Parse tab-separated ACAD lightning records."""

import csv
import math
from datetime import datetime, timezone
from typing import TextIO

COLUMNS = [
    "year", "month", "day", "hour", "minute", "second", "nanosecond",
    "lat", "lon", "peak_current", "multiplicity", "num_sensors", "dof",
    "error_ellipse_angle", "error_ellipse_semi_major_axis",
    "error_ellipse_semi_minor_axis", "chi_squared", "rise_time",
    "peak_to_zero_time", "max_rate_of_rise", "cloud_indicator",
    "angle_indicator", "signal_indicator", "timing_indicator",
]
UNITS = [
    "", "", "", "", "", "", "", "degN", "degE", "kiloAmps", "", "", "",
    "deg", "km", "km", "", "microseconds", "microseconds",
    "kA/microseconds", "", "", "", "",
]
INTEGER_FIELDS = {
    "year", "month", "day", "hour", "minute", "second", "nanosecond",
    "multiplicity", "num_sensors", "dof", "cloud_indicator",
    "angle_indicator", "signal_indicator", "timing_indicator",
}


def strike_time(point: dict) -> datetime:
    """Return the individual strike time at PostgreSQL's microsecond precision."""
    ns = point["nanosecond"]
    if not 0 <= ns < 1_000_000_000:
        raise ValueError(f"nanosecond out of range: {ns}")
    return datetime(
        point["year"], point["month"], point["day"], point["hour"],
        point["minute"], point["second"], ns // 1000, tzinfo=timezone.utc,
    )


def read_records(stream: TextIO) -> list[dict]:
    """Read 24-column records or 25-column records with a leading ACAD field."""
    points = []
    for line, fields in enumerate(csv.reader(stream, delimiter="\t"), 1):
        if not fields:
            raise ValueError(f"line {line}: empty record")
        try:
            if len(fields) == len(COLUMNS) + 1:
                leading = int(fields.pop(0))
            elif len(fields) == len(COLUMNS):
                leading = None
            else:
                raise ValueError(f"expected 24 or 25 columns, got {len(fields)}")
            point = {
                name: int(value) if name in INTEGER_FIELDS else float(value)
                for name, value in zip(COLUMNS, fields)
            }
            if leading is not None:
                point["acad_leading_field"] = leading
            if not all(math.isfinite(value) for value in point.values()):
                raise ValueError("non-finite value")
            if not -90 <= point["lat"] <= 90 or not -180 <= point["lon"] <= 180:
                raise ValueError("coordinates out of range")
            strike_time(point)
        except ValueError as exc:
            raise ValueError(f"line {line}: {exc}") from exc
        points.append(point)
    if not points:
        raise ValueError("empty ACAD product")
    return points
