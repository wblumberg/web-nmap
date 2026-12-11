"""Discover RRFS and IFS ENS runs from dynamical.org's status feed."""
from datetime import datetime, timezone
import json
import logging
from urllib.request import urlopen
from backend.ingest_pipelines.common.progress import timed

FEED_URL = 'https://assets.dynamical.org/wxopticon/feed.json'

PRODUCTS = {
    'rrfs': {
        'rrfs84': 'noaa-rrfs-forecast-84-hour-virtual',
        'rrfs18': 'noaa-rrfs-forecast-18-hour-virtual',
        'rrfs_subhourly': 'noaa-rrfs-forecast-sub-hourly-virtual',
    },
    # These are upstream ECMWF feeds, not the virtual Zarr stores themselves.
    'ifs_ens': {
        'long': 'external-ecmwf-ifs-ens-long-aws',
        'short': 'external-ecmwf-ifs-ens-short-aws',
    },
}


def parse_cycle(value):
    cycle = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if cycle.tzinfo is None:
        raise ValueError('feed initialization must include a timezone')
    cycle = cycle.astimezone(timezone.utc)
    if cycle.minute or cycle.second or cycle.microsecond:
        raise ValueError('feed initialization must be on a whole hour')
    return cycle


def feed_for_cycle(model, cycle):
    hour = cycle.hour
    if model == 'rrfs':
        return 'rrfs84' if hour % 6 == 0 else 'rrfs18' if hour % 3 == 0 else 'rrfs_subhourly'
    if model == 'ifs_ens':
        if hour not in (0, 6, 12, 18):
            raise ValueError('IFS ENS cycles must be at 00, 06, 12 or 18 UTC')
        return 'long' if hour in (0, 12) else 'short'
    raise ValueError(f'Unsupported feed model: {model}')


@timed(logging.getLogger(__name__), 'Fetch dynamical.org cycle status')
def fetch_feed():
    with urlopen(FEED_URL, timeout=30) as response:
        feed = json.load(response)
    if not isinstance(feed, dict) or not isinstance(feed.get('products'), dict):
        raise ValueError('dynamical.org feed has no products object')
    return feed


def latest_run(model, feed, now=None):
    products = feed['products']
    now = now or datetime.now(timezone.utc)
    candidates = []
    for kind, product_id in PRODUCTS[model].items():
        product = products.get(product_id)
        if not isinstance(product, dict) or not isinstance(product.get('runs'), list):
            raise ValueError(f'dynamical.org feed is missing runs for {product_id}')
        for item in product['runs']:
            cycle = parse_cycle(item['init_time'])
            if cycle > now or feed_for_cycle(model, cycle) != kind:
                continue
            status = item['status']
            if status not in ('complete', 'in_flight', 'pending', 'failed'):
                raise ValueError(f'{product_id}: unknown run status {status!r}')
            if status == 'complete' or (status == 'in_flight' and item['leads_available'] > 0):
                candidates.append((cycle, kind, item))
    if not candidates:
        raise ValueError(f'No available {model} run in dynamical.org feed')
    return max(candidates, key=lambda candidate: candidate[0])
