"""Build a reproducible SHEF location reference from HADS and IEM DCP metadata.

No metadata lookup occurs in the ingest hot path. HADS covers GOES DCPs;
optional IEM DCP networks supply additional terrestrial/USGS stations.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import json
import math
import os
from pathlib import Path
import re
import tempfile
from urllib.request import Request, urlopen

from backend.paths import REFERENCE_ROOT

HADS_URL = 'https://hads.ncep.noaa.gov/compressed_defs/all_dcp_defs.txt'
IEM_URL = 'https://mesonet.agron.iastate.edu/geojson/network.php?network={state}_DCP'
FIELDS = ('station_id', 'latitude', 'longitude', 'elevation', 'name', 'reference')


def position(identifier, lat, lon, elevation, name, reference):
    if not re.fullmatch(r'[A-Z0-9]{3,8}', identifier):
        raise ValueError(f'invalid station identifier: {identifier}')
    lat, lon = float(lat), float(lon)
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError(f'invalid position for {identifier}')
    if elevation not in ('', None):
        elevation = float(elevation)
        if not math.isfinite(elevation):
            raise ValueError(f'invalid elevation for {identifier}')
    return (identifier, lat, lon, elevation, name, reference)


def dms(text):
    parts = text.strip().split()
    if len(parts) != 3:
        raise ValueError('expected degrees minutes seconds')
    degrees, minutes, seconds = map(float, parts)
    if not (0 <= minutes < 60 and 0 <= seconds < 60):
        raise ValueError('invalid DMS minutes/seconds')
    return (-1 if parts[0].startswith('-') else 1) * (abs(degrees) + minutes / 60 + seconds / 3600)


def hads_rows(payload):
    rows, skipped = {}, 0
    # HADS station names can contain accented characters (e.g. MÁRCALA).
    for line in payload.decode('utf-8').splitlines():
        fields = [part.strip() for part in line.split('|')]
        if len(fields) < 11 or not re.fullmatch(r'[A-Fa-f0-9]{8}', fields[0]):
            continue  # headings and separators
        try:
            row = position(fields[1], dms(fields[5]), dms(fields[6]), None, fields[9], HADS_URL)
        except ValueError:
            skipped += 1
            continue
        # Multiple transmitters can share a location; never apply parameter
        # base elevations or HADS transmission-time adjustments a second time.
        rows.setdefault(row[0], row)
    if not rows:
        raise ValueError('empty/unrecognized HADS reference; output was not replaced')
    return rows, skipped


def iem_rows(payload):
    document = json.loads(payload)
    rows = {}
    for feature in document['features']:
        properties = feature['properties']
        network = properties['network']
        if not re.fullmatch(r'[A-Z]{2}_DCP', network):
            raise ValueError('expected IEM DCP station network')
        lon, lat = feature['geometry']['coordinates']
        row = position(feature['id'], lat, lon, properties.get('elevation'),
                       properties.get('sname', ''), IEM_URL.format(state=network[:2]))
        rows[row[0]] = row
    if not rows:
        raise ValueError('empty IEM reference; output was not replaced')
    return rows


def download(url):
    with urlopen(Request(url, headers={'User-Agent': 'WebNMAP SHEF station reference'}), timeout=30) as response:
        return response.read()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hads-source', type=Path, help='Saved HADS pipe-delimited definitions; otherwise download')
    parser.add_argument('--iem-source', action='append', type=Path, default=[], help='Saved IEM DCP network GeoJSON (repeatable)')
    parser.add_argument('--iem-state', action='append', default=[], help='Additional IEM DCP state/network prefix, e.g. MI (repeatable)')
    parser.add_argument('--overrides', type=Path, help='Optional verified station CSV additions/corrections')
    parser.add_argument('--output', type=Path, default=REFERENCE_ROOT / 'shef-stations.csv')
    args = parser.parse_args()
    rows, skipped = hads_rows(args.hads_source.read_bytes() if args.hads_source else download(HADS_URL))
    supplemental = [path.read_bytes() for path in args.iem_source]
    for state in args.iem_state:
        if not re.fullmatch('[A-Z]{2}', state):
            parser.error('--iem-state must be an uppercase two-letter network prefix')
    with ThreadPoolExecutor(max_workers=4) as pool:
        supplemental.extend(pool.map(download, [IEM_URL.format(state=s) for s in args.iem_state]))
    for payload in supplemental:
        for key, row in iem_rows(payload).items():
            rows.setdefault(key, row)  # primary HADS location wins
    if args.overrides:
        with args.overrides.open(encoding='utf-8', newline='') as stream:
            for row in csv.DictReader(stream):
                value = position(row['station_id'], row['latitude'], row['longitude'], row.get('elevation'),
                                 row.get('name', ''), row.get('reference', str(args.overrides)))
                rows[value[0]] = value
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', newline='', dir=args.output.parent, delete=False) as stream:
            temporary = Path(stream.name)
            writer = csv.writer(stream)
            writer.writerow(FIELDS)
            writer.writerows(rows[key] for key in sorted(rows))
            stream.flush()
            os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
        os.replace(temporary, args.output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    print(f'Wrote {len(rows)} SHEF stations to {args.output}; skipped {skipped} invalid HADS positions')


if __name__ == '__main__':
    main()
