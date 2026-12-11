import asyncio
import gzip
import json
import time
import brotli
from backend.api.services import contour_delivery as delivery


def frame():
    geometry={'type':'MultiLineString','coordinates':[[[-100+i*.01,35] for i in range(500)]]}
    return {'type':'FeatureCollection','metadata':{'units':'m'},'features':[
        {'type':'Feature','properties':{'level':5760,'statistic':'mean'},'geometry':json.dumps(geometry)}]}


def test_raw_postgis_geometry_has_the_same_json_contract_and_ready_empty_support():
    sample=frame();result=json.loads(delivery.encode_frame(sample))
    assert result['features'][0]['geometry']==json.loads(sample['features'][0]['geometry'])
    sample['features']=[]
    assert json.loads(delivery.encode_frame(sample))==sample


def test_negotiation_and_compression_preserve_all_coordinates():
    async def check():
        for accept,encoding in [('gzip, br','br'),('br;q=0, gzip','gzip'),('br;q=0, gzip;q=0',None)]:
            response=await delivery.contour_response(frame(),accept)
            assert response.headers.get('content-encoding')==encoding
            body=response.body
            if encoding=='br':body=brotli.decompress(body)
            elif encoding=='gzip':body=gzip.decompress(body)
            assert body==delivery.encode_frame(frame())
            assert response.headers['vary']=='Accept-Encoding'
    asyncio.run(check())


def test_encoding_leaves_the_event_loop_responsive(monkeypatch):
    encode=delivery.encode_frame
    def slow(value):time.sleep(.06);return encode(value)
    monkeypatch.setattr(delivery,'encode_frame',slow)
    async def check():
        task=asyncio.create_task(delivery.contour_response(frame(),'br'));beats=0
        while not task.done():await asyncio.sleep(.005);beats+=1
        await task
        assert beats>=3
    asyncio.run(check())
