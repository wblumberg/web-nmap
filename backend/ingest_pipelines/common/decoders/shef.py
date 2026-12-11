"""Lossless SHEF parameter storage, with a small, explicit plotting projection.

The pinned USACE parser handles SHEF grammar, time zones and unit conversion.
All parameters remain in ``shef``; plotting aliases never define what is saved.
"""
from copy import deepcopy
from datetime import datetime, timezone
from io import StringIO
import math
import re

from .surface import MARKER

START = re.compile(r'(?m)^\s*\.[ABE]R?\s+')


def _priority(value):
    # Replaying an old original cannot undo a revision. Bulletin issue time
    # precedes local receipt time so a late archive replay does not win.
    return (value['revised'], value.get('creation_time') or '',
            value['bulletin_time'], value['received_at'])


def project(parameters):
    """Build display fields only from instantaneous, reported, unqualified data.

    Raw QC flags, missing values, extremes, forecasts and alternate durations
    remain available in ``shef``, without becoming ordinary weather samples.
    """
    result = {}
    candidates = {}
    for key, item in sorted(parameters.items()):
        result['shef_' + key] = item['value']
        code = item['parameter_code']
        if (code[3] != 'R' or code[5:] != 'ZZ' or item['duration'] != 0
                or item['qualifier'] != 'Z' or item['value'] is None):
            continue
        pe = code[:2]
        if pe not in candidates or _priority(item) > _priority(candidates[pe]):
            candidates[pe] = item
    for pe, item in candidates.items():
        value = item['value']  # USACE normalizes DU SI and EN to English units.
        alias = {'HG': 'stage_ft', 'QR': 'flow_kcfs', 'HP': 'pool_ft',
                 'TW': 'water_tmpf', 'TA': 'tmpf', 'TD': 'dwpf',
                 'XR': 'relh', 'UD': 'drct', 'PC': 'precip_counter_in'}.get(pe)
        if alias:
            result[alias] = value
        if pe in ('TA', 'TD', 'TW'):
            result[{'TA': 'tmpc', 'TD': 'dwpc', 'TW': 'sstc'}[pe]] = (value - 32) * 5 / 9
        if pe == 'US':
            result['sknt'] = value / 1.150779448
        if pe == 'UP':
            result['gust'] = value / 1.150779448
    return result


def merge_properties(old, incoming):
    """Merge individual sensors/durations, rather than replacing a whole report."""
    parameters = deepcopy(old.get('shef', {}))
    for key, item in incoming['shef'].items():
        previous = parameters.get(key)
        # Identical retransmissions must not advance receipt priority.
        content = lambda entry: {k: v for k, v in entry.items() if k != 'received_at'}
        if previous is not None and content(previous) == content(item):
            continue
        if previous is None or _priority(item) >= _priority(previous):
            parameters[key] = deepcopy(item)
    base = {k: v for k, v in old.items()
            if not k.startswith('shef_') and k not in project(old.get('shef', {}))}
    base.update({k: v for k, v in incoming.items() if k not in project(incoming['shef'])})
    base['shef'] = parameters
    base.update(project(parameters))
    return base


def decode_shef(body, received, stations, *, reference=None, header='', on_error=None):
    """Return one point per station/time, retaining every parameter and raw message.

    Unknown positions and parser errors are strict by default. With on_error,
    an entire erroneous SHEF message is quarantined; its partial parse is discarded.
    """
    try:
        from shef.shef_parser import ShefParser
        from shef.constants import PE_CONVERSIONS
    except ImportError as exc:
        raise ValueError('SHEF requires shef-parser==1.11.0; install environments/python/backend.yaml') from exc

    class CheckedParser(ShefParser):
        # The upstream CLI logs errors and may return partial data or exit the
        # process. Collect them here so our transaction/quarantine owns failure.
        def error(self, message_text, count_error=True):
            self.errors.append(message_text)

        def critical(self, message_text):
            raise ValueError(message_text)

    parser = CheckedParser(1, reject_problematic=True)
    parser.errors = []
    parser.set_input(StringIO(body))
    points = {}
    found = False
    while True:
        parser.errors.clear()
        message = parser.get_next_message()
        if not message:
            if parser.errors:
                raise ValueError('; '.join(parser.errors))
            break
        found = True
        raw = parser._raw_message  # pinned parser exposes raw messages only here
        try:
            records = parser.parse_message()
            if parser.errors:
                raise ValueError('; '.join(parser.errors))
            batch = []
            for rec in records:
                station = stations.get(rec.location)
                if station is None:
                    raise ValueError(f'SHEF station {rec.location} needs a verified position in --shef-stations CSV')
                valid = datetime.fromisoformat(rec.obstime.isoformat()).astimezone(timezone.utc)
                code, duration = rec.parameter_code, rec.duration_code_number
                creation = rec.create_time.isoformat() if rec.create_time else None
                value = rec.value
                if not math.isfinite(value):
                    raise ValueError('nonfinite SHEF value')
                item = dict(parameter_code=code, original_code=rec.orig_parameter_code,
                            duration=duration, value=None if value == -9999 else value,
                            units=PE_CONVERSIONS.get(code[:2], (None, None))[1],
                            qualifier=rec.qualifier, revised=bool(rec.revised),
                            creation_time=creation, bulletin_time=(reference or received).isoformat(),
                            received_at=received.isoformat(), message_source=rec.message_source,
                            time_series_code=rec.time_series_code, comment=rec.comment,
                            raw_report=raw, bulletin_header=header)
                # Forecast runs sharing a valid time must coexist. Observational
                # revisions of the same sensor/duration replace that value only.
                key = f'{code}_{duration}'
                if code[3] != 'R':
                    key += '_' + (creation or (reference or received).isoformat())
                props = dict(station_id=rec.location, ingest_decoder=MARKER,
                             report_format='SHEF', shef={key: item})
                props.update(project(props['shef']))
                batch.append(dict(source_id='SHEF', station_id=rec.location, valid_time=valid,
                                  lat=station.latitude, lon=station.longitude, properties=props))
            # Validate every record in the message before accepting any of it.
            for row in batch:
                identity = (row['station_id'], row['valid_time'])
                if identity in points:
                    points[identity]['properties'] = merge_properties(points[identity]['properties'], row['properties'])
                else:
                    points[identity] = row
        except Exception as exc:
            if on_error is None:
                raise ValueError(f'SHEF: {exc}') from exc
            on_error(dict(kind='shef', format='SHEF', raw_report=raw,
                          bulletin_header=header, error_type=type(exc).__name__, error=str(exc)))
    if not found:
        raise ValueError('no recognizable SHEF .A/.B/.E messages')
    return list(points.values())
