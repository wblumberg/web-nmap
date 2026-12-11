"""Snapshot-scoped compressed chunk reuse across SPC publication passes."""
import errno
import logging
import os
from pathlib import Path
import shutil
import threading
import uuid

LOG = logging.getLogger(__name__)


class ChunkCache:
    def __init__(self, directory, origin, reader):
        self.directory, self.origin, self.reader = Path(directory), origin, reader
        self.downloaded = self.hits = self.seeded = self.links = 0
        self._lock = threading.Lock()

    def path(self, key):
        if key.startswith('/') or any(part in ('', '.', '..') for part in key.split('/')):
            raise ValueError(f'Unsafe Zarr key: {key!r}')
        return self.directory / key

    def get(self, key):
        path = self.path(key)
        if path.is_file() and path.stat().st_size:
            with self._lock:
                self.hits += 1
            return path.read_bytes()
        payload = self.reader(self.origin, key)
        if payload:
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.part')
            try:
                temporary.write_bytes(payload)
                temporary.replace(path)
            finally:
                if temporary.exists():
                    temporary.unlink()
            with self._lock:
                self.downloaded += 1
        return payload

    @staticmethod
    def _link(source, destination):
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.is_file() and not destination.stat().st_size:
            destination.unlink()  # A failed private staging write, not a publication.
        try:
            os.link(source, destination)
        except FileExistsError:
            pass
        except OSError as exc:
            if exc.errno != errno.EXDEV:
                raise
            shutil.copyfile(source, destination)

    def seed(self, key, source):
        """Caller must validate origin, cycle, lead and array schema before reuse."""
        path = self.path(key)
        if path.is_file() and path.stat().st_size:
            return
        if not source.is_file() or not source.stat().st_size:
            raise ValueError(f'Published SPC chunk is missing or empty: {source}')
        if path.exists():
            path.unlink()  # Empty private cache file, never published data.
        self._link(source, path)
        self.seeded += 1

    def link_to(self, key, destination):
        self._link(self.path(key), destination)
        with self._lock:
            self.links += 1

    def report(self):
        LOG.info('SPC chunk reuse: downloaded=%d cache_hits=%d restored_from_published=%d local_links=%d',
                 self.downloaded, self.hits, self.seeded, self.links)
