"""DB-backed profile observation endpoints.

Serves vertical profile observations from the `profiles` TimescaleDB hypertable.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import math
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse

from ..sources.registry import SOURCES
from ..services.profiles_sql import query_profiles, most_recent_time
from ..services.points_sql import query_points
from ..utils.time_helper import _parse_key_to_dt
from backend.ingest_pipelines.common.profiles import vad_profile_to_vertical_profile

router = APIRouter(tags=["DB Profiles"])


def _parse_bbox(bbox_str: Optional[str]) -> Optional[tuple[float, float, float, float]]:
    """Parse a comma-separated geographic bounding box."""
    if not bbox_str:
        return None
    try:
        parts = [float(x) for x in bbox_str.split(",")]
        if len(parts) != 4:
            return None
        return tuple(parts)  # type: ignore[return-value]
    except ValueError:
        return None


def _to_iso(dt: datetime) -> str:
    """Convert the input to iso."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dlat = p2 - p1
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlon / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _surface_uv_ms(props: dict) -> tuple[Optional[float], Optional[float]]:
    speed_kt = props.get("sknt")
    direction_deg = props.get("drct")
    try:
        speed_kt = float(speed_kt)
        direction_deg = float(direction_deg)
    except (TypeError, ValueError):
        return None, None
    if not math.isfinite(speed_kt) or not math.isfinite(direction_deg):
        return None, None
    speed_ms = speed_kt * 0.5144444444
    radians = math.radians(direction_deg)
    u = -speed_ms * math.sin(radians)
    v = -speed_ms * math.cos(radians)
    return u, v


def _nearest_surface_anchor(
    *,
    profile_lat: float,
    profile_lon: float,
    profile_valid_time: datetime,
    metar_rows: list[dict],
    max_km: float = 120.0,
    max_minutes: float = 90.0,
) -> Optional[dict]:
    best: Optional[dict] = None
    best_score: Optional[float] = None
    for row in metar_rows:
        lat = row.get("lat")
        lon = row.get("lon")
        valid_time = row.get("valid_time")
        props = row.get("properties") or {}
        if not isinstance(valid_time, datetime):
            continue
        if lat is None or lon is None:
            continue
        u, v = _surface_uv_ms(props)
        if u is None or v is None:
            continue
        distance_km = _haversine_km(profile_lat, profile_lon, float(lat), float(lon))
        delta_min = abs((valid_time - profile_valid_time).total_seconds()) / 60.0
        if distance_km > max_km or delta_min > max_minutes:
            continue
        score = distance_km + (delta_min * 0.8)
        if best_score is None or score < best_score:
            best_score = score
            best = {
                "source": "SAO",
                "station_id": row.get("station_id"),
                "valid_time": _to_iso(valid_time),
                "distance_km": distance_km,
                "time_delta_minutes": delta_min,
                "u_ms": u,
                "v_ms": v,
                "sknt": props.get("sknt"),
                "drct": props.get("drct"),
            }
    return best


@router.get("/{source_id}")
async def get_db_profiles(
    source_id: str,
    center: Optional[str] = Query(None, description="ISO 8601 or YYYYMMDD_HHMM center time"),
    window_minutes: Optional[int] = Query(None, ge=1, le=4320),
    before_minutes: Optional[int] = Query(None, ge=0, le=4320),
    after_minutes: Optional[int] = Query(None, ge=0, le=4320),
    start: Optional[str] = Query(None, description="Explicit start datetime"),
    end: Optional[str] = Query(None, description="Explicit end datetime"),
    bbox: Optional[str] = Query(None, description="lon_min,lat_min,lon_max,lat_max"),
    station_id: Optional[str] = Query(None, description="Exact station identifier"),
    most_recent_only: Optional[bool] = Query(None, description="Override source most-recent-only behavior"),
    limit: int = Query(5000, ge=1, le=200000),
):
    """Return profile observations in a time window as JSON."""

    src = SOURCES.get(source_id.upper())
    src_before = getattr(src, "before_minutes", None)
    src_after = getattr(src, "after_minutes", None)
    src_use_most_recent = getattr(src, "use_most_recent_filter", False)
    src_most_recent_by = getattr(src, "most_recent_by", "station_id")
    resolved_most_recent = src_use_most_recent if most_recent_only is None else most_recent_only

    if start and end:
        t_start = _parse_key_to_dt(start)
        t_end = _parse_key_to_dt(end)
        if t_start is None or t_end is None:
            raise HTTPException(422, "Cannot parse start/end times")
    else:
        if center:
            center_dt = _parse_key_to_dt(center)
            if center_dt is None:
                raise HTTPException(422, f"Cannot parse center time '{center}'")
        else:
            center_dt = await most_recent_time(source_id.upper())
            if center_dt is None:
                raise HTTPException(404, f"No profile data for source '{source_id}'")

        if center_dt.tzinfo is None:
            center_dt = center_dt.replace(tzinfo=timezone.utc)

        # Priority:
        # 1) explicit before/after query params
        # 2) symmetric window_minutes query param
        # 3) source defaults (before_minutes/after_minutes)
        # 4) final fallback to symmetric +/-180
        if before_minutes is not None or after_minutes is not None:
            b = before_minutes if before_minutes is not None else (src_before if src_before is not None else 180)
            a = after_minutes if after_minutes is not None else (src_after if src_after is not None else 0)
            t_start = center_dt - timedelta(minutes=b)
            t_end = center_dt + timedelta(minutes=a)
        elif window_minutes is not None:
            delta = timedelta(minutes=window_minutes)
            t_start = center_dt - delta
            t_end = center_dt + delta
        elif src_before is not None or src_after is not None:
            b = src_before if src_before is not None else 180
            a = src_after if src_after is not None else 0
            t_start = center_dt - timedelta(minutes=b)
            t_end = center_dt + timedelta(minutes=a)
        else:
            delta = timedelta(minutes=180)
            t_start = center_dt - delta
            t_end = center_dt + delta

    parsed_bbox = _parse_bbox(bbox)

    try:
        rows = await query_profiles(
            source_id=source_id.upper(),
            start=t_start,
            end=t_end,
            bbox=parsed_bbox,
            limit=limit,
            most_recent_only=bool(resolved_most_recent),
            most_recent_by=src_most_recent_by,
            station_id=station_id,
        )
    except Exception as exc:
        raise HTTPException(500, f"DB query failed: {exc}")

    metar_rows: list[dict] = []
    if source_id.upper() == "VAD_PROFILE" and rows:
        try:
            metar_rows = await query_points(
                source_id="SAO",
                start=t_start - timedelta(minutes=120),
                end=t_end + timedelta(minutes=120),
                limit=10000,
                most_recent=False,
                fields=["sknt", "drct"],
            )
        except Exception:
            metar_rows = []

    features = []
    diagnostic_catalog: dict[str, dict] = {}
    for row in rows:
        vt = row["valid_time"]
        vt_str = _to_iso(vt) if isinstance(vt, datetime) else str(vt)
        metadata = row.get("metadata", {}) or {}
        props = {
            "station_id": row.get("station_id"),
            "valid_time": vt_str,
            "profile": row.get("profile", {}),
            **metadata,
        }
        if source_id.upper() == "VAD_PROFILE":
            row_valid_time = row["valid_time"]
            if isinstance(row_valid_time, datetime):
                if row_valid_time.tzinfo is None:
                    row_valid_time = row_valid_time.replace(tzinfo=timezone.utc)
            else:
                row_valid_time = t_start
            anchor = _nearest_surface_anchor(
                profile_lat=float(row["lat"]),
                profile_lon=float(row["lon"]),
                profile_valid_time=row_valid_time,
                metar_rows=metar_rows,
            )
            canonical = vad_profile_to_vertical_profile(
                row.get("profile", {}) or {},
                station_id=str(row.get("station_id") or ""),
                valid_time=vt_str,
                latitude=row["lat"],
                longitude=row["lon"],
                station_elevation_m=metadata.get("station_elevation_m"),
                metadata=metadata,
                surface_wind_anchor=anchor,
            )
            props["vertical_profile"] = canonical.to_dict()
            if anchor is not None:
                props["surface_wind_anchor"] = anchor
            props["valid_time"] = (row["valid_time"].isoformat() if isinstance(row["valid_time"], datetime) else vt_str)
            for entry in canonical.diagnostic_sets:
                name = str(entry.get("name") or "")
                if not name or name in diagnostic_catalog:
                    continue
                diagnostic_catalog[name] = {
                    "recipe": entry.get("recipe"),
                    "units": entry.get("units"),
                    "kind": entry.get("kind"),
                    "layer": entry.get("layer"),
                }

        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [row["lon"], row["lat"]]},
            "properties": props,
        })

    return JSONResponse({
        "type": "FeatureCollection",
        "metadata": {
            "source_id": source_id.upper(),
            "start_time": _to_iso(t_start),
            "end_time": _to_iso(t_end),
            "count": len(features),
            "window_minutes": window_minutes,
            "before_minutes": before_minutes if before_minutes is not None else src_before,
            "after_minutes": after_minutes if after_minutes is not None else src_after,
            "most_recent_only": bool(resolved_most_recent),
            "most_recent_by": src_most_recent_by,
            "bbox": bbox or "none",
            "diagnostics": {
                "catalog": list(diagnostic_catalog.values()),
                "names": list(diagnostic_catalog.keys()),
                "surface_anchor_enabled": source_id.upper() == "VAD_PROFILE",
                "planned": [
                    {
                        "recipe": "vad.surface_anchor.metar.v1",
                        "intent": "Attach nearest-in-space/time METAR surface wind to VAD profiles for low-level anchoring.",
                    },
                    {
                        "recipe": "vad.compare.sfcoa_hrrr.v1",
                        "intent": "Compare SfcOA-HRRR and VAD winds by layer and valid time.",
                    },
                ] if source_id.upper() == "VAD_PROFILE" else [],
            },
        },
        "features": features,
    })
