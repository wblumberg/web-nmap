#!/usr/bin/env python3
"""Build first: node node_modules/webpack/bin/webpack.js --config scripts/timeline-autoupdate-smoke.webpack.cjs
Then run: python scripts/check-timeline-autoupdate.py [--control]
Generated fixtures exercise actual product renderers and GPU eviction, without live ingest.
"""
import argparse,http.server,json,socket,subprocess,threading,time,base64,shutil
from pathlib import Path
from urllib.request import Request,urlopen
parser=argparse.ArgumentParser(description='Run real product/GPU timeline autoupdate regression after building timeline-autoupdate-smoke.webpack.cjs.')
parser.add_argument('--control',action='store_true',help='Reproduce the old disconnected metadata maps; a stall is expected.')
args=parser.parse_args()
FRONTEND=Path(__file__).resolve().parents[1]
ROOT=Path('/tmp/webnmap-autoupdate-smoke')
firefox=shutil.which('firefox')
drivers=sorted((Path.home()/'.cache/selenium/geckodriver').glob('**/geckodriver'))
driver=shutil.which('geckodriver') or (str(drivers[-1]) if drivers else None)
if not firefox or not driver: parser.error('Firefox and geckodriver are required')
class Handler(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(ROOT),**kwargs)
 def log_message(self,*args):pass
 def do_GET(self):
  if self.path.split('?')[0]=='/':
   data=b'<!doctype html><html><head><link rel="stylesheet" href="/dataSelector.css"></head><body style="background:#b0b9d3;color:black"><canvas width="1000" height="650"></canvas><script src="/probe.js"></script></body></html>'
   self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(data)
  elif self.path=='/dataSelector.css':
   data=(FRONTEND/'public/styles/dataSelector.css').read_bytes()
   self.send_response(200);self.send_header('Content-Type','text/css');self.end_headers();self.wfile.write(data)
  else:super().do_GET()
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1];sock.close()
log=open('/tmp/webnmap-autoupdate-geckodriver.log','w')
process=subprocess.Popen([driver,'--host','127.0.0.1','--port',str(port)],stdout=log,stderr=subprocess.STDOUT)
def call(method,path,data=None):
 req=Request(f'http://127.0.0.1:{port}'+path,data=None if data is None else json.dumps(data).encode(),method=method,headers={'Content-Type':'application/json'})
 with urlopen(req,timeout=30) as response:return json.load(response)['value']
session=None
try:
 for _ in range(60):
  try:call('GET','/status');break
  except OSError:time.sleep(.1)
 result=call('POST','/session',{'capabilities':{'alwaysMatch':{'browserName':'firefox','moz:firefoxOptions':{'binary':firefox,'args':['-headless']}}}})
 session=result['sessionId'];call('POST',f'/session/{session}/window/rect',{'width':1400,'height':1000})
 call('POST',f'/session/{session}/url',{'url':f'http://127.0.0.1:{server.server_port}/'+('?control=1' if args.control else '')})
 deadline=time.monotonic()+180;report=None
 while time.monotonic()<deadline:
  report=call('POST',f'/session/{session}/execute/sync',{'script':'return window.modelContoursReport || null','args':[]})
  if report and report.get('done'):break
  time.sleep(.1)
 assert report and report.get('done'), 'Browser test timed out'
 Path('/tmp/webnmap-autoupdate-control.json' if args.control else '/tmp/webnmap-autoupdate-browser.json').write_text(json.dumps(report,indent=2))
 print(json.dumps(report),flush=True)
 if args.control:
  assert any('Playback stalled' in error for error in report.get('errors',[])), report
 else:
  assert not report.get('errors'), report.get('errors')
  assert len(report.get('checks',[]))==4, report
 screenshot=call('GET',f'/session/{session}/screenshot')
 Path('/tmp/webnmap-autoupdate-browser.png').write_bytes(base64.b64decode(screenshot))
finally:
 if session:
  try:call('DELETE',f'/session/{session}')
  except OSError:pass
 process.terminate()
 try:process.wait(timeout=5)
 except subprocess.TimeoutExpired:process.kill();process.wait()
 server.shutdown();server.server_close();log.close()
