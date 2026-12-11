"""Parse NEXRAD VAD products and ingest normalized wind profiles."""

from backend.ingest_pipelines.common import telemetry
import argparse
from datetime import datetime, timezone
import asyncio
import json
import numpy as np
import re
import pandas as pd
import xarray as xr
import os
import calendar
import hashlib
from pathlib import Path
from collections import defaultdict
from metpy.io import Level3File

from backend.ingest_pipelines.observations.vad.writer import ProfileRow, _ingest_rows


COLUMNS = ['ALT', 'U', 'V', 'W', 'DIR', 'SPD', 'RMS', 'DIV', 'SRNG', 'ELEV']
DEFAULT_VAD_DIR = '/data/nexrad/NVW'


def parse_vad_output(file_content):
    """Read one algorithm-output page, ignoring non-data parameter pages.

    Heights are hundreds of feet MSL; slant ranges are nautical miles.
    Keep missing wind components as NaN until JSON serialization.
    """
    lines = file_content.splitlines()
    header_index = next((i for i, line in enumerate(lines)
                         if line.split() == COLUMNS), None)
    if header_index is None:
        return None
    if header_index + 1 >= len(lines):
        raise ValueError('VAD table is missing its units row')
    units = lines[header_index + 1].split()
    expected = ['100ft', 'm/s', 'm/s', 'cm/s', 'deg', 'kts', 'kts', 'E-3/s', 'nm', 'deg']
    if units != expected:
        raise ValueError(f'Unexpected VAD table units: {units}')
    data = []
    for line in lines[header_index + 2:]:
        if not line.strip():
            continue
        values = line.split()
        if len(values) != len(COLUMNS):
            raise ValueError(f'Invalid VAD table row: {line.strip()}')
        data.append(values)
    df = pd.DataFrame(data, columns=COLUMNS)
    for column in COLUMNS:
        df[column] = pd.to_numeric(df[column].replace({'NA': np.nan}), errors='raise')
    # ALT is in 100 feet, not meters. 100 ft = 0.03048 km.
    df['ALT'] *= 0.03048
    df['SRNG'] *= 1.852
    df = df.replace([np.inf, -np.inf], np.nan)
    df = df.dropna(subset=['ALT', 'U', 'V'])
    return df.rename(columns={'ALT': 'ALT_KM_MSL', 'U': 'U_MS', 'V': 'V_MS',
                              'W': 'W_CMS', 'SPD': 'SPD_KTS', 'RMS': 'RMS_KTS',
                              'DIV': 'DIV_E-3/s'}).reset_index(drop=True)


def _normalize_prod_time(raw_time):
    """Normalize prod time."""
    if raw_time is None:
        return None
    if isinstance(raw_time, datetime):
        return raw_time if raw_time.tzinfo else raw_time.replace(tzinfo=timezone.utc)
    return None


def _time_from_filename(filepath, now=None):
    """Return the UTC time encoded by a ``SITE_DDHHMM`` VAD filename.

    Full NVW_SITE_YYYYMMDD_HHMM.nids dates are used directly. For legacy
    names without a month or year, choose the nearest valid
    date among the previous, current, and next UTC months so month/year
    boundaries are handled without relying on file modification times.
    """
    name = os.path.basename(filepath)
    full = re.fullmatch(r'NVW_[A-Za-z0-9]+_(\d{8}_\d{4})\.nids', name)
    if full:
        try:
            return datetime.strptime(full[1], '%Y%m%d_%H%M').replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    match = re.fullmatch(r"[^_]+_(\d{2})(\d{2})(\d{2})(?:\.nids)?", name)
    if match is None:
        return None
    day, hour, minute = (int(value) for value in match.groups())
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    else:
        now = now.astimezone(timezone.utc)

    candidates = []
    for month_offset in (-1, 0, 1):
        month_index = now.year * 12 + now.month - 1 + month_offset
        year, zero_based_month = divmod(month_index, 12)
        month = zero_based_month + 1
        if day > calendar.monthrange(year, month)[1]:
            continue
        try:
            candidates.append(
                datetime(year, month, day, hour, minute, tzinfo=timezone.utc)
            )
        except ValueError:
            return None

    return min(candidates, key=lambda candidate: abs(candidate - now), default=None)


def _recent_files(vad_files, lookback_minutes=20, files_per_station=2, now=None):
    """Choose recent files for each site, newest first.

    Files older than ``lookback_minutes`` or dated in the future are ignored,
    then each station is limited to ``files_per_station`` files.
    """
    if lookback_minutes < 0:
        raise ValueError("lookback_minutes must be zero or greater")
    if files_per_station < 1:
        raise ValueError("files_per_station must be at least one")

    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    else:
        now = now.astimezone(timezone.utc)
    # Filenames have minute precision, so compare them to the current minute
    # rather than accidentally excluding the boundary due to seconds.
    comparison_time = now.replace(second=0, microsecond=0)

    by_site = defaultdict(list)
    for filepath in vad_files:
        basename = os.path.basename(filepath)
        match = re.fullmatch(r"NVW_([A-Za-z0-9]+)_\d{8}_\d{4}\.nids", basename)
        if match is None:
            match = re.fullmatch(r"([^_]+)_\d{6}(?:\.nids)?", basename)
        file_time = _time_from_filename(filepath, now=now)
        if match is None or file_time is None:
            continue
        age_minutes = (comparison_time - file_time).total_seconds() / 60.0
        if age_minutes < 0 or age_minutes > lookback_minutes:
            continue

        site_id = match.group(1)
        by_site[site_id].append((file_time, filepath))

    selected = []
    for site_id in sorted(by_site):
        site_files = sorted(by_site[site_id], reverse=True)
        selected.extend(filepath for _, filepath in site_files[:files_per_station])
    return selected


def get_vad_groups(vad_dir=DEFAULT_VAD_DIR, lookback_minutes=20, files_per_station=2,
                   files=None):
    """Read all algorithm table pages, grouped by radar volume scan time.

    Scan nested LDM site directories. Explicit files bypass recency filtering
    so archived products can be validated or replayed without changing dates.
    """
    directory = Path(vad_dir)
    if files is None:
        if not directory.is_dir():
            raise ValueError(f'VAD directory not found: {directory}')
        candidates = [str(p) for p in directory.rglob('*') if p.is_file()
                      and (p.suffix == '.nids' or re.fullmatch(r'[^_]+_\d{6}', p.name))]
        vad_files = _recent_files(candidates, lookback_minutes, files_per_station)
        print(f'Selected {len(vad_files)} recent file(s) from {len(candidates)} '
              f'candidate(s) in {directory}; lookback={lookback_minutes} minutes, '
              f'limit={files_per_station} per station.')
    else:
        vad_files = [str(p) for p in files]
    telemetry.enable('input_bytes')
    groups = defaultdict(dict)
    failures = 0
    for filepath in vad_files:
        try:
            telemetry.input_file(filepath)
            product = Level3File(filepath)
            if product.product_name != 'VAD Wind Profile':
                raise ValueError(f'Expected VAD Wind Profile, got {product.product_name}')
            pages = [parse_vad_output(page) for page in product.tab_pages or []]
            pages = [page for page in pages if page is not None and not page.empty]
            if not pages:
                # Clear-air or failed VAD solutions can legitimately have no winds.
                print(f'No usable VAD winds in {filepath}')
                continue
            profile = pd.concat(pages, ignore_index=True).sort_values('ALT_KM_MSL', kind='stable')
            profile = profile.reset_index(drop=True)
            metadata = product.metadata or {}
            scan_time = _normalize_prod_time(metadata.get('vol_time'))
            if scan_time is None:
                scan_time = _time_from_filename(filepath)
            if scan_time is None:
                raise ValueError('Missing scan timestamp in product and filename')
            product_time = _normalize_prod_time(metadata.get('prod_time'))
            groups[scan_time][product.siteID] = {
                'latitude': product.lat, 'longitude': product.lon,
                # Level3 product-description radar height is feet MSL.
                'altitude': product.height * 0.3048,
                'data': profile, 'source_file': str(filepath),
                'product_time': product_time.isoformat() if product_time else '',
            }
            print(f'Read {product.siteID} @ {scan_time.isoformat()}: '
                  f'{len(profile)} levels from {len(pages)} table page(s)')
        except Exception as exc:
            failures += 1
            print(f'Failed to read {filepath}: {exc}')
    if failures:
        # Fail visibly instead of letting cron report a successful incomplete run.
        raise ValueError(f'{failures} VAD file(s) failed; no rows written; retry after checking inputs')
    return [(groups[scan_time], scan_time) for scan_time in sorted(groups)]


def _build_dataset(vad_data, date):
    """Build dataset."""
    variable_mapping = {
        'ALT_KM_MSL': ('altitude', 'km'),
        'U_MS': ('u_wind', 'm/s'),
        'V_MS': ('v_wind', 'm/s'),
        'W_CMS': ('w_wind', 'cm/s'),
        'DIR': ('wind_direction', 'degrees'),
        'SPD_KTS': ('wind_speed', 'knots'),
        'RMS_KTS': ('rms_speed', 'knots'),
        'DIV_E-3/s': ('divergence', '1e-3/s'),
        'SRNG': ('s_range', 'km'),
        'ELEV': ('elevation_angle', 'degrees')
    }
    site_ids = []
    latitudes = []
    longitudes = []
    altitudes = []
    profiles = []
    for site_id, site_data in vad_data.items():
        site_ids.append(site_id)
        latitudes.append(site_data['latitude'])
        longitudes.append(site_data['longitude'])
        altitudes.append(site_data['altitude'])
        profiles.append(site_data['data'])
    if not profiles:
        return None
    max_levels = max(profile.shape[0] for profile in profiles)
    padded_profiles = []
    for profile in profiles:
        padded_profile = profile.reindex(range(max_levels)).fillna(np.nan)
        padded_profiles.append(padded_profile)
    data_vars = {}
    for column in padded_profiles[0].columns:
        new_name, unit = variable_mapping[column]
        data_vars[new_name] = xr.DataArray(
            np.array([profile[column].values for profile in padded_profiles]),
            dims=('site', 'vertical_level'),
            attrs={'units': unit}
        )
    ds = xr.Dataset(
        data_vars,
        coords={
            'site': site_ids,
            'latitude': ('site', latitudes),
            'longitude': ('site', longitudes),
            'elevation': ('site', altitudes),
            'source_file': ('site', [vad_data[site].get('source_file', '') for site in site_ids]),
            'product_time': ('site', [vad_data[site].get('product_time', '') for site in site_ids]),
            'vertical_level': range(max_levels)
        }
    )
    ds.attrs['Summary'] = "File contains all the NEXRAD VAD VWP data for a specific time."
    ds.attrs['time_matching'] = date.strftime("%Y-%m-%d %H:%M:%S UTC")
    ds.attrs['source'] = "Nexrad Level 3 data from the National Weather Service"
    ds.attrs['institution'] = "National Weather Service"
    ds.attrs['Conventions'] = "CF-1.8"
    ds.attrs['date_created'] = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    ds.attrs['references'] = "https://www.ncdc.noaa.gov/data-access/radar-data/nexrad-products"
    ds.attrs['datastream'] = 'Unidata THREDDS Server'
    ds.attrs['contact'] = 'greg.blumberg@millersville.edu'
    return ds


def _dataset_to_profile_rows(ds, source_id):
    """Convert a VAD dataset into database profile rows."""
    rows = []
    valid_time = None
    if 'time_matching' in ds.attrs:
        try:
            valid_time = datetime.strptime(
                str(ds.attrs['time_matching']).replace(" UTC", ""),
                "%Y-%m-%d %H:%M:%S",
            ).replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    if valid_time is None:
        raise ValueError("VAD dataset has no valid observation time")

    site_ids = ds['site'].values.tolist() if 'site' in ds.coords else []
    if not site_ids:
        return rows

    lat_vals = ds['latitude'].values if 'latitude' in ds.coords else None
    lon_vals = ds['longitude'].values if 'longitude' in ds.coords else None
    elev_vals = ds['elevation'].values if 'elevation' in ds.coords else None
    vertical_levels = ds['vertical_level'].values.tolist() if 'vertical_level' in ds.coords else []
    data_var_names = list(ds.data_vars.keys())

    attrs = {}
    for key, value in ds.attrs.items():
        if isinstance(value, (str, int, float, bool)):
            attrs[key] = value
        else:
            attrs[key] = str(value)

    for idx, site in enumerate(site_ids):
        lat = float(lat_vals[idx]) if lat_vals is not None else None
        lon = float(lon_vals[idx]) if lon_vals is not None else None
        if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue

        profile = {
            'vertical_level': vertical_levels,
            'variables': {},
        }

        for var_name in data_var_names:
            var = ds[var_name]
            if var.ndim != 2:
                continue
            vals = var.isel(site=idx).values.tolist()
            out_vals = []
            for v in vals:
                try:
                    fv = float(v)
                    if not np.isfinite(fv):
                        out_vals.append(None)
                    else:
                        out_vals.append(fv)
                except Exception:
                    out_vals.append(None)

            profile['variables'][var_name] = {
                'units': var.attrs.get('units'),
                'values': out_vals,
            }

        metadata = {
            'dataset_attrs': attrs,
            'station_elevation_m': float(elev_vals[idx]) if elev_vals is not None else None,
            'ingest_mode': 'direct',
            'profile_format': 'nexrad-vad-v2',
            'source_file': str(ds['source_file'].values[idx]) if 'source_file' in ds.coords else None,
            'product_time': str(ds['product_time'].values[idx]) if 'product_time' in ds.coords else None,
        }

        profile_id_payload = f"VAD_PROFILE:{site}:{valid_time.isoformat()}"
        metadata['profile_id'] = hashlib.sha256(profile_id_payload.encode('utf-8')).hexdigest()
        metadata['revision'] = hashlib.sha256(json.dumps({
            'profile': profile,
            'station_id': str(site),
            'valid_time': valid_time.isoformat(),
            'latitude': lat,
            'longitude': lon,
            'station_elevation_m': metadata['station_elevation_m'],
            'source_file': metadata['source_file'],
            'product_time': metadata['product_time'],
        }, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()

        rows.append(
            ProfileRow(
                source_id=source_id,
                station_id=str(site),
                valid_time=valid_time,
                lat=lat,
                lon=lon,
                profile_json=json.dumps(profile, allow_nan=False),
                metadata_json=json.dumps(metadata, allow_nan=False),
            )
        )

    return rows


@telemetry.work
def main(
    vad_dir=DEFAULT_VAD_DIR,
    source_id='VAD_PROFILE',
    dry_run=False,
    write_netcdf=False,
    output_dir=None,
    lookback_minutes=20,
    files_per_station=2,
    files=None,
):
    """Run the command-line entry point."""
    if write_netcdf:
        if output_dir is None:
            raise ValueError('--output-dir is required when --write-netcdf is set')
        Path(output_dir).mkdir(parents=True, exist_ok=True)
    vad_groups = get_vad_groups(
        vad_dir,
        lookback_minutes=lookback_minutes,
        files_per_station=files_per_station,
        files=files,
    )

    if not vad_groups:
        print('No VAD profiles found.')
        return

    all_rows = []
    for vad_data, prod_time in vad_groups:
        ds = _build_dataset(vad_data, prod_time)
        if ds is None:
            continue
        all_rows.extend(_dataset_to_profile_rows(ds, source_id))

        if write_netcdf:
            if output_dir is None:
                raise ValueError("--output-dir is required when --write-netcdf is set")
            fname = os.path.join(output_dir, "NEXRAD.VWP.summary." + prod_time.strftime("%Y%m%d.%H%M%S") + ".nc")
            ds.to_netcdf(fname, format='NETCDF4')
            print(f"NetCDF file written to: {fname}")

    if not all_rows:
        print('No VAD profiles parsed.')
        return

    inserted = asyncio.run(_ingest_rows(all_rows, dry_run=dry_run))
    if dry_run:
        print(f"[dry-run] Would insert {inserted} profile row(s).")
    else:
        print(f"Inserted {inserted} profile row(s).")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Fetch NEXRAD VAD data from local LDM files and ingest directly to profiles table.")
    parser.add_argument('--vad-dir', type=str, default=DEFAULT_VAD_DIR, help='Directory containing Level3 VAD files')
    parser.add_argument('--source-id', type=str, default='VAD_PROFILE', help='profiles.source_id value')
    parser.add_argument('--dry-run', action='store_true', help='Parse and stage rows without DB writes')
    parser.add_argument('--write-netcdf', action='store_true', help='Also persist summary NetCDF output')
    parser.add_argument('--output-dir', type=str, default=None, help='Directory to save NetCDF when --write-netcdf')
    parser.add_argument(
        '--lookback-minutes',
        type=int,
        default=20,
        help='Only read files timestamped within this many minutes (default: 20)',
    )
    parser.add_argument(
        '--files-per-station',
        type=int,
        default=2,
        help='Maximum recent files to read for each station (default: 2)',
    )
    parser.add_argument("--files", nargs="+", type=Path, help="Explicit .nids files; bypass recent-file filtering")
    args = parser.parse_args()
    main(
        vad_dir=args.vad_dir,
        source_id=args.source_id,
        dry_run=args.dry_run,
        write_netcdf=args.write_netcdf,
        output_dir=args.output_dir,
        lookback_minutes=args.lookback_minutes,
        files_per_station=args.files_per_station,
        files=args.files,
    )
