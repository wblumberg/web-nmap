"""Public NOAA listings; dates and filenames are discovered, never guessed."""
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
import re
from urllib.parse import urljoin, urlparse

NCEP = 'https://nomads.ncep.noaa.gov/pub/data/nccf/com'
SNODAS = 'https://noaadata.apps.nsidc.org/NOAA/G02158'

class Links(HTMLParser):
    def __init__(self):
        super().__init__(); self.links = []
    def handle_starttag(self, tag, attrs):
        if tag == 'a':
            self.links.extend(value for key,value in attrs if key == 'href' and value)

def links(session, url):
    response = session.get(url, timeout=(15, 90))
    if response.status_code == 404:
        return []
    response.raise_for_status()
    parser = Links(); parser.feed(response.text)
    return [name for name in parser.links if '/' not in name.rstrip('/') and not name.startswith('.')]

def discover(session, product, *, day, region='conus', hours=None, icing_kind='both', masked=True):
    stamp = day.strftime('%Y%m%d')
    found = []
    if product == 'snowfall':
        root=f'https://www.nohrsc.noaa.gov/snowfall_v2/data/{day:%Y%m}/'
        return [(root+name,'NOHRSC_SNOWFALL_'+re.search(r'_(\d+h)_',name)[1].upper())
                for name in links(session,root)
                if re.fullmatch(rf'sfav2_CONUS_\d+h_{stamp}\d{{2}}\.nc',name)]
    if product == 'snodas':
        month = day.strftime('%m_%b')
        # Month names are fixed English, independent of process locale.
        month = f'{day:%m}_'+('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()[day.month-1])
        root = f'{SNODAS}/{"masked" if masked else "unmasked"}/{day:%Y}/{month}/'
        name = f'SNODAS_{stamp}.tar'
        if name in links(session, root): found.append((root+name, 'SNODAS' if masked else 'SNODAS_UNMASKED'))
        return found
    if product == 'stage-iv':
        root = f'{NCEP}/pcpanl/prod/pcpanl.{stamp}/'
        pattern = rf'st4_{region}\.\d{{10}}\.(?:01|06|24)h\.grb2'
        return [(root+name, f'STAGE_IV_{region.upper()}_{name.split(".")[-2].upper()}')
                for name in sorted(links(session,root)) if re.fullmatch(pattern,name)]
    if product == 'gtg' or icing_kind in ('forecast','both'):
        root = f'{NCEP}/dafs/prod/dafs.{stamp}/'
        kind = 'gtg' if product == 'gtg' else 'ifi'
        pattern = rf'dafs\.t(\d{{2}})z\.{kind}\.3km\.{region}\.f(\d{{3}})\.grib2'
        candidates = [(name,re.fullmatch(pattern,name)) for name in links(session,root)]
        candidates = [(name,match) for name,match in candidates if match and (hours is None or int(match[2]) in hours)]
        # One complete available cycle per day; do not combine forecast cycles.
        if candidates:
            cycle = max(int(match[1]) for _,match in candidates)
            found.extend((root+name, f'{kind.upper()}_{region.upper()}') for name,match in candidates if int(match[1]) == cycle)
    if product == 'icing' and icing_kind in ('current','both'):
        root = f'{NCEP}/cip/prod/cip.{stamp}/'
        found.extend((root+name,'CIP_CONUS') for name in links(session,root)
                     if region == 'conus' and re.fullmatch(r'cip\.t\d{2}z\.3km\.grib2',name))
    return sorted(found)
