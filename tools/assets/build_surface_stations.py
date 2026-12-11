"""Combine worldwide AWC, airport and NDBC references into the surface CSV."""
import argparse
import csv
import gzip
import json
import math
import os
from pathlib import Path
import re
import tempfile
import io
from urllib.request import Request, urlopen
from xml.etree import ElementTree

from backend.paths import REFERENCE_ROOT

SOURCE_URL = 'https://aviationweather.gov/data/cache/stations.cache.json.gz'
NDBC_SOURCE_URL = 'https://www.ndbc.noaa.gov/activestations.xml'
AIRPORTS_SOURCE_URL = 'https://davidmegginson.github.io/ourairports-data/airports.csv'
FIELDS = ('station_id', 'latitude', 'longitude', 'elevation')


def convert(document, *, allow_missing_elevation=False):
    if not isinstance(document, list) or not document:
        raise ValueError('Expected a nonempty AWC station array')
    stations = {}
    skipped = 0
    for entry in document:
        if not isinstance(entry, dict) or not {'id', 'lat', 'lon', 'elev'} <= entry.keys():
            raise ValueError('Unexpected AWC station schema; existing CSV was not replaced')
        identifier = entry.get('icaoId') or entry['id']
        if not isinstance(identifier, str) or not re.fullmatch(r'[A-Za-z0-9]+', identifier):
            raise ValueError('Invalid AWC station identifier')
        # The listing includes inactive/placeholding entries with invalid positions.
        # Missing elevation must not silently become a sea-level measurement.
        try:
            lat, lon = (float(entry[key]) for key in ('lat', 'lon'))
            elevation = float(entry['elev']) if entry['elev'] not in (None, '') else None
        except (TypeError, ValueError):
            skipped += 1
            continue
        valid_height = (elevation is None and allow_missing_elevation) or (
            elevation is not None and math.isfinite(elevation) and -500 <= elevation <= 9000)
        if not valid_height or not all(math.isfinite(value) for value in (lat, lon)) or not (
                -90 <= lat <= 90 and -180 <= lon <= 180):
            skipped += 1
            continue
        identifier = identifier.upper()
        if identifier in stations:
            raise ValueError(f'Duplicate AWC station: {identifier}')
        stations[identifier] = (identifier, lat, lon, elevation)
    if not stations:
        raise ValueError('No valid stations; existing CSV was not replaced')
    return [stations[key] for key in sorted(stations)], skipped


def convert_airports(payload):
    """Worldwide airport fallback; ambiguous identifiers never choose a location."""
    source = csv.DictReader(io.StringIO(payload.decode('utf-8-sig')))
    if not {'ident', 'type', 'latitude_deg', 'longitude_deg', 'elevation_ft', 'gps_code'} <= set(source.fieldnames or []):
        raise ValueError('Unexpected OurAirports schema; existing CSV was not replaced')
    stations, ambiguous = {}, set()
    skipped = 0
    for entry in source:
        if entry['type'] == 'closed':
            continue
        identifier = entry.get('icao_code') or entry['gps_code'] or entry['ident']
        if not re.fullmatch(r'[A-Z0-9]{4}', identifier or ''):
            continue
        try:
            lat, lon = float(entry['latitude_deg']), float(entry['longitude_deg'])
            height = float(entry['elevation_ft']) * 0.3048 if entry['elevation_ft'] else None
        except (TypeError, ValueError):
            skipped += 1
            continue
        if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
            skipped += 1
            continue
        if height is not None and not (math.isfinite(height) and -500 <= height <= 9000):
            height = None
        row = (identifier, lat, lon, height)
        if identifier in stations and stations[identifier] != row:
            ambiguous.add(identifier)
        stations[identifier] = row
    for identifier in ambiguous:
        del stations[identifier]
    if not stations:
        raise ValueError('No valid airport fallback stations; existing CSV was not replaced')
    return [stations[key] for key in sorted(stations)], skipped + len(ambiguous)


def convert_ndbc(payload):
    root = ElementTree.fromstring(payload)
    if root.tag != 'stations' or not root.findall('station'):
        raise ValueError('Expected a nonempty NDBC station listing')
    stations = {}
    skipped = 0
    for entry in root.findall('station'):
        if not {'id', 'lat', 'lon'} <= entry.attrib.keys():
            raise ValueError('Unexpected NDBC station schema; existing CSV was not replaced')
        identifier = entry.attrib['id']
        if not re.fullmatch(r'[A-Za-z0-9]+', identifier):
            raise ValueError('Invalid NDBC station identifier')
        try:
            lat, lon = float(entry.attrib['lat']), float(entry.attrib['lon'])
            height = entry.get('elev')
            elevation = float(height) if height not in (None, '') else None
        except (TypeError, ValueError):
            skipped += 1
            continue
        if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
            skipped += 1
            continue
        if elevation is not None and not (math.isfinite(elevation) and -500 <= elevation <= 9000):
            skipped += 1
            continue
        identifier = identifier.upper()
        if identifier in stations:
            raise ValueError(f'Duplicate NDBC station: {identifier}')
        stations[identifier] = (identifier, lat, lon, elevation)
    if not stations:
        raise ValueError('No valid NDBC stations; existing CSV was not replaced')
    return [stations[key] for key in sorted(stations)], skipped


def read_source(path, url):
    if path:
        return path.read_bytes()
    request = Request(url, headers={'User-Agent': 'WebNMAP surface station catalog'})
    with urlopen(request, timeout=30) as response:
        return response.read()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, help='Saved AWC JSON or .json.gz; otherwise download the daily cache')
    airports = parser.add_mutually_exclusive_group()
    airports.add_argument('--airports-source', type=Path, help='Saved worldwide OurAirports CSV; otherwise download it')
    airports.add_argument('--no-airports', action='store_true', help='Omit the worldwide airport fallback')
    marine = parser.add_mutually_exclusive_group()
    marine.add_argument('--ndbc-source', type=Path, help='Saved NDBC active-station XML; otherwise download it')
    marine.add_argument('--no-ndbc', action='store_true', help='Build an aviation-only table without fetching NDBC')
    parser.add_argument('--output', type=Path, default=REFERENCE_ROOT / 'surface-stations.csv')
    parser.add_argument('--overrides', type=Path, default=REFERENCE_ROOT / 'surface-stations-overrides.csv',
                        help='Maintained corrections/additions applied after the AWC listing')
    args = parser.parse_args()
    payload = read_source(args.source, SOURCE_URL)
    if payload.startswith(b'\x1f\x8b'):
        payload = gzip.decompress(payload)
    stations, skipped = convert(json.loads(payload))
    if not args.no_airports:
        fallback, invalid = convert_airports(read_source(args.airports_source, AIRPORTS_SOURCE_URL))
        skipped += invalid
        merged = {row[0]: row for row in fallback}
        merged.update({row[0]: row for row in stations})
        stations = [merged[key] for key in sorted(merged)]
    if not args.no_ndbc:
        marine_stations, marine_skipped = convert_ndbc(read_source(args.ndbc_source, NDBC_SOURCE_URL))
        skipped += marine_skipped
        merged = {row[0]: row for row in stations}
        merged.update({row[0]: row for row in marine_stations})
        stations = [merged[key] for key in sorted(merged)]
    with args.overrides.open(newline='') as stream:
        # Reuse validation; malformed maintained entries must fail rather than vanish.
        additional = [{'id': row['station_id'], 'lat': row['latitude'],
                       'lon': row['longitude'], 'elev': row['elevation']}
                      for row in csv.DictReader(stream)]
    if additional:
        overrides, invalid = convert(additional, allow_missing_elevation=True)
        if invalid:
            raise ValueError('Invalid maintained station overrides; existing CSV was not replaced')
        merged = {row[0]: row for row in stations}
        merged.update({row[0]: row for row in overrides})
        stations = [merged[key] for key in sorted(merged)]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile('w', newline='', dir=args.output.parent, delete=False) as stream:
            temporary = Path(stream.name)
            writer = csv.writer(stream)
            writer.writerow(FIELDS)
            writer.writerows(stations)
            stream.flush()
            os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
        os.replace(temporary, args.output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    unknown_elevation = sum(row[3] is None for row in stations)
    print(f'Wrote {len(stations)} worldwide stations to {args.output}; excluded {skipped} invalid/incomplete/ambiguous entries; {unknown_elevation} elevations unknown')


if __name__ == '__main__':
    main()
