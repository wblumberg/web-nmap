#!/usr/bin/env python3
"""Real-WebGL regression for duplicate isobars at fine-grid pressure plateaus.

Requires Firefox and geckodriver (on PATH or installed in Selenium's cache).
Run from any directory: python3 frontend/scripts/check-bicubic-gpu.py
No application server or third-party Python packages are required.
"""
import argparse
import json
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--driver', default=shutil.which('geckodriver'))
    parser.add_argument('--firefox', default=shutil.which('firefox'))
    args = parser.parse_args()
    driver = args.driver
    if not driver:
        candidates = sorted((Path.home() / '.cache/selenium/geckodriver').glob('**/geckodriver'))
        driver = str(candidates[-1]) if candidates else None
    if not driver or not args.firefox:
        parser.error('Firefox and geckodriver are required; supply --driver and --firefox if needed')
    frontend = Path(__file__).resolve().parents[1]
    source = (frontend / 'external/autumnplot-gl-extensions/src/BicubicSampling.js').read_text()
    fragment = source.split('export const bicubicContourFragment = `')[1].split('`;')[0]
    fixture = (frontend / 'scripts/bicubic-plateau-fixture.js').read_text()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    with tempfile.TemporaryFile() as log:
        process = subprocess.Popen([driver, '--host', '127.0.0.1', '--port', str(port)],
                                   stdout=log, stderr=subprocess.STDOUT)
        session = None
        def call(method, path, data=None):
            request = Request(f'http://127.0.0.1:{port}{path}', method=method,
                              data=None if data is None else json.dumps(data).encode(),
                              headers={'Content-Type': 'application/json'})
            try:
                with urlopen(request, timeout=45) as response:
                    return json.load(response)['value']
            except HTTPError as error:
                raise RuntimeError(error.read().decode()) from error
        try:
            for _ in range(100):
                try:
                    call('GET', '/status')
                    break
                except OSError:
                    time.sleep(.1)
            result = call('POST', '/session', {'capabilities': {'alwaysMatch': {
                'browserName': 'firefox', 'moz:firefoxOptions': {
                    'binary': args.firefox, 'args': ['-headless'],
                    'prefs': {'webgl.force-enabled': True}}}}})
            session = result['sessionId']
            results = {}
            # Control demonstrates that the old distance approximation really
            # fails for this input. The fixed shader must retain the true line.
            control = fragment.replace('target<localMin || target>localMax || ', '')
            if control == fragment:
                raise AssertionError('The fixture must remove the crossing guard for its negative control')
            for name, shader in [('control', control), ('fixed', fragment)]:
                results[name] = call('POST', f'/session/{session}/execute/sync', {
                    'script': 'const fragment=arguments[0];' + fixture, 'args': [shader]})
            assert results['control']['falsePixels'] > 0, results
            assert results['fixed']['falsePixels'] == 0, results
            assert results['fixed']['truePixels'] > 0, results
            assert results['fixed']['truePixels'] == results['control']['truePixels'], results
            assert results['fixed']['error'] == 0, results
            print(json.dumps(results, indent=2))
        finally:
            try:
                if session:
                    call('DELETE', f'/session/{session}')
            finally:
                process.terminate()
                process.wait(timeout=10)


if __name__ == '__main__':
    main()
