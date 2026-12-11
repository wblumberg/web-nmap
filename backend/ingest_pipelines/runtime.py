"""One local CLI worker per named pipeline, shared with batch cleanup."""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import re


@contextmanager
def pipeline_lock(pipeline, env):
    if not re.fullmatch(r'[a-z][a-z0-9_-]*', pipeline):
        raise ValueError('Invalid pipeline ID')
    directory = Path(env.get('WEBNMAP_STATE_ROOT', '/data/store/state')) / 'locks'
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / (pipeline + '.lock')
    if path.is_symlink():
        raise ValueError('Pipeline lock cannot be a symlink')
    with path.open('a+') as stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise BlockingIOError(f'{pipeline}: another worker or batch cleanup is active') from exc
        stream.seek(0)
        stream.truncate()
        stream.write(str(os.getpid()))
        stream.flush()
        yield stream
