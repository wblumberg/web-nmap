"""Canonical vertical-profile contract for backend weather ingestion.

The contract is storage-independent: DB, Zarr, Parquet, JSON, and binary
transport adapters should all normalize to these types or their JSON form.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable, Mapping, Optional, Protocol
import math


SCHEMA_VERSION = "vertical-profile-v1"


@dataclass(frozen=True)
class ProfileIdentity:
    profile_id: str
    revision: str
    source_id: str
    kind: str


@dataclass(frozen=True)
class ProfileTimes:
    valid_time: str
    observation_time: Optional[str] = None
    launch_time: Optional[str] = None
    publication_time: Optional[str] = None
    cycle_time: Optional[str] = None
    forecast_hour: Optional[int] = None


@dataclass(frozen=True)
class ProfileLocation:
    station_id: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    station_elevation_m: Optional[float] = None


@dataclass(frozen=True)
class VariableArray:
    unit: str
    values: tuple[Optional[float], ...]
    validity: tuple[bool, ...]

    def to_dict(self) -> dict:
        return {
            "unit": self.unit,
            "values": list(self.values),
            "validity": list(self.validity),
        }


@dataclass(frozen=True)
class ProfileSampleSet:
    name: str
    coordinate_name: str
    coordinate_unit: str
    coordinate_values: tuple[Optional[float], ...]
    coordinate_validity: tuple[bool, ...]
    variables: Mapping[str, VariableArray]
    level_types: tuple[Optional[str], ...] = ()
    derived: tuple[tuple[str, ...], ...] = ()
    segment_breaks: tuple[int, ...] = ()

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "coordinate": {
                "name": self.coordinate_name,
                "unit": self.coordinate_unit,
                "values": list(self.coordinate_values),
                "validity": list(self.coordinate_validity),
            },
            "variables": {name: array.to_dict() for name, array in self.variables.items()},
            "level_types": list(self.level_types),
            "derived": [list(names) for names in self.derived],
            "segment_breaks": list(self.segment_breaks),
        }


@dataclass(frozen=True)
class ProfileProvenance:
    decoder: str
    input_sha256: Optional[str] = None
    table_versions: tuple[str, ...] = ()
    source_revision: Optional[str] = None
    source_report: Optional[dict] = None

    def to_dict(self) -> dict:
        return {
            "decoder": self.decoder,
            "input_sha256": self.input_sha256,
            "table_versions": list(self.table_versions),
            "source_revision": self.source_revision,
            "source_report": self.source_report,
        }


@dataclass(frozen=True)
class ProfileCapabilities:
    thermodynamics: bool = False
    winds: bool = False
    pressure: bool = False
    heights: bool = False

    def to_dict(self) -> dict:
        return {
            "thermodynamics": self.thermodynamics,
            "winds": self.winds,
            "pressure": self.pressure,
            "heights": self.heights,
        }


@dataclass(frozen=True)
class VerticalProfile:
    identity: ProfileIdentity
    times: ProfileTimes
    location: ProfileLocation
    capabilities: ProfileCapabilities
    sample_sets: tuple[ProfileSampleSet, ...]
    provenance: ProfileProvenance
    diagnostic_sets: tuple[dict, ...] = ()
    render_products: tuple[dict, ...] = ()

    def to_dict(self) -> dict:
        return {
            "schema_version": SCHEMA_VERSION,
            "identity": {
                "profile_id": self.identity.profile_id,
                "revision": self.identity.revision,
                "source_id": self.identity.source_id,
                "kind": self.identity.kind,
            },
            "times": {
                "valid_time": self.times.valid_time,
                "observation_time": self.times.observation_time,
                "launch_time": self.times.launch_time,
                "publication_time": self.times.publication_time,
                "cycle_time": self.times.cycle_time,
                "forecast_hour": self.times.forecast_hour,
            },
            "location": {
                "station_id": self.location.station_id,
                "latitude": self.location.latitude,
                "longitude": self.location.longitude,
                "station_elevation_m": self.location.station_elevation_m,
            },
            "capabilities": self.capabilities.to_dict(),
            "sample_sets": [sample_set.to_dict() for sample_set in self.sample_sets],
            "diagnostic_sets": list(self.diagnostic_sets),
            "render_products": list(self.render_products),
            "provenance": self.provenance.to_dict(),
        }


@dataclass(frozen=True)
class ProfileCollection:
    resolved_input_revisions: tuple[str, ...]
    completeness: str
    profiles: tuple[VerticalProfile, ...]

    def to_dict(self) -> dict:
        return {
            "schema_version": SCHEMA_VERSION,
            "resolved_input_revisions": list(self.resolved_input_revisions),
            "completeness": self.completeness,
            "profiles": [profile.to_dict() for profile in self.profiles],
        }


class ProfileAdapter(Protocol):
    """Source-specific adapters produce canonical records without storage knowledge."""

    def to_profiles(self, source: str, reference_time, **kwargs) -> ProfileCollection:
        ...


def _valid(values: Iterable[Optional[float]]) -> tuple[bool, ...]:
    return tuple(value is not None and math.isfinite(float(value)) for value in values)


def _float_or_none(value) -> Optional[float]:
    if value is None:
        return None
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def temp_profile_to_vertical_profile(profile: Mapping) -> VerticalProfile:
    """Normalize an existing TEMP/PILOT decoder record to vertical-profile-v1.

    This adapter intentionally does not merge pressure and height wind data,
    or invent a station location/elevation that the text decoder did not supply.
    """
    import hashlib

    station_id = str(profile["station_id"])
    observation_time = str(profile["observation_time"])
    revision = str(profile["revision"])
    profile_id = hashlib.sha256(
        f"observed-temp:{station_id}:{observation_time}".encode("utf-8")
    ).hexdigest()

    levels = profile.get("levels") or []
    pressure_values = tuple(_float_or_none(row.get("pressure")) for row in levels)
    height_values = tuple(_float_or_none(row.get("height")) for row in levels)
    temperature_values = tuple(_float_or_none(row.get("temperature")) for row in levels)
    dewpoint_values = tuple(_float_or_none(row.get("dewpoint")) for row in levels)
    direction_values = tuple(_float_or_none(row.get("wind_direction")) for row in levels)
    speed_values = tuple(_float_or_none(row.get("wind_speed")) for row in levels)

    sample_sets = []
    has_thermodynamics = any(value is not None for value in temperature_values + dewpoint_values)
    has_pressure_winds = any(value is not None for value in direction_values + speed_values)

    if has_thermodynamics:
        sample_sets.append(ProfileSampleSet(
            name="thermodynamic",
            coordinate_name="pressure",
            coordinate_unit="Pa",
            coordinate_values=pressure_values,
            coordinate_validity=_valid(pressure_values),
            variables={
                "temperature": VariableArray("K", temperature_values, _valid(temperature_values)),
                "dewpoint": VariableArray("K", dewpoint_values, _valid(dewpoint_values)),
                "geopotential_height": VariableArray("m geopotential", height_values, _valid(height_values)),
            },
            level_types=tuple(str(row.get("level_type")) if row.get("level_type") is not None else None for row in levels),
            derived=tuple(tuple(row.get("derived") or ()) for row in levels),
        ))

    if has_pressure_winds:
        sample_sets.append(ProfileSampleSet(
            name="wind-pressure",
            coordinate_name="pressure",
            coordinate_unit="Pa",
            coordinate_values=pressure_values,
            coordinate_validity=_valid(pressure_values),
            variables={
                "wind_direction": VariableArray("degree", direction_values, _valid(direction_values)),
                "wind_speed": VariableArray("m/s", speed_values, _valid(speed_values)),
            },
            level_types=tuple(str(row.get("level_type")) if row.get("level_type") is not None else None for row in levels),
        ))

    height_winds = profile.get("height_winds") or []
    height_wind_values = tuple(_float_or_none(row.get("height")) for row in height_winds)
    height_direction_values = tuple(_float_or_none(row.get("wind_direction")) for row in height_winds)
    height_speed_values = tuple(_float_or_none(row.get("wind_speed")) for row in height_winds)
    if any(value is not None for value in height_direction_values + height_speed_values):
        sample_sets.append(ProfileSampleSet(
            name="wind-height",
            coordinate_name="height",
            coordinate_unit="m geopotential",
            coordinate_values=height_wind_values,
            coordinate_validity=_valid(height_wind_values),
            variables={
                "wind_direction": VariableArray("degree", height_direction_values, _valid(height_direction_values)),
                "wind_speed": VariableArray("m/s", height_speed_values, _valid(height_speed_values)),
            },
            level_types=tuple(str(row.get("level_type")) if row.get("level_type") is not None else None for row in height_winds),
        ))

    units = profile.get("units") or {}
    return VerticalProfile(
        identity=ProfileIdentity(
            profile_id=profile_id,
            revision=revision,
            source_id="observed-temp",
            kind="observed",
        ),
        times=ProfileTimes(valid_time=observation_time, observation_time=observation_time),
        location=ProfileLocation(station_id=station_id),
        capabilities=ProfileCapabilities(
            thermodynamics=has_thermodynamics,
            winds=has_pressure_winds or bool(height_winds),
            pressure=bool(pressure_values),
            heights=bool(height_values) or bool(height_wind_values),
        ),
        sample_sets=tuple(sample_sets),
        provenance=ProfileProvenance(
            decoder=str(profile.get("decoder") or "unknown"),
            input_sha256=profile.get("source_sha256"),
            source_revision=revision,
            source_report={
                "units": units,
                "missing_layers": profile.get("missing_layers") or [],
                "reports": profile.get("reports") or [],
            },
        ),
    )


def vad_profile_to_vertical_profile(
    profile: Mapping,
    *,
    station_id: str,
    valid_time: str,
    latitude: float,
    longitude: float,
    station_elevation_m: Optional[float],
    metadata: Optional[Mapping] = None,
    surface_wind_anchor: Optional[Mapping] = None,
) -> VerticalProfile:
    """Normalize an existing NEXRAD VAD profile JSON into vertical-profile-v1.

    No thermodynamic fields are invented. Altitudes remain MSL because that is
    what the NVW product supplies; AGL layer diagnostics are explicit in
    diagnostic_set layer definitions.
    """
    import hashlib

    metadata = metadata or {}
    variables = profile.get("variables") or {}

    altitude = variables.get("altitude") or {}
    altitude_values_km = altitude.get("values") or []
    altitude_unit = altitude.get("units")
    if altitude_unit == "km":
        height_values = tuple(_float_or_none(value) * 1000.0 if value is not None else None
                              for value in altitude_values_km)
    else:
        height_values = tuple(None for _ in altitude_values_km)

    def converted(name: str, factor: float = 1.0) -> tuple[Optional[float], ...]:
        item = variables.get(name) or {}
        values = item.get("values") or []
        return tuple(_float_or_none(value) * factor if value is not None else None
                     for value in values)

    u_values = converted("u_wind")
    v_values = converted("v_wind")
    direction_values = converted("wind_direction")
    speed_values = converted("wind_speed", 0.5144444444)
    vertical_values = converted("w_wind", 0.01)
    rms_values = converted("rms_speed", 0.5144444444)
    divergence_values = converted("divergence", 0.001)
    range_values = converted("s_range")
    elevation_values = converted("elevation_angle")

    canonical_variables = {
        "u_wind": VariableArray("m/s", u_values, _valid(u_values)),
        "v_wind": VariableArray("m/s", v_values, _valid(v_values)),
        "wind_direction": VariableArray("degree", direction_values, _valid(direction_values)),
        "wind_speed": VariableArray("m/s", speed_values, _valid(speed_values)),
        "vertical_velocity": VariableArray("m/s", vertical_values, _valid(vertical_values)),
        "rms_speed": VariableArray("m/s", rms_values, _valid(rms_values)),
        "divergence": VariableArray("1/s", divergence_values, _valid(divergence_values)),
        "slant_range": VariableArray("km", range_values, _valid(range_values)),
        "elevation_angle": VariableArray("degree", elevation_values, _valid(elevation_values)),
    }

    sample_sets = []
    if any(value is not None for value in u_values + v_values):
        sample_sets.append(ProfileSampleSet(
            name="wind-height",
            coordinate_name="height",
            coordinate_unit="m MSL",
            coordinate_values=height_values,
            coordinate_validity=_valid(height_values),
            variables=canonical_variables,
        ))

    diagnostic_sets = []
    if station_elevation_m is not None and math.isfinite(float(station_elevation_m)):
        base_m = float(station_elevation_m)
        agl_points = []
        for height, u, v in zip(height_values, u_values, v_values):
            if height is None or u is None or v is None:
                continue
            agl_m = float(height) - base_m
            if math.isfinite(agl_m):
                agl_points.append((agl_m, u, v))
        agl_points.sort(key=lambda item: item[0])

        anchor_u = _float_or_none((surface_wind_anchor or {}).get("u_ms"))
        anchor_v = _float_or_none((surface_wind_anchor or {}).get("v_ms"))
        anchor_source = str((surface_wind_anchor or {}).get("source") or "")

        def at_agl(target_m: float) -> tuple[Optional[float], Optional[float], str]:
            if target_m == 0.0 and anchor_u is not None and anchor_v is not None:
                return anchor_u, anchor_v, "surface_anchor"
            for agl_m, u, v in agl_points:
                if abs(agl_m - target_m) < 1e-6:
                    return u, v, "observed"
            for idx in range(1, len(agl_points)):
                z0, u0, v0 = agl_points[idx - 1]
                z1, u1, v1 = agl_points[idx]
                if z0 >= target_m or z1 <= target_m:
                    continue
                dz = z1 - z0
                if dz <= 0.0:
                    return u0, v0, "observed"
                weight = (target_m - z0) / dz
                return (u0 + weight * (u1 - u0), v0 + weight * (v1 - v0), "interpolated")
            return None, None, "missing"

        def in_layer(top_m: float) -> list[tuple[float, float]]:
            return [(u, v) for agl_m, u, v in agl_points if 0.0 <= agl_m <= top_m]

        def append_diagnostic(
            name: str,
            recipe: str,
            status: str,
            top_agl_m: float,
            result_u: Optional[float],
            result_v: Optional[float],
            result_speed: Optional[float],
        ) -> None:
            diagnostic_sets.append({
                "name": name,
                "kind": "derived_local",
                "recipe": recipe,
                "units": "m/s",
                "status": status,
                "computed_at": valid_time,
                "layer": {"reference": "AGL", "bottom_m": 0.0, "top_m": top_agl_m},
                "result": {"u": result_u, "v": result_v, "speed": result_speed},
                "provenance": {
                    "source_id": "VAD_PROFILE",
                    "source_revision": metadata.get("revision"),
                    "profile_format": metadata.get("profile_format") or "nexrad-vad-v2",
                },
            })

        for top_agl_m in (1000.0, 3000.0, 6000.0):
            layer_tag = f"0_{int(top_agl_m // 1000)}km_agl"

            pairs = in_layer(top_agl_m)
            if pairs:
                mean_u = sum(u for u, _ in pairs) / len(pairs)
                mean_v = sum(v for _, v in pairs) / len(pairs)
                mean_speed = math.hypot(mean_u, mean_v)
                mean_status = "ok"
            else:
                mean_u = mean_v = mean_speed = None
                mean_status = "insufficient_coverage"

            append_diagnostic(
                name=f"vad_mean_wind_{layer_tag}",
                recipe="vad.wind.mean.v2",
                status=mean_status,
                top_agl_m=top_agl_m,
                result_u=mean_u,
                result_v=mean_v,
                result_speed=mean_speed,
            )

            bottom_u, bottom_v, bottom_source = at_agl(0.0)
            top_u, top_v, top_source = at_agl(top_agl_m)
            if (
                bottom_u is None or bottom_v is None or
                top_u is None or top_v is None
            ):
                shear_u = shear_v = shear_speed = None
                shear_status = "insufficient_coverage"
            else:
                shear_u = top_u - bottom_u
                shear_v = top_v - bottom_v
                shear_speed = math.hypot(shear_u, shear_v)
                shear_status = "ok"

            append_diagnostic(
                name=f"vad_bulk_shear_{layer_tag}",
                recipe="vad.wind.bulk_shear.v2",
                status=shear_status,
                top_agl_m=top_agl_m,
                result_u=shear_u,
                result_v=shear_v,
                result_speed=shear_speed,
            )
            diagnostic_sets[-1]["anchors"] = {
                "bottom": bottom_source,
                "top": top_source,
                "surface_anchor_source": anchor_source or None,
            }

    source_payload = {
        "profile": profile,
        "station_id": station_id,
        "valid_time": valid_time,
        "latitude": latitude,
        "longitude": longitude,
        "station_elevation_m": station_elevation_m,
        "source_file": metadata.get("source_file"),
        "product_time": metadata.get("product_time"),
    }
    import json
    revision = hashlib.sha256(json.dumps(source_payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()
    profile_id = hashlib.sha256(
        f"VAD_PROFILE:{station_id}:{valid_time}".encode("utf-8")
    ).hexdigest()

    has_winds = bool(sample_sets)
    return VerticalProfile(
        identity=ProfileIdentity(profile_id=profile_id, revision=revision, source_id="VAD_PROFILE", kind="observed"),
        times=ProfileTimes(
            valid_time=valid_time,
            observation_time=valid_time,
            publication_time=(str(metadata.get("product_time")) if metadata.get("product_time") else None),
        ),
        location=ProfileLocation(
            station_id=station_id,
            latitude=latitude,
            longitude=longitude,
            station_elevation_m=station_elevation_m,
        ),
        capabilities=ProfileCapabilities(winds=has_winds, heights=bool(height_values)),
        sample_sets=tuple(sample_sets),
        provenance=ProfileProvenance(
            decoder=str(metadata.get("profile_format") or "nexrad-vad-v2"),
            source_revision=revision,
            source_report={
                "source_file": metadata.get("source_file"),
                "product_time": metadata.get("product_time"),
            },
        ),
        diagnostic_sets=tuple(diagnostic_sets),
    )
