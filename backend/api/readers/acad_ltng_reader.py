"""Reader for tab-separated ACAD lightning data."""

from pathlib import Path

from .acad_format import COLUMNS, UNITS, read_records, strike_time
from .base import Reader, PointResult


class AcadLtngReader(Reader):
    """Read ACAD lightning data as points."""

    format_name = "acad_ltng"

    def can_read(self, path: Path) -> bool:
        return path.suffix in (".txt", ".tsv", ".ltg", ".ltng")

    async def read_points(
        self, path: Path, var_map: dict[str, str], bbox: tuple | None = None,
    ) -> PointResult:
        with path.open(encoding="ascii", newline="") as stream:
            points = read_records(stream)
        valid_time = strike_time(points[0]).strftime("%Y-%m-%dT%H:%M:%SZ")
        has_leading_field = any("acad_leading_field" in point for point in points)
        if bbox is not None:
            lo_min, la_min, lo_max, la_max = bbox
            points = [p for p in points if lo_min <= p["lon"] <= lo_max
                      and la_min <= p["lat"] <= la_max]
        for point in points:
            for generic, column in var_map.items():
                if column in point:
                    point[generic] = point[column]
        return PointResult(
            source_type="acad_ltng", valid_time=valid_time, points=points,
            metadata={
                "columns": (["acad_leading_field"] if has_leading_field else []) + COLUMNS,
                "units": ([""] if has_leading_field else []) + UNITS,
            },
        )
