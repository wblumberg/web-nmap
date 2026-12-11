"""A shared admission pool for heavy CLI jobs; leases release on process exit.

These are cooperative concurrency budgets, not OS CPU or memory limits. Short
observation jobs and continuous LDM consumers never wait for a forecast slot.
"""
from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
import logging
import math
import os
from pathlib import Path
import time

from .configuration import load_configuration
from .common.progress import Stage

LOG = logging.getLogger(__name__)
NATIVE_THREADS = ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS',
                  'BLIS_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS', 'NUMEXPR_NUM_THREADS')


def machine_capacity():
    cpus = len(os.sched_getaffinity(0)) if hasattr(os, 'sched_getaffinity') else os.cpu_count() or 1
    memory = os.sysconf('SC_PHYS_PAGES') * os.sysconf('SC_PAGE_SIZE') / 1024**3
    # Respect container limits when this checkout is run in a cgroup v2 container.
    try:
        quota, period = Path('/sys/fs/cgroup/cpu.max').read_text().split()
        if quota != 'max':
            cpus = min(cpus, max(1, math.floor(int(quota) / int(period))))
    except (OSError, ValueError):
        pass
    try:
        limit = Path('/sys/fs/cgroup/memory.max').read_text().strip()
        if limit != 'max':
            memory = min(memory, int(limit) / 1024**3)
    except (OSError, ValueError):
        pass
    return cpus, memory


def positive_integer(value, label):
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f'{label} must be a positive integer')
    return value


@dataclass(frozen=True)
class Budget:
    slots: int
    worker_limit: int
    workers: int
    native_threads: int


def budget(job, env, native, config=None):
    config = config if config is not None else load_configuration('resources', env)
    profiles = config['pipelines']
    if job['id'] not in profiles:
        return None
    cpus, memory = machine_capacity()
    requested_slots = positive_integer(config['max_jobs'], 'max_jobs')
    target = positive_integer(config['workers_per_job'], 'workers_per_job')
    native_threads = positive_integer(config['native_threads'], 'native_threads')
    reserve_cpu, reserve_ram = config['reserved_cpus'], config['reserved_memory_gib']
    per_worker = config['memory_per_worker_gib']
    if any(not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0
           for v in (reserve_cpu, reserve_ram, per_worker)) or per_worker == 0:
        raise ValueError('Resource reserves must be finite and nonnegative; memory_per_worker_gib must be positive')
    capacity = max(1, min(int(max(1, cpus - reserve_cpu) / native_threads),
                          int(max(per_worker, memory - reserve_ram) / per_worker)))
    slots = min(requested_slots, capacity)
    limit = min(target, capacity // slots)
    default = profiles[job['id']].get('workers', limit)
    workers = min(positive_integer(default, 'pipeline workers'), limit)
    if job.get('runtime') == 'dynamical' and env.get('WEBNMAP_DYNAMICAL_WORKERS'):
        workers = int(env['WEBNMAP_DYNAMICAL_WORKERS'])
    for index, value in enumerate(native):
        if value == '--workers':
            if index + 1 == len(native):
                raise ValueError('--workers requires a value')
            workers = int(native[index + 1])
        elif value.startswith('--workers='):
            workers = int(value.split('=', 1)[1])
    if not 1 <= workers <= limit:
        raise ValueError(f'{job["id"]}: --workers must be 1..{limit} within the shared budget; '
                         'adjust settings/ingest_jobs/resource_limits.local.yaml to change the allocation')
    return Budget(slots, limit, workers, native_threads)


def child_environment(env, allocation=None):
    result = dict(env)
    result.pop('WEBNMAP_RESOURCE_LEASE_FD', None)
    threads = allocation.native_threads if allocation else 1
    for key in NATIVE_THREADS:
        result[key] = str(threads)
    result['WEBNMAP_NATIVE_THREADS'] = str(threads)
    if allocation:
        result['WEBNMAP_DYNAMICAL_WORKERS'] = str(allocation.workers)
        result['WEBNMAP_INGEST_WORKERS'] = str(allocation.workers)
        result['WEBNMAP_INGEST_SLOTS'] = str(allocation.slots)
    return result


@contextmanager
def admission(job, args, native, env):
    allocation = budget(job, env, native)
    if allocation is None or args.dry_run or '--dry-run' in native or any(
            flag in native for flag in ('--help', '-h', '--list-products', '--prepare-output')):
        yield child_environment(env)
        return
    directory = Path(env.get('WEBNMAP_STATE_ROOT', '/data/store/state')) / 'resources'
    directory.mkdir(parents=True, exist_ok=True)
    selected = None
    started = time.monotonic()
    try:
        with Stage(LOG, f'Wait for ingest capacity: {job["id"]}') as stage:
            stage.detail = f'heavy_job_slots={allocation.slots} workers={allocation.workers} native_threads={allocation.native_threads}'
            while selected is None:
                for slot in range(allocation.slots):
                    stream = (directory / f'heavy-{slot}.lock').open('a+')
                    try:
                        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        stream.close()
                    else:
                        selected = stream
                        break
                if selected is None:
                    time.sleep(.25)
        selected.seek(0)
        selected.truncate()
        selected.write(f'{os.getpid()} {job["id"]}\n')
        selected.flush()
        LOG.info('Ingest allocation: pipeline=%s workers=%d native_threads=%d heavy_job_slots=%d waited=%.1fs',
                 job['id'], allocation.workers, allocation.native_threads, allocation.slots, time.monotonic() - started)
        allocated = child_environment(env, allocation)
        allocated['WEBNMAP_RESOURCE_LEASE_FD'] = str(selected.fileno())
        yield allocated
    finally:
        if selected is not None:
            selected.close()
