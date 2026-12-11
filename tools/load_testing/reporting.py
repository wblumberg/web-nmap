"""Bounded cache and HTTP summaries; no raw URLs, headers, or response bodies."""
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path


CACHE_STATUSES = frozenset(('HIT', 'MISS', 'EXPIRED', 'STALE', 'BYPASS', 'DYNAMIC',
                           'UPDATING', 'REVALIDATED', 'NONE', 'UNKNOWN'))


class DeliverySummary:
    def __init__(self):
        self.groups = {}

    def record(self, name, status, headers, size, failed):
        group = self.groups.setdefault(name, {'requests': 0, 'failures': 0,
            'response_body_bytes': 0, 'status_counts': Counter(), 'cache_counts': Counter(),
            'cloudflare_locations': Counter(), 'age_samples': 0,
            'age_min_seconds': None, 'age_max_seconds': None})
        cache = headers.get('CF-Cache-Status', '').upper()
        cache = cache if cache in CACHE_STATUSES else 'UNREPORTED'
        group['requests'] += 1
        group['failures'] += bool(failed)
        group['response_body_bytes'] += size
        group['status_counts'][str(status)] += 1
        group['cache_counts'][cache] += 1
        ray = headers.get('CF-Ray', '')
        location = ray.rsplit('-', 1)[-1]
        if len(location) == 3 and location.isascii() and location.isalpha():
            group['cloudflare_locations'][location.upper()] += 1
        age = headers.get('Age', '')
        if age.isascii() and age.isdigit() and len(age) <= 12:
            seconds = int(age)
            group['age_samples'] += 1
            previous_min = group['age_min_seconds']
            previous_max = group['age_max_seconds']
            group['age_min_seconds'] = seconds if previous_min is None else min(seconds, previous_min)
            group['age_max_seconds'] = seconds if previous_max is None else max(seconds, previous_max)

    def document(self, **metadata):
        return {'version': 1, 'recorded_at': datetime.now(timezone.utc).isoformat(),
                **metadata, 'groups': self.groups,
                'byte_semantics': 'Consumed HTTP response bodies; excludes TLS/HTTP overhead. '
                    'Client decompression may change byte counts. Measure origin egress separately.'}


def write_report(path, document):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'{path.name}.{os.getpid()}.tmp')
    temporary.write_text(json.dumps(document, indent=2, sort_keys=True) + '\n')
    temporary.replace(path)
