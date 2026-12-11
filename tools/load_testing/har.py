"""Extract successful weather GETs without copying HAR credentials or bodies."""
from urllib.parse import urlsplit

from .workload import origin, parse_workload, request_path


def import_har(document, source_origin):
    source_origin = origin(source_origin)
    stages = []
    skipped = 0
    for entry in document['log']['entries']:
        request = entry.get('request', {})
        response = entry.get('response', {})
        try:
            url = urlsplit(request.get('url', ''))
            if (request.get('method') != 'GET' or response.get('status') != 200
                    or url.username is not None or url.password is not None
                    or origin(f'{url.scheme}://{url.netloc}') != source_origin or url.fragment):
                raise ValueError('Not a successful same-origin GET')
            path = request_path(url.path + ('?' + url.query if url.query else ''))
            media = response.get('content', {}).get('mimeType', '').split(';')[0].lower().strip()
            if not media or media == 'text/html':
                raise ValueError('Missing MIME type or HTML')
        except ValueError:
            skipped += 1
            continue
        parts = url.path.split('/')
        category = parts[3] if len(parts) > 3 else 'health'
        source = parts[4] if len(parts) > 4 else 'api'
        is_json = media == 'application/json' or media.endswith('+json')
        item = {'name': f'{category}/{source}/{"json" if is_json else "binary"}',
                'path': path, 'kind': 'json' if is_json else 'binary', 'reuse': False,
                'content_types': [media]}
        if is_json:
            known_keys = {'.zarray': ['shape', 'chunks', 'dtype'], '.zgroup': ['zarr_format'],
                          '.zmetadata': ['metadata'], 'sources': ['sources']}
            if parts[-1] in known_keys:
                item['json_keys'] = known_keys[parts[-1]]
        stages.append({'name': f'recorded-{len(stages) + 1}', 'requests': [item]})
    data = {'version': 1, 'concurrency': 6, 'timeout_seconds': 30, 'think_seconds': [1, 3],
            'scenarios': [{'name': 'recorded-weather', 'weight': 1, 'stages': stages}]}
    parse_workload(data)
    return data, skipped
