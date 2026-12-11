"""Dependency-free ingest status on stderr, with monotonic stage timings."""
from contextlib import ContextDecorator
from collections import deque
from functools import wraps
import logging
import inspect
import math
import os
import threading
import time

LOG_FORMAT = '%(asctime)s %(levelname)s %(name)s: %(message)s'


def positive_seconds(value):
    seconds = float(value)
    if not math.isfinite(seconds) or seconds <= 0:
        raise ValueError('progress interval must be positive and finite')
    return seconds


def add_progress_arguments(parser):
    group = parser.add_mutually_exclusive_group()
    if '--verbose' not in parser._option_string_actions:
        group.add_argument('-v', '--verbose', action='store_true', help='Include individual field/chunk progress')
    group.add_argument('-q', '--quiet', action='store_true', help='Only report warnings and errors')
    parser.add_argument('--progress-interval', type=positive_seconds,
                        default=positive_seconds(os.environ.get('WEBNMAP_PROGRESS_INTERVAL', '30')),
                        metavar='SECONDS', help='Status heartbeat interval (default: 30 seconds)')


def configure_logging(args):
    level = ('DEBUG' if getattr(args, 'verbose', False) else 'WARNING' if getattr(args, 'quiet', False) else
             getattr(args, 'log_level', None) or os.environ.get('WEBNMAP_INGEST_LOG_LEVEL', 'INFO'))
    # Keep dependency debug chatter out of --verbose while enabling our fields.
    logging.basicConfig(level=logging.WARNING if level in ('WARNING', 'ERROR') else logging.INFO,
                        format=LOG_FORMAT)
    for name in ('backend.ingest_pipelines', 'dynamical_forecasts', 'sfcoa_hrrr',
                 'goes_zarr_ingest', 'mrms_zarr_ingest', 'zarr_sync', 'grib2_to_zarr'):
        logging.getLogger(name).setLevel(level)
    os.environ['WEBNMAP_PROGRESS_INTERVAL'] = str(getattr(args, 'progress_interval', 30))
    os.environ['WEBNMAP_INGEST_LOG_LEVEL'] = level


class Stage(ContextDecorator):
    """Start/end messages and a heartbeat, even while one blocking call runs.

    Updates count completed work, never scheduled tasks. The heartbeat thread
    only reads counters and logs; it never touches arrays, files or data stores.
    """
    def __init__(self, logger, label, *, total=None, interval=None, pending=(), work_total=None):
        self.logger, self.label, self.total = logger, label, total
        self.interval = positive_seconds(interval if interval is not None else
                                         os.environ.get('WEBNMAP_PROGRESS_INTERVAL', '30'))
        self.completed = 0
        self.pending = pending
        self.detail = ''
        self.outcome = 'DONE'
        self.work_total, self.work_done = work_total, 0
        self._work_samples = deque(maxlen=8)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = None

    def _snapshot(self):
        elapsed = max(time.monotonic() - self.started, 0)
        with self._lock:
            done, total, detail = self.completed, self.total, self.detail
            work_total, work_done = self.work_total, self.work_done
            work_seconds, samples = sum(self._work_samples), len(self._work_samples)
        message = f'{self.label} elapsed={elapsed:.1f}s'
        if total is not None:
            message += f' progress={done}/{total}'
            if total:
                message += f' ({100 * done / total:.1f}%)'
            if work_total is None and done and elapsed > 0:
                message += f' rate={done / elapsed:.2f}/s'
                if done < total:
                    message += f' ETA~{elapsed * (total - done) / done:.1f}s'
        elif done:
            message += f' completed={done}'
        if work_total is not None:
            message += f' processing={work_done}/{work_total}'
            if samples and work_seconds > 0:
                message += f' processing_rate={samples / work_seconds:.2f}/s'
                if work_done < work_total:
                    message += f' ETA~{work_seconds / samples * (work_total - work_done):.1f}s'
        return message + (f' {detail}' if detail else '')

    def _heartbeat(self):
        while not self._stop.wait(self.interval):
            self.logger.info('RUNNING %s', self._snapshot())

    def __enter__(self):
        self.started = time.monotonic()
        self.logger.info('START %s%s', self.label, f' total={self.total}' if self.total is not None else '')
        if self.logger.isEnabledFor(logging.INFO):
            self._thread = threading.Thread(target=self._heartbeat, name='ingest-status', daemon=True)
            self._thread.start()
        return self

    def update(self, completed=None, *, total=None, detail='', force=False):
        with self._lock:
            self.completed = self.completed + 1 if completed is None else completed
            if total is not None:
                self.total = total
            self.detail = detail
        level = logging.INFO if force else logging.DEBUG
        if self.logger.isEnabledFor(level):
            self.logger.log(level, 'PROGRESS %s', self._snapshot())

    def record_work(self, seconds):
        """Measure actual processing separately from fast already-published skips."""
        with self._lock:
            self.work_done += 1
            self._work_samples.append(max(seconds, 0))

    def __exit__(self, exc_type, exc, traceback):
        self._stop.set()
        if self._thread is not None:
            self._thread.join()
        outcome = ('INTERRUPTED' if isinstance(exc, (KeyboardInterrupt, SystemExit)) else 'FAILED') if exc else self.outcome
        if isinstance(exc, SystemExit):
            outcome = 'DONE' if exc.code in (None, 0) else 'FAILED'
        elif exc and isinstance(exc, self.pending):
            outcome = 'PENDING'
        level = logging.INFO if outcome in ('DONE', 'PENDING') else logging.WARNING if outcome == 'INTERRUPTED' else logging.ERROR
        self.logger.log(level, '%s %s%s', outcome, self._snapshot(), f' reason={exc}' if exc and outcome != 'DONE' else '')
        return False

    def _recreate_cm(self):
        return Stage(self.logger, self.label, total=self.total, interval=self.interval, pending=self.pending,
                     work_total=self.work_total)


def timed(logger, label, *, pending=(), exit_code=False):
    """Create a fresh stage per call (including each CLI/programmatic invocation)."""
    def decorate(function):
        if inspect.iscoroutinefunction(function):
            @wraps(function)
            async def async_wrapped(*args, **kwargs):
                with Stage(logger, label, pending=pending) as stage:
                    result = await function(*args, **kwargs)
                    if exit_code and result:
                        stage.outcome, stage.detail = 'FAILED', f'exit_code={result}'
                    return result
            return async_wrapped
        @wraps(function)
        def wrapped(*args, **kwargs):
            with Stage(logger, label, pending=pending) as stage:
                result = function(*args, **kwargs)
                if exit_code and result:
                    stage.outcome, stage.detail = 'FAILED', f'exit_code={result}'
                return result
        return wrapped
    return decorate


def dask_stage(logger, label):
    """Lazy import keeps ordinary pipeline discovery free of scientific packages."""
    if not logger.isEnabledFor(logging.INFO):
        return Stage(logger, label)
    from dask.callbacks import Callback

    class TaskStage(Stage):
        def __enter__(self):
            super().__enter__()
            self.callback = Callback(start_state=self._start, posttask=self._task)
            self.callback.__enter__()
            return self

        def _start(self, graph, state):
            self.update(0, total=len(state['ready']) + len(state['waiting']) + len(state['running']),
                        detail='Dask tasks (read/compute/compress/write)')

        def _task(self, *args):
            with self._lock:
                self.completed += 1
                report = self.completed % 100 == 0 or self.completed == self.total
            if report and self.logger.isEnabledFor(logging.DEBUG):
                self.logger.debug('PROGRESS %s', self._snapshot())

        def __exit__(self, *args):
            self.callback.__exit__(*args)
            return super().__exit__(*args)

    return TaskStage(logger, label)
