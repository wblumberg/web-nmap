"""Serve a tiny synthetic Zarr v2 fixture on loopback, without the API or DB."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import struct


ROOT = '/api/v1/zarr/LOAD_TEST_FIXTURE/20261210_0000/'
ARRAY = {'zarr_format': 2, 'shape': [1, 2, 2], 'chunks': [1, 2, 2],
         'dtype': '<f4', 'compressor': None, 'fill_value': None,
         'order': 'C', 'filters': None}
FIELDS = {'temperature': ('K', [270, 275, 280, 285]),
          'pressure': ('hPa', [1000, 1001, 1002, 1003])}


def objects():
    metadata = {'.zgroup': {'zarr_format': 2}, '.zattrs': {'fixture': True}}
    chunks = {}
    for name, (units, values) in FIELDS.items():
        metadata[f'{name}/.zarray'] = ARRAY
        metadata[f'{name}/.zattrs'] = {'units': units, '_ARRAY_DIMENSIONS': ['time', 'y', 'x']}
        chunks[ROOT + f'{name}/0.0.0'] = ('application/octet-stream', struct.pack('<4f', *values))
    metadata['.zmetadata'] = {'zarr_consolidated_format': 1, 'metadata': dict(metadata)}
    routes = {ROOT + key: ('application/json', json.dumps(value).encode()) for key, value in metadata.items()}
    routes.update(chunks)
    routes['/api/v1/health'] = ('application/json', b'{"status":"ok"}')
    routes['/api/v1/catalog/sources'] = ('application/json', json.dumps({'sources': [
        {'source_id': 'LOAD_TEST_FIXTURE', 'label': 'Synthetic load fixture', 'zarr_transport': True}]}).encode())
    return routes


class FixtureHandler(BaseHTTPRequestHandler):
    routes = objects()

    def do_GET(self):
        item = self.routes.get(self.path)
        if item is None:
            self.send_response(404)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        media, body = item
        self.send_response(200)
        self.send_header('Content-Type', media)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'public, max-age=300' if media == 'application/json' else 'public, max-age=3600')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8765)
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), FixtureHandler)
    print(f'Synthetic fixture: http://127.0.0.1:{server.server_port}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
