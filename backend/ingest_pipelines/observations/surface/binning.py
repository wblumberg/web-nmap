"""Optional, evenly spaced UTC nominal bins for METAR and marine reports."""
from datetime import datetime, timedelta, timezone
import hashlib
import math


def nominal_time(value, minutes):
    if minutes not in (5, 10, 20, 60):
        raise ValueError('bin minutes must be 5, 10, 20 or 60')
    if value.tzinfo is None:
        raise ValueError('observation time must include a timezone')
    value = value.astimezone(timezone.utc)
    epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
    step = timedelta(minutes=minutes)
    slots = (value - epoch + step / 2) // step
    return epoch + slots * step


def bin_rows(rows, minutes, *, reference=None, max_age_hours=None, future_minutes=15):
    """Keep originals in properties; DB collisions select latest actual report."""
    nominal_time(datetime.now(timezone.utc), minutes)  # validate even for empty inputs
    if max_age_hours is not None and (not math.isfinite(max_age_hours) or max_age_hours < 0 or reference is None):
        raise ValueError('nonnegative max age requires a reference time')
    if not math.isfinite(future_minutes) or future_minutes < 0:
        raise ValueError('future tolerance must be nonnegative')
    result = []
    for row in rows:
        if row['source_id'] not in ('SAO', 'SHIP'):
            result.append(row)
            continue
        observed = row['valid_time']
        if max_age_hours is not None and not (reference-timedelta(hours=max_age_hours)
                <= observed <= reference+timedelta(minutes=future_minutes)):
            continue
        props = dict(row['properties'])
        report = {key: props.get(key) for key in ('raw_report', 'received_at', 'correction_revision')}
        report['observation_time'] = observed.isoformat()
        identity = hashlib.sha256((observed.isoformat()+'\n'+str(props.get('raw_report'))).encode()).hexdigest()
        props.update(observation_time=observed.isoformat(), surface_bin_minutes=minutes,
                     nominal_time=nominal_time(observed, minutes).isoformat(), bin_reports={identity: report})
        result.append({**row, 'valid_time': nominal_time(observed, minutes), 'properties': props})
    return result


# Actual observation time outranks receipt order. Corrections win only for the
# same observed time. History merges on every conflict, including older replays.
_NEWER = """(CAST(EXCLUDED.properties->>'observation_time' AS timestamptz),
 COALESCE(CAST(EXCLUDED.properties->>'correction_revision' AS integer),0),
 CAST(EXCLUDED.properties->>'received_at' AS timestamptz)) >=
 (COALESCE(CAST(points.properties->>'observation_time' AS timestamptz),points.valid_time),
 COALESCE(CAST(points.properties->>'correction_revision' AS integer),0),
 CAST(points.properties->>'received_at' AS timestamptz))"""


def insert_sql(base):
    prefix = base[:base.index('DO UPDATE')]
    # Preserve a pre-binning row too if its exact timestamp matches a new bin.
    previous = """CASE WHEN points.properties ? 'raw_report' THEN
      jsonb_build_object(md5(points.valid_time::text || COALESCE(points.properties->>'raw_report','')),
        jsonb_build_object('observation_time',COALESCE(points.properties->>'observation_time',points.valid_time::text),
          'raw_report',points.properties->'raw_report','received_at',points.properties->'received_at',
          'correction_revision',points.properties->'correction_revision')) ELSE '{}'::jsonb END"""
    history = f"(COALESCE(points.properties->'bin_reports',({previous})) || (EXCLUDED.properties->'bin_reports'))"
    return prefix + f"""DO UPDATE SET
 geom=CASE WHEN {_NEWER} THEN EXCLUDED.geom ELSE points.geom END,
 properties=jsonb_set(CASE WHEN {_NEWER} THEN EXCLUDED.properties ELSE points.properties END,
 '{{bin_reports}}', {history})
"""
