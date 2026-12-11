"""Small, bounded records for productive ingest comparisons, without weather I/O."""
from datetime import datetime
import os
from pathlib import Path
import threading

from . import telemetry

HISTORY_LIMIT = 100
ATTEMPT_LIMIT = 20


def directory(env):
    return Path(env.get('WEBNMAP_STATE_ROOT', '/data/store/state')) / 'pipelines'


def process_identity(pid):
    try:
        stat = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
        return {'pid_start_ticks': int(stat[19]),
                'boot_id': Path('/proc/sys/kernel/random/boot_id').read_text().strip()}
    except (OSError, ValueError, IndexError):
        return {}


def process_alive(value):
    try:
        pid = int(value['pid'])
        if pid <= 0:
            return False
        os.kill(pid, 0)
    except PermissionError:
        return True
    except (OSError, ValueError, TypeError, KeyError):
        return False
    actual = process_identity(pid)
    if not actual:
        return True
    if 'pid_start_ticks' in value:
        return value['pid_start_ticks'] == actual['pid_start_ticks'] and value.get('boot_id') == actual['boot_id']
    # Old records can point to an unrelated process after PID reuse. Compare
    # process birth with the saved launch time without reading command lines.
    if value.get('started_at'):
        try:
            boot = next(int(line.split()[1]) for line in Path('/proc/stat').read_text().splitlines() if line.startswith('btime '))
            birth = boot + actual['pid_start_ticks'] / os.sysconf('SC_CLK_TCK')
            if abs(birth - datetime.fromisoformat(value['started_at']).timestamp()) > 10:
                return False
        except (OSError, ValueError, StopIteration):
            pass
    return True


def save(state, env):
    root = directory(env)
    # Preserve the last productive invocation through no-op/error/queued polls.
    if telemetry.productive(state):
        suffix = '.last-data-preview.json' if state.get('mode') == 'preview' else '.last-data.json'
        telemetry.atomic_json(root / (state['pipeline'] + suffix), state)
    if not state.get('run_id'):
        return
    history = root / 'history' / state['pipeline']
    history.mkdir(parents=True, exist_ok=True)
    telemetry.atomic_json(history / (state['run_id'] + '.json'), state)
    files = sorted(history.glob('*.json'), key=lambda p: p.stat().st_mtime_ns, reverse=True)
    groups = {True: [], False: []}
    for path in files:
        groups[telemetry.productive(telemetry.read(path))].append(path)
    for productive, limit in ((True, HISTORY_LIMIT), (False, ATTEMPT_LIMIT)):
        for old in groups[productive][limit:]:
            old.unlink(missing_ok=True)


def recent(pipeline, env):
    values = [telemetry.read(path) for path in (directory(env) / 'history' / pipeline).glob('*.json')]
    return sorted((v for v in values if v), key=lambda v: v.get('started_at', ''), reverse=True)


def last_data(pipeline, current, env):
    if telemetry.productive(current) and (current.get('state') not in ('running', 'starting', 'queued') or current.get('work_seconds', 0) > 0):
        return current.copy()
    suffix = '.last-data-preview.json' if current.get('mode') == 'preview' else '.last-data.json'
    saved = telemetry.read(directory(env) / (pipeline + suffix))
    if not telemetry.productive(saved):
        return {}
    if saved.get('mode', 'run') != current.get('mode', 'run'):
        return {}  # Preview measurements are not a production baseline.
    return saved


def recover_failure(pipeline, state, env):
    """Read only the matching attempt from an existing cron log, never invent a cause."""
    reason = state.get('failure_reason', '')
    missing_context = ('IncompleteCycleError' in reason or 'no forecast hours are complete' in reason) and 'is not locally complete:' not in reason
    if (reason and not missing_context) or state.get('state') not in ('failed', 'interrupted'):
        return {}
    root = Path(env.get('WEBNMAP_INGEST_LOG_ROOT', str(Path.home() / '.local/state/webnmap/log')))
    path = root / (pipeline + '.log')
    try:
        start = datetime.fromisoformat(state['started_at'])
        finish = datetime.fromisoformat(state['finished_at'])
        with path.open('rb') as stream:
            stream.seek(max(0, path.stat().st_size - 1024 * 1024))
            lines = stream.read().decode('utf-8', errors='replace').splitlines()
    except (OSError, ValueError, KeyError):
        return {}
    selected = []
    matching = False
    for line in lines:
        # Python's existing logs use the execution host's local timezone.
        try:
            stamp = datetime.strptime(line[:23], '%Y-%m-%d %H:%M:%S,%f').astimezone()
        except ValueError:
            if matching:
                selected.append(line)
            continue
        matching = start.timestamp() - 1 <= stamp.timestamp() <= finish.timestamp() + 1
        if matching:
            selected.append(line)
    if not selected:
        return {}
    # Exclude the launcher's generic final exit line when selecting a cause.
    selected = [line for line in selected if f'FAILED pipeline={pipeline}' not in line]
    reason = telemetry.failure_reason(reason or '\n'.join(selected), state.get('exit_code', 1), env)
    details = [telemetry.redact(line, env) for line in selected if 'is not locally complete:' in line]
    if details:
        reason += '\n' + '\n'.join(details[-2:])
    return {'failure_reason': reason[-3000:], 'diagnostic_source': str(path)}


class Overlap:
    """Sample other CLI jobs during execution; no commands, environment or DB access."""
    def __init__(self, pipeline, env, interval=.5):
        self.pipeline, self.root, self.interval = pipeline, directory(env), interval
        self.stop = threading.Event()
        self.peak = self.samples = self.total = 0
        self.heavy_peak = self.heavy_total = 0
        self.peers = set()
        self.thread = threading.Thread(target=self._run, daemon=True, name='ingest-overlap')

    def sample(self):
        peers = []
        heavy = 0
        for path in self.root.glob('*.json'):
            if path.stem == self.pipeline or '.' in path.stem:
                continue
            value = telemetry.read(path)
            if value.get('state') != 'running':
                continue
            if not process_alive(value):
                continue
            peers.append(path.stem)
            heavy += int(value.get('heavy_job_slots', 0) > 0)
        self.peers.update(peers)
        self.peak = max(self.peak, len(peers))
        self.total += len(peers)
        self.heavy_total += heavy
        self.heavy_peak = max(self.heavy_peak, heavy)
        self.samples += 1

    def _run(self):
        while not self.stop.wait(self.interval):
            self.sample()

    def start(self):
        self.sample()
        self.thread.start()

    def finish(self):
        self.stop.set()
        self.thread.join(timeout=2)
        return {'peak_other_ingests': self.peak,
                'mean_other_ingests': round(self.total / max(1, self.samples), 2),
                'peak_other_heavy_ingests': self.heavy_peak,
                'mean_other_heavy_ingests': round(self.heavy_total / max(1, self.samples), 2),
                'overlapping_pipelines': sorted(self.peers)}
