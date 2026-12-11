"""Serve isolated benchmark chunks on localhost and collect the browser result."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--port', type=int, default=8765)
    args = parser.parse_args()

    class Handler(SimpleHTTPRequestHandler):
        def do_GET(self):
            if self.path == '/':
                body = b'<!doctype html><title>RRFS encoding benchmark</title><body>Loading<script src="/benchmark.js"></script>'
                self.send_response(200)
                self.send_header('Content-Type', 'text/html')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                super().do_GET()

        def do_POST(self):
            if self.path not in ('/results', '/error'):
                self.send_error(404)
                return
            content = self.rfile.read(int(self.headers['Content-Length']))
            destination = args.report if self.path == '/results' else args.report.with_suffix('.error.txt')
            destination.write_bytes(content)
            print(f'Wrote {destination}', flush=True)
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(('127.0.0.1', args.port), partial(Handler, directory=str(args.directory)))
    print(f'Open http://127.0.0.1:{args.port}', flush=True)
    server.serve_forever()

if __name__ == '__main__':
    main()
