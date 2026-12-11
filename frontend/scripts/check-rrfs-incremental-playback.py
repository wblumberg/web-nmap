#!/usr/bin/env python3
"""Build rrfs-incremental-playback.webpack.cjs first; requires local API and Firefox.
--control restores the old eight-frame cap for a paired comparison.
"""
import argparse
import http.server
import json
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--control', action='store_true')
parser.add_argument('--frames', type=int, default=24)
parser.add_argument('--draw-all', action='store_true', help='Draw every frame; includes GPU throughput in timings')
parser.add_argument('--render-stress', action='store_true', help='Run actual MapLibre visibility comparisons at 10 ms/frame')
parser.add_argument('--all-resident', action='store_true', help='Isolate drawing by retaining every stress-test frame')
parser.add_argument('--maplibre-script', type=Path, help='Local maplibre-gl.js for an offline stress test; otherwise use the app CDN')
parser.add_argument('--pressure-centers', action='store_true', help='Stress the grey MSLP overlay with high/low centers')
parser.add_argument('--unpacked', action='store_true', help='Disable pressure texture packing for a control run')
parser.add_argument('--cycle', help='Specific model initialization for the render stress test')
parser.add_argument('--packing-check', action='store_true', help='Check GPU pixel equality for packed pressure textures')
args = parser.parse_args()
if args.frames < 7:
    parser.error('--frames must be at least 7')
root = Path('/tmp/webnmap-pressure-texture-smoke' if args.packing_check else
            '/tmp/webnmap-rrfs-render-stress' if args.render_stress else '/tmp/webnmap-rrfs-incremental-playback')
firefox = shutil.which('firefox')
drivers = sorted((Path.home()/'.cache/selenium/geckodriver').glob('**/geckodriver'))
driver = shutil.which('geckodriver') or (str(drivers[-1]) if drivers else None)
if not firefox or not driver or not (root/'probe.js').exists():
    parser.error('Build the probe first; Firefox and geckodriver must be installed')

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(root), **kw)
    def log_message(self, *a):
        pass
    def do_GET(self):
        if self.path.split('?')[0] == '/':
            dependency = ''
            if args.render_stress:
                script = '/maplibre-gl.js' if args.maplibre_script else 'https://unpkg.com/maplibre-gl@5.1.0/dist/maplibre-gl.js'
                dependency = f'<script src="{script}"></script>'
            data = ('<!doctype html><canvas width="256" height="256"></canvas>'+dependency+'<script src="/probe.js"></script>').encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(data)
        elif self.path == '/maplibre-gl.js' and args.maplibre_script:
            data = args.maplibre_script.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript')
            self.end_headers()
            self.wfile.write(data)
        elif self.path.startswith(('/api/', '/static/')):
            try:
                response = urlopen('http://127.0.0.1:8000'+self.path, timeout=120)
            except HTTPError as error:
                response = error
            with response:
                data = response.read()
                self.send_response(response.code)
                self.send_header('Content-Type', response.headers.get('Content-Type', 'application/octet-stream'))
                self.end_headers()
                self.wfile.write(data)
        else:
            super().do_GET()

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
log = open('/tmp/rrfs-playback-geckodriver.log', 'w')
process = subprocess.Popen([driver, '--host', '127.0.0.1', '--port', str(port)], stdout=log, stderr=subprocess.STDOUT)
def call(method, path, data=None):
    req = Request(f'http://127.0.0.1:{port}'+path, method=method,
                  data=None if data is None else json.dumps(data).encode(),
                  headers={'Content-Type': 'application/json'})
    with urlopen(req, timeout=30) as response:
        return json.load(response)['value']

session = None
try:
    for _ in range(60):
        try:
            call('GET', '/status')
            break
        except OSError:
            time.sleep(.1)
    result = call('POST', '/session', {'capabilities': {'alwaysMatch': {
        'browserName': 'firefox', 'moz:firefoxOptions': {'binary': firefox, 'args': ['-headless']}}}})
    session = result['sessionId']
    query = f'?frames={args.frames}'+('&control=1' if args.control else '')
    if args.draw_all:
        query += '&drawAll=1'
    if args.all_resident:
        query += '&resident=1'
    if args.pressure_centers:
        query += '&centers=1'
    if args.unpacked:
        query += '&unpacked=1'
    if args.cycle:
        query += '&cycle='+args.cycle
    call('POST', f'/session/{session}/url', {'url': f'http://127.0.0.1:{server.server_port}/'+query})
    deadline = time.monotonic()+600
    report = None
    while time.monotonic() < deadline:
        report = call('POST', f'/session/{session}/execute/sync', {
            'script': 'return window.pressurePackingReport || window.rrfsRenderReport || window.rrfsPlaybackReport || null', 'args': []})
        if report and report.get('done'):
            break
        time.sleep(.5)
    destination = Path('/tmp/pressure-texture-parity.json' if args.packing_check else
                       '/tmp/rrfs-render-stress-result.json' if args.render_stress else
                       '/tmp/rrfs-playback-control.json' if args.control else '/tmp/rrfs-playback-fixed.json')
    destination.write_text(json.dumps(report, indent=2))
    assert report and report.get('done'), 'Browser benchmark timed out'
    assert not report['errors'], report['errors']
    if args.packing_check:
        assert len(report['checks']) == 3, report['checks']
        assert all(check['changedChannels'] == 0 for check in report['checks'])
        print(json.dumps(report))
    elif args.render_stress:
        assert len(report['phases']) == 5, report['phases']
        print(json.dumps({'report': str(destination), 'frames': len(report['fhrs']),
                          'phases': [{'name': p['name'], 'distinctPaintsPerSecond': p['distinctPaints']*1000/p['elapsedMs'],
                                      'updatesPerSecond': p['shows']*1000/p['elapsedMs']} for p in report['phases']]}))
    else:
        assert len(report['steps']) == len(report['fhrs'])*2
        for memory in report['memoryAfter']:
            assert sum(layer['gpuBytes'] for layer in memory['layers']) <= memory['cache']['gpuBytesLimit']
        counts = {name: sum(e['type'] == name for e in report['events'])
                  for name in ['gpu-frame-restored', 'gpu-frame-evicted']}
        print(json.dumps({'report': str(destination), 'frames': len(report['fhrs']),
                          'playbackMs': report['playbackMs'], **counts}))
finally:
    if session:
        try:
            call('DELETE', f'/session/{session}')
        except OSError:
            pass
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
    server.shutdown()
    server.server_close()
    log.close()
