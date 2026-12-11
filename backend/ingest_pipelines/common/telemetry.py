"""Opt-in, dependency-free byte accounting for CLI ingest runs.

Counters describe work performed by this invocation, never the size of an
existing archive. A separate sidecar lets status read live metrics without
interfering with the launcher's lifecycle record. Threads/processes share a
file lock; telemetry failures must not change weather publication behavior.
"""
import fcntl
from contextvars import ContextVar
from functools import wraps
import inspect
from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import time
import uuid

LOG = logging.getLogger(__name__)
COUNTERS = ('input_bytes', 'output_bytes', 'download_bytes', 'new_data_units', 'changed_rows', 'work_seconds')
_current_work = ContextVar('ingest_work', default=None)


def read(path):
    try:
        value = json.loads(Path(path).read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def atomic_json(path, value):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(value, stream, indent=2)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _update(counts, transfer=None, fields=None, publication=None, work_cycles=(), work_sample=None):
    filename = os.environ.get('WEBNMAP_INGEST_METRICS')
    if not filename:
        return
    path = Path(filename)
    try:
        with path.with_suffix('.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            value = read(path)
            for key, count in counts.items():
                value[key] = value.get(key, 0) + count
            value.update(fields or {})
            if publication is not None:
                cycles = value.setdefault('cycles', {})
                key = publication['source'] + '/' + publication['cycle']
                entry = cycles.setdefault(key, {**publication, 'new_leads': []})
                entry['new_leads'] = sorted(set(entry['new_leads']) | set(publication['new_leads']))
                entry['expected_leads'] = sorted(set(entry['expected_leads']) | set(publication['expected_leads']))
            for key, seconds in work_cycles:
                entry = value.get('cycles', {}).get(key)
                if entry is not None:
                    entry['work_seconds'] = entry.get('work_seconds', 0) + seconds
            if work_sample is not None:
                value['work_samples'] = (value.get('work_samples', []) + [work_sample])[-20:]
            if transfer is not None:
                # Integrate wall time while at least one request is active.
                # This gives aggregate throughput for parallel downloads with
                # storage bounded by concurrency, even for a continuous job.
                now = time.monotonic()
                active = set(value.get('_active_downloads', []))
                seconds = value.get('download_seconds', 0)
                if active:
                    seconds += max(0, now - value['_download_updated'])
                identity, action = transfer
                if action == 'start':
                    active.add(identity)
                elif action == 'end':
                    active.discard(identity)
                value.update(download_seconds=seconds, _download_updated=now,
                             _active_downloads=sorted(active))
            atomic_json(path, value)
    except (OSError, ValueError, TypeError):
        LOG.warning('Could not update ingest byte metrics', exc_info=False)


def enable(*names):
    """Mark supported counters as measured, including a run that does no work."""
    _update({key: 0 for key in names})


def input_bytes(count):
    _update({'input_bytes': count})


def changed_rows(count):
    """Call only after the transaction commits; duplicates and rollbacks add zero."""
    if isinstance(count, int) and count >= 0:
        _update({'changed_rows': count})
        if count:
            mark_work(rows=count)


def report(**fields):
    _update({}, fields=fields)


def input_file(path):
    if os.environ.get('WEBNMAP_INGEST_METRICS'):
        try:
            input_bytes(Path(path).stat().st_size)
        except OSError:
            LOG.warning('Could not measure ingest input size')


def published(path, *, data=True, publication=None):
    """Measure only newly published files; immutable replays do not call this."""
    if os.environ.get('WEBNMAP_INGEST_METRICS'):
        try:
            path = Path(path)
            size = sum(p.stat().st_size for p in path.rglob('*') if p.is_file()) if path.is_dir() else path.stat().st_size
            _update({'output_bytes': size, 'new_data_units': int(data)}, publication=publication)
            if data:
                mark_work(publication, units=1, name=path.name)
        except OSError:
            LOG.warning('Could not measure published size')


def mark_work(publication=None, *, units=0, rows=0, name=None):
    """Notify the timing scope about data already counted by a writer/thread."""
    current = _current_work.get()
    if current is not None:
        current.changed = True
        current.units += units
        current.rows += rows
        if name and len(current.names) < 3:
            current.names.add(name)
        if publication:
            current.cycles.add(publication['source'] + '/' + publication['cycle'])


def resource_usage():
    import resource
    own = resource.getrusage(resource.RUSAGE_SELF)
    children = resource.getrusage(resource.RUSAGE_CHILDREN)
    return {'cpu_seconds': own.ru_utime + own.ru_stime + children.ru_utime + children.ru_stime,
            'peak_rss_bytes': max(own.ru_maxrss, children.ru_maxrss) * 1024}


class Work:
    """Time finite file/batch processing only when it persisted new data.

    Nesting folds into the enclosing operation, so fetch/decode/write contexts
    do not count the same wall time twice. Watcher idle time stays outside.
    """
    def __enter__(self):
        self.started = time.monotonic()
        self.cpu_started = resource_usage()['cpu_seconds']
        self.changed, self.cycles = False, set()
        self.units = self.rows = 0
        self.names = set()
        self.parent = _current_work.get()
        self.token = _current_work.set(self)
        enable('work_seconds')
        return self

    def __exit__(self, *exc):
        _current_work.reset(self.token)
        if not self.changed:
            return
        if self.parent is not None:
            self.parent.changed = True
            self.parent.cycles.update(self.cycles)
            self.parent.units += self.units
            self.parent.rows += self.rows
            self.parent.names.update(sorted(self.names)[:max(0, 3 - len(self.parent.names))])
        else:
            seconds = time.monotonic() - self.started
            usage = resource_usage()
            sample = {'finished_at': datetime.now(timezone.utc).isoformat(), 'seconds': seconds,
                      'cpu_seconds': max(0, usage['cpu_seconds'] - self.cpu_started),
                      'new_data_units': self.units, 'changed_rows': self.rows,
                      'files': sorted(self.names), 'cycles': sorted(self.cycles)}
            _update({'work_seconds': seconds}, fields=usage, work_sample=sample,
                    work_cycles=[(key, seconds) for key in self.cycles] if len(self.cycles) == 1 else ())


def work(function):
    if inspect.iscoroutinefunction(function):
        @wraps(function)
        async def asynchronous(*args, **kwargs):
            with Work():
                return await function(*args, **kwargs)
        return asynchronous
    @wraps(function)
    def synchronous(*args, **kwargs):
        with Work():
            return function(*args, **kwargs)
    return synchronous


class Transfer:
    """Count received response-body bytes, including partial failed transfers.

    Start before issuing a request. Time includes connection/headers/body, but
    excludes subsequent decoding and publication. Streaming callers use add().
    Periodic snapshots keep live status useful for large transfers.
    """
    def __enter__(self):
        self.flushed = time.monotonic()
        self.identity = uuid.uuid4().hex
        self.count = 0
        _update({'download_bytes': 0}, (self.identity, 'start'))
        return self

    def add(self, count):
        self.count += count
        if time.monotonic() - self.flushed >= 5:
            self.flush()

    def flush(self, action='flush'):
        now = time.monotonic()
        _update({'download_bytes': self.count}, (self.identity, action))
        self.count = 0
        self.flushed = now

    def __exit__(self, *exc):
        self.flush('end')


def metrics(path, *, live=True, run_id=None):
    value = read(path)
    if run_id is not None and value.get('run_id') != run_id:
        return {}
    result = {key: value[key] for key in (*COUNTERS, 'download_seconds', 'cycles', 'cpu_seconds',
              'peak_rss_bytes', 'outcome', 'waiting_reason', 'work_samples') if key in value}
    if live and value.get('_active_downloads'):
        result['download_seconds'] = result.get('download_seconds', 0) + max(0, time.monotonic() - value['_download_updated'])
    seconds = result.get('download_seconds', 0)
    if seconds > 0 and 'download_bytes' in result:
        result['download_bytes_per_second'] = result['download_bytes'] / seconds
    return result


def productive(value):
    """Downloads/inputs alone cannot prove that anything new was persisted."""
    if value.get('mode', 'run') not in ('run', 'preview'):
        return False
    if 'new_data_units' in value or 'changed_rows' in value:
        return value.get('new_data_units', 0) > 0 or value.get('changed_rows', 0) > 0
    # Earlier byte-aware records predate explicit publication counters.
    return value.get('pipeline') != 'zarr-sync' and value.get('output_bytes', 0) > 0


def redact(message, env):
    """Keep diagnostics useful without persisting credentials/SQL arguments."""
    message = str(message)
    for key, value in sorted(env.items(), key=lambda item: len(str(item[1])), reverse=True):
        if re.search(r'PASSWORD|PASSWD|TOKEN|SECRET|KEY|CONN|DSN|CREDENTIAL|RUN_CMD', key, re.I) and len(str(value)) >= 4:
            message = message.replace(str(value), '[redacted]')
    message = re.sub(r'([a-z][a-z0-9+.-]*://)[^\s/@]+:[^\s/@]+@', r'\1[redacted]@', message, flags=re.I)
    message = re.sub(r'(https?://[^\s?]+)\?[^\s]+', r'\1?[redacted]', message)
    message = re.sub(r'((?:password|passwd|token|secret|api[_-]?key)\s*[=:]\s*)[^\s,;]+', r'\1[redacted]', message, flags=re.I)
    lines = [line for line in message.splitlines() if not re.search(r'^\s*\[(?:SQL|parameters):|^\s*(?:SELECT|INSERT|UPDATE|DELETE)\b', line, re.I)]
    return '\n'.join(lines)[-2000:]


def failure_reason(tail, code, env):
    clean = redact(tail, env)
    lines = [line.strip() for line in clean.splitlines() if line.strip()]
    # Prefer exception leaves or explicit error logs to final count summaries.
    errors = list(dict.fromkeys(line for line in lines if not line.startswith(('raise ', 'File ')) and re.search(r'\b(?:\w*(?:Error|Exception)|ERROR|CRITICAL|FATAL)\b|: error:', line)))
    if not errors:
        errors = list(dict.fromkeys(line for line in lines if re.search(r'\bfailed\b', line)))
    if errors:
        leaves = [line for line in errors if re.match(r'^(?:[\w]+\.)*\w*(?:Error|Exception):', line)]
        if leaves:
            return '\n'.join(leaves[-4:])[-2000:]
        return '\n'.join(errors[-4:])[-2000:]
    if code < 0:
        try:
            import signal
            return f'Terminated by {signal.Signals(-code).name}'
        except ValueError:
            return f'Terminated by signal {-code}'
    return f'Exited with code {code}' + (f': {lines[-1]}' if lines else ' (no stderr diagnostic)')
