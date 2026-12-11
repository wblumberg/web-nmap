"""Deliver PostGIS JSON without a coordinate parse/serialize round trip."""
import asyncio
import gzip
import json
from fastapi import Response


def encode_frame(frame):
    dump = lambda value: json.dumps(value, separators=(',', ':'), allow_nan=False).encode()
    header = dump({key:value for key,value in frame.items() if key != 'features'})
    features = []
    for feature in frame['features']:
        geometry = feature['geometry']
        if isinstance(geometry, str):
            # Only trusted ST_AsGeoJSON output enters this path; request/user
            # strings never supply this raw JSON fragment.
            fields = dump({key:value for key,value in feature.items() if key != 'geometry'})
            features.append(fields[:-1] + b',"geometry":' + geometry.encode() + b'}')
        else:
            features.append(dump(feature))
    return header[:-1] + b',"features":[' + b','.join(features) + b']}'


def preferred_encoding(header):
    accepted = {}
    for item in header.lower().split(','):
        parts = item.strip().split(';')
        try:
            quality = next((float(part.strip()[2:]) for part in parts[1:] if part.strip().startswith('q=')), 1)
        except ValueError:
            quality = 0
        accepted[parts[0].strip()] = quality
    choices = [(accepted.get(kind, accepted.get('*', 0)), kind) for kind in ('br', 'gzip')]
    quality, kind = max(choices, key=lambda pair: pair[0])
    return kind if quality > 0 else None


async def contour_response(frame, accept_encoding=''):
    encoding = preferred_encoding(accept_encoding)
    def build():
        body = encode_frame(frame)
        headers = {'Vary': 'Accept-Encoding'}
        if len(body) >= 1000 and encoding:
            if encoding == 'br':
                import brotli
                body = brotli.compress(body, quality=4)
            else:
                body = gzip.compress(body, compresslevel=4)
            headers['Content-Encoding'] = encoding
        return Response(body, media_type='application/json', headers=headers)
    # JSON assembly and compression must not occupy the serving event loop.
    return await asyncio.to_thread(build)
