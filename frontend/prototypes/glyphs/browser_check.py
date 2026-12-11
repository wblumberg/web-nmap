"""Real Firefox/WebGL prototype check; needs a running dev server and geckodriver.

Writes screenshots and timing/resource diagnostics under --output.
"""
import argparse
import shutil
import base64
import json
import socket
import subprocess
import time
from pathlib import Path
from urllib.request import Request, urlopen

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--url', default='http://127.0.0.1:5173/prototypes/glyphs/')
parser.add_argument('--geckodriver', default=shutil.which('geckodriver'))
parser.add_argument('--firefox', default=shutil.which('firefox'))
parser.add_argument('--output', type=Path, default=Path('/tmp/webnmap-glyph-check'))
args = parser.parse_args()
if not args.geckodriver or not args.firefox:
    parser.error('Provide --geckodriver and --firefox paths, or put them on PATH')
args.output.mkdir(parents=True, exist_ok=True)

sock = socket.socket(); sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]; sock.close()
log = (args.output / 'geckodriver.log').open('w')
p = subprocess.Popen([args.geckodriver, '--host', '127.0.0.1', '--port', str(port)], stdout=log, stderr=subprocess.STDOUT)
base = f'http://127.0.0.1:{port}'
def call(method, path, data=None):
    req = Request(base + path, data=None if data is None else json.dumps(data).encode(), method=method, headers={'Content-Type':'application/json'})
    with urlopen(req, timeout=60) as response: return json.load(response)['value']
session = None
try:
    for _ in range(100):
        try: call('GET', '/status'); break
        except OSError: time.sleep(.1)
    result = call('POST', '/session', {'capabilities':{'alwaysMatch':{'browserName':'firefox','moz:firefoxOptions':{'binary':args.firefox,'args':['-headless'], 'prefs':{'webgl.force-enabled':True,'webgl.disabled':False,'gfx.webrender.software':True,'layout.css.devPixelsPerPx':'2.0'}}}}})
    session = result['sessionId']
    def js(script): return call('POST',f'/session/{session}/execute/sync', {'script':script,'args':[]})
    def wait(script, timeout=45):
        until=time.monotonic()+timeout
        while time.monotonic()<until:
            value=js(script)
            if value: return value
            time.sleep(.2)
        raise RuntimeError(f'Timed out: {script}; report: '+str(js('return window.glyphPrototype?.report()')))
    call('POST', f'/session/{session}/window/rect', {'width':1440,'height':1000})
    call('POST', f'/session/{session}/url', {'url':args.url})
    wait('return window.glyphPrototype?.report().diagnostics?.visible > 0')
    wait("return window.glyphPrototype.map.querySourceFeatures('autumn',{sourceLayer:'states_provinces'}).length>0")
    print(json.dumps(js('return window.glyphPrototype.report()')), flush=True)
    (args.output / 'map.png').write_bytes(base64.b64decode(call('GET', f'/session/{session}/screenshot')))
    for mode in ['skew','pressure','height','pie']:
        js(f"document.getElementById('kind').value='{mode}'; document.getElementById('kind').dispatchEvent(new Event('change')); return true")
        wait('return window.glyphPrototype.report().frames===1 && window.glyphPrototype.report().diagnostics?.visible>0')
        time.sleep(.4)
        print(json.dumps({'mode':mode, 'report':js('return window.glyphPrototype.report()')}),flush=True)
    js("document.getElementById('kind').value='skew'; document.getElementById('kind').dispatchEvent(new Event('change')); return true")
    time.sleep(.5)
    js("const p=window.glyphPrototype; const item=p.component.layout.find(i=>i.x>330&&i.y>30); p.map.fire('click',{point:{x:item.x+50,y:item.y+70}}); return true")
    assert js("return !document.getElementById('detail').hidden")
    (args.output / 'detail.png').write_bytes(base64.b64decode(call('GET', f'/session/{session}/screenshot')))
    js("document.getElementById('close').click(); window.glyphPrototype.map.jumpTo({bearing:53,pitch:55}); return true")
    time.sleep(.6)
    assert js('return window.glyphPrototype.component.layout.length>0')
    js("document.getElementById('world').click(); return true")
    time.sleep(.5)
    print(json.dumps({'dateline':js('return window.glyphPrototype.report()')}),flush=True)
    js("window.glyphPrototype.map.jumpTo({center:[0,20],zoom:0}); document.getElementById('spacing').value='0'; document.getElementById('spacing').dispatchEvent(new Event('input')); return true")
    time.sleep(.6)
    assert js('return window.glyphPrototype.component.copies>1')
    print(json.dumps({'multiWorld':js('return window.glyphPrototype.report()')}),flush=True)
    js("document.getElementById('spacing').value='120'; document.getElementById('world').click(); return true")
    time.sleep(.5)
    js("document.getElementById('projection').value='globe'; document.getElementById('projection').dispatchEvent(new Event('change')); return true")
    time.sleep(1)
    print(json.dumps({'globe':js('return window.glyphPrototype.report()')}),flush=True)
    js("document.getElementById('projection').value='mercator'; document.getElementById('projection').dispatchEvent(new Event('change')); document.getElementById('reset').click(); return true")
    time.sleep(.5)
    # Preparation/retained-resource benchmark over repeated replacements.
    measurements=[]
    for count in [24,120,500,1000]:
        js(f"document.getElementById('count').value='{count}'; window.glyphPrototype.benchDone=false; (async()=>{{for(let i=0;i<12;i++){{document.getElementById('frame').value=i; await window.glyphPrototype.rebuild(); await new Promise(requestAnimationFrame);}}window.glyphPrototype.benchDone=true;}})(); return true")
        wait('return window.glyphPrototype.benchDone',90)
        time.sleep(.3)
        report=js('return window.glyphPrototype.report()'); measurements.append({'count':count,'report':report})
        assert report['frames']==1 and report['resources']['references']==1, report
    print(json.dumps({'benchmark':measurements}),flush=True)
    js("document.getElementById('visible').checked=false; document.getElementById('visible').dispatchEvent(new Event('change')); return true")
    time.sleep(.5)
    hidden=js('return window.glyphPrototype.report()')
    assert hidden['frames']==0 and hidden['resources']['references']==0 and hidden['resources']['backgrounds']==0, hidden
    js("document.getElementById('visible').checked=true; document.getElementById('visible').dispatchEvent(new Event('change')); return true")
    wait('return window.glyphPrototype.report().diagnostics?.visible>0')
    report=js('return window.glyphPrototype.report()')
    # Removing the custom layer must also release its active frame and remount.
    js("window.glyphPrototype.map.removeLayer('prototype-glyphs'); return true")
    assert js('return window.glyphPrototype.report().resources.references===0')
    js("window.glyphPrototype.map.addLayer(window.glyphPrototype.layer); window.glyphPrototype.rebuild(); return true")
    wait('return window.glyphPrototype.report().diagnostics?.visible>0')
    # Smaller viewport exercises resize and CSS-pixel layout on high-DPI screens.
    call('POST', f'/session/{session}/window/rect', {'width':720,'height':900})
    wait('return window.glyphPrototype.component.layout.length>0')
    report=js('return window.glyphPrototype.report()')
    error=js('return window.glyphPrototype.map.painter.context.gl.getError()')
    assert not report['errors'] and error==0, (report,error)
    (args.output / 'results.json').write_text(json.dumps({'report':report,'benchmark':measurements,'hidden':hidden,'glError':error},indent=2))
    print('PASS: chart modes, picking, bearing/pitch, wrapping, globe, high DPI, 48 replacements, release and remount',flush=True)
finally:
    if session:
        try: call('DELETE',f'/session/{session}')
        except OSError: pass
    p.terminate()
    try: p.wait(timeout=5)
    except subprocess.TimeoutExpired: p.kill(); p.wait()
    log.close()
