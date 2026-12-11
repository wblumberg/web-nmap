#!/usr/bin/env python3
"""Sync an HTTP-hosted Zarr v2 dataset to local disk.

This tool is intended for scheduled ingest jobs. It reads consolidated
metadata (``.zmetadata``), reconstructs metadata files on disk, discovers
chunk objects, and downloads chunks in parallel.

Key behaviors:
- Supports variable filtering
- Uses atomic ``.part`` writes
- Tracks remote object metadata in a local sync manifest
- Optional remote verification for existing files using HTTP HEAD

Example
-------
python -m backend.ingest_pipelines.forecasts.zarr_sync.run \
  --base-url https://example.org/path/to/dataset.zarr/ \
  --output-dir /data/store/grid/refs/refs_20261103_1800.zarr \
  --workers 16 --timeout 60
"""

from __future__ import annotations

from backend.ingest_pipelines.common import telemetry
import argparse
import hashlib
import json
import logging
from backend.ingest_pipelines.common.progress import Stage, timed, add_progress_arguments, configure_logging
import math
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from itertools import product
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlparse

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


DEFAULT_WORKERS = 12
DEFAULT_TIMEOUT = 60
DEFAULT_MANIFEST_NAME = ".sync_manifest.json"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _normalize_base_url(base_url: str) -> str:
    value = base_url.strip()
    if not value:
        raise ValueError("base_url must not be empty")
    if not value.endswith("/"):
        value = value + "/"
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("base_url must use http or https")
    if not parsed.netloc:
        raise ValueError("base_url must include a host")
    return value


def _default_output_dir_from_url(base_url: str) -> Path:
    parsed = urlparse(base_url)
    name = Path(parsed.path.rstrip("/")).name
    if not name:
        raise ValueError("could not derive output directory from base_url")
    return Path(name)


def _create_session() -> requests.Session:
    session = requests.Session()
    retry = Retry(
        total=5,
        backoff_factor=1,
        status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=["GET", "HEAD"],
        raise_on_status=False,
    )
    adapter = HTTPAdapter(max_retries=retry)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


class _ThreadLocalSession:
    """Create one requests session per worker thread."""

    def __init__(self) -> None:
        self._local = threading.local()

    def get(self) -> requests.Session:
        existing = getattr(self._local, "session", None)
        if existing is None:
            existing = _create_session()
            self._local.session = existing
        return existing


def _load_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, OSError, json.JSONDecodeError):
        return fallback


def _save_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    tmp.replace(path)


def _headers_subset(headers: requests.structures.CaseInsensitiveDict[str]) -> dict[str, str]:
    return {
        "etag": headers.get("ETag", ""),
        "last_modified": headers.get("Last-Modified", ""),
        "content_length": headers.get("Content-Length", ""),
    }


def _make_url(base_url: str, relative_path: str) -> str:
    encoded = quote(relative_path, safe="/._-")
    return urljoin(base_url, encoded)


def _metadata_from_zmetadata(payload: bytes) -> dict[str, Any]:
    body = json.loads(payload)
    meta = body.get("metadata")
    if not isinstance(meta, dict):
        raise ValueError("invalid .zmetadata payload: missing metadata object")
    return meta


def _save_metadata_files(output_dir: Path, metadata: dict[str, Any]) -> int:
    count = 0
    for key, value in metadata.items():
        local_path = output_dir / key
        local_path.parent.mkdir(parents=True, exist_ok=True)
        local_path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        telemetry.published(local_path, data=False)
        count += 1
    return count


def _chunk_paths(array_name: str, array_metadata: dict[str, Any]) -> list[str]:
    shape = array_metadata["shape"]
    chunks = array_metadata["chunks"]
    separator = array_metadata.get("dimension_separator", ".")

    if any(size == 0 for size in shape):
        return []
    if len(shape) == 0:
        return [f"{array_name}/0"]

    chunk_counts = [math.ceil(size / chunk_size) for size, chunk_size in zip(shape, chunks)]
    paths: list[str] = []

    for coords in product(*[range(n) for n in chunk_counts]):
        key = separator.join(str(i) for i in coords)
        paths.append(f"{array_name}/{key}")

    return paths


def _discover_download_paths(
    metadata: dict[str, Any],
    variables: set[str] | None,
) -> tuple[dict[str, dict[str, Any]], list[str]]:
    arrays: dict[str, dict[str, Any]] = {}
    for key, value in metadata.items():
        if not key.endswith("/.zarray"):
            continue
        array_name = key[: -len("/.zarray")]
        if not isinstance(value, dict):
            continue
        arrays[array_name] = value

    if variables is not None:
        missing = sorted(v for v in variables if v not in arrays)
        if missing:
            raise ValueError(f"Requested variables not found: {', '.join(missing)}")
        arrays = {name: arrays[name] for name in arrays if name in variables}

    download_paths: list[str] = []
    for name, array_metadata in arrays.items():
        download_paths.extend(_chunk_paths(name, array_metadata))

    return arrays, download_paths


@dataclass
class SyncConfig:
    base_url: str
    output_dir: Path
    workers: int
    timeout: int
    variables: set[str] | None
    verify_remote: bool
    force: bool
    manifest_path: Path


def _head_matches_manifest(
    session: requests.Session,
    config: SyncConfig,
    relative_path: str,
    manifest_entry: dict[str, str] | None,
) -> bool:
    if manifest_entry is None:
        return False

    url = _make_url(config.base_url, relative_path)
    response = session.head(url, timeout=config.timeout, allow_redirects=True)
    if response.status_code >= 400:
        return False

    remote = _headers_subset(response.headers)
    return (
        remote["etag"]
        and remote["etag"] == manifest_entry.get("etag", "")
        and remote["last_modified"] == manifest_entry.get("last_modified", "")
        and remote["content_length"] == manifest_entry.get("content_length", "")
    )


def _download_one(
    tls_session: _ThreadLocalSession,
    config: SyncConfig,
    manifest_objects: dict[str, dict[str, str]],
    relative_path: str,
) -> tuple[str, str, dict[str, str] | None, str | None]:
    """Download one object.

    Returns (status, relative_path, manifest_entry, error_message).
    """
    session = tls_session.get()
    local_path = config.output_dir / relative_path
    local_exists = local_path.exists()
    existing_manifest = manifest_objects.get(relative_path)

    if not config.force and local_exists:
        if config.verify_remote:
            try:
                if _head_matches_manifest(session, config, relative_path, existing_manifest):
                    return "skipped_verified", relative_path, existing_manifest, None
            except Exception as exc:  # pragma: no cover - network failures are runtime concerns
                return "error", relative_path, None, f"HEAD failed for {relative_path}: {exc}"
        else:
            return "skipped_exists", relative_path, existing_manifest, None

    url = _make_url(config.base_url, relative_path)
    try:
        with telemetry.Transfer() as measured, session.get(url, timeout=config.timeout, stream=True) as response:
            response.raise_for_status()
            local_path.parent.mkdir(parents=True, exist_ok=True)
            temp_path = local_path.with_name(local_path.name + ".part")
            digest = hashlib.sha256()
            with temp_path.open("wb") as fobj:
                for chunk in response.iter_content(chunk_size=1024 * 1024):
                    if not chunk:
                        continue
                    measured.add(len(chunk))
                    digest.update(chunk)
                    fobj.write(chunk)
            temp_path.replace(local_path)
            telemetry.published(local_path)

            headers = _headers_subset(response.headers)
            manifest_entry = {
                "etag": headers["etag"],
                "last_modified": headers["last_modified"],
                "content_length": headers["content_length"],
                "sha256": digest.hexdigest(),
                "updated_at": _utc_now_iso(),
            }
            return "downloaded", relative_path, manifest_entry, None
    except Exception as exc:  # pragma: no cover - network failures are runtime concerns
        return "error", relative_path, None, f"download failed for {relative_path}: {exc}"


def _parse_variables(raw: str | None) -> set[str] | None:
    if raw is None:
        return None
    values = [part.strip() for part in raw.split(",") if part.strip()]
    if not values:
        return None
    return set(values)


@timed(logging.getLogger('zarr_sync'), 'Synchronize remote Zarr store', exit_code=True)
@telemetry.work
def run_sync(config: SyncConfig) -> int:
    config.output_dir.mkdir(parents=True, exist_ok=True)

    manifest = _load_json(
        config.manifest_path,
        {
            "base_url": config.base_url,
            "updated_at": None,
            "objects": {},
        },
    )
    if not isinstance(manifest, dict):
        manifest = {"base_url": config.base_url, "updated_at": None, "objects": {}}

    manifest_objects = manifest.get("objects")
    if not isinstance(manifest_objects, dict):
        manifest_objects = {}

    logger = logging.getLogger("zarr_sync")
    logger.info("sync start: base_url=%s output_dir=%s", config.base_url, config.output_dir)

    telemetry.enable('output_bytes')
    session = _create_session()
    metadata_url = _make_url(config.base_url, ".zmetadata")
    with telemetry.Transfer() as measured:
        response = session.get(metadata_url, timeout=config.timeout)
        response.raise_for_status()
        metadata_bytes = response.content
        measured.add(len(metadata_bytes))
    metadata = _metadata_from_zmetadata(metadata_bytes)
    (config.output_dir / ".zmetadata").write_bytes(metadata_bytes)
    telemetry.published(config.output_dir / '.zmetadata', data=False)

    metadata_file_count = _save_metadata_files(config.output_dir, metadata)
    logger.info("metadata files reconstructed: %d", metadata_file_count)

    arrays, paths = _discover_download_paths(metadata, config.variables)
    logger.info("arrays discovered: %d", len(arrays))
    logger.info("chunk objects discovered: %d", len(paths))

    if not paths:
        logger.info("no chunk objects found; exiting")
        manifest["base_url"] = config.base_url
        manifest["updated_at"] = _utc_now_iso()
        manifest["objects"] = manifest_objects
        _save_json(config.manifest_path, manifest)
        return 0

    tls_session = _ThreadLocalSession()
    downloaded = 0
    skipped_exists = 0
    skipped_verified = 0
    errors: list[str] = []
    started = time.monotonic()

    with ThreadPoolExecutor(max_workers=config.workers) as executor, Stage(logger, 'Zarr chunk objects', total=len(paths)) as progress:
        futures = {
            executor.submit(_download_one, tls_session, config, manifest_objects, path): path
            for path in paths
        }
        total = len(futures)
        for index, future in enumerate(as_completed(futures), start=1):
            status, relative_path, manifest_entry, error_message = future.result()
            if status == "downloaded":
                downloaded += 1
                telemetry.mark_work(units=1, name=relative_path)
                if manifest_entry is not None:
                    manifest_objects[relative_path] = manifest_entry
            elif status == "skipped_exists":
                skipped_exists += 1
            elif status == "skipped_verified":
                skipped_verified += 1
            else:
                if error_message is not None:
                    errors.append(error_message)
            progress.update(index, detail=f'downloaded={downloaded} skipped={skipped_exists + skipped_verified} errors={len(errors)}')

            if index % 250 == 0 or index == total:
                elapsed = time.monotonic() - started
                logger.info(
                    "progress %d/%d downloaded=%d skipped_exists=%d skipped_verified=%d errors=%d elapsed=%.1fs",
                    index,
                    total,
                    downloaded,
                    skipped_exists,
                    skipped_verified,
                    len(errors),
                    elapsed,
                )

    manifest["base_url"] = config.base_url
    manifest["updated_at"] = _utc_now_iso()
    manifest["objects"] = manifest_objects
    _save_json(config.manifest_path, manifest)

    logger.info(
        "sync complete downloaded=%d skipped_exists=%d skipped_verified=%d errors=%d",
        downloaded,
        skipped_exists,
        skipped_verified,
        len(errors),
    )

    if errors:
        for message in errors[:20]:
            logger.error(message)
        if len(errors) > 20:
            logger.error("additional errors not shown: %d", len(errors) - 20)
        return 1
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Synchronize a remote Zarr v2 dataset to local disk")
    parser.add_argument("--base-url", required=True, help="Dataset root URL ending in .zarr/")
    parser.add_argument(
        "--output-dir",
        default=None,
        help="Local output directory. Defaults to dataset directory name from URL.",
    )
    parser.add_argument(
        "--variables",
        default=None,
        help="Comma-separated array names to download. Default: all arrays.",
    )
    parser.add_argument("--workers", type=int, default=int(os.environ.get('WEBNMAP_INGEST_WORKERS', str(DEFAULT_WORKERS))))
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT)
    parser.add_argument(
        "--manifest-path",
        default=None,
        help="Path to sync manifest JSON. Default: OUTPUT_DIR/.sync_manifest.json",
    )
    parser.add_argument(
        "--verify-remote",
        action="store_true",
        help="For existing files, issue HTTP HEAD and skip only when headers match manifest.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Force re-download even when local files already exist.",
    )
    parser.add_argument(
        "--log-level",
        default=None,
        choices=["DEBUG", "INFO", "WARNING", "ERROR"],
    )
    add_progress_arguments(parser)
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    configure_logging(args)

    base_url = _normalize_base_url(args.base_url)
    output_dir = Path(args.output_dir) if args.output_dir else _default_output_dir_from_url(base_url)
    variables = _parse_variables(args.variables)
    manifest_path = Path(args.manifest_path) if args.manifest_path else (output_dir / DEFAULT_MANIFEST_NAME)

    config = SyncConfig(
        base_url=base_url,
        output_dir=output_dir,
        workers=max(1, int(args.workers)),
        timeout=max(1, int(args.timeout)),
        variables=variables,
        verify_remote=bool(args.verify_remote),
        force=bool(args.force),
        manifest_path=manifest_path,
    )
    return run_sync(config)


if __name__ == "__main__":
    raise SystemExit(main())
