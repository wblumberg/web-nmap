import argparse
import asyncio
from datetime import datetime, timezone
from pathlib import Path

from backend.ingest_pipelines.observations.surface import archives, run

NOW = datetime(2026, 12, 1, 0, 30, tzinfo=timezone.utc)


def setup(tmp_path):
    root = tmp_path / 'surface'
    for kind in ['metar', 'marine']:
        (root / kind).mkdir(parents=True)
    state = tmp_path / 'state'
    state.mkdir()
    return argparse.Namespace(command='archives', input_root=root, state_dir=state,
        lookback_hours=2, dry_run=False, stations=None, shef_stations=None,
        skip_unsupported=False, quarantine_dir=None)


def test_selects_previous_day_at_midnight_and_uses_filename_receipt_time(tmp_path, monkeypatch):
    args = setup(tmp_path)
    for name in ['2026113023_metar.wmo', '2026113020_metar.wmo', '2026120101_metar.wmo', 'bad_metar.wmo']:
        (args.input_root / 'metar' / name).write_text('test')
    (args.input_root / 'marine/2026120100_buoy.wmo').write_text('test')
    seen = []
    async def process(paths, options):
        seen.append((paths[0].name, options.type, options.received, options.command))
        return 0
    monkeypatch.setattr(run, 'process', process)
    assert asyncio.run(archives.ingest_archives(args, now=NOW)) == 0
    assert seen == [
        ('2026113023_metar.wmo', 'metar', datetime(2026, 11, 30, 23, tzinfo=timezone.utc), 'ingest'),
        ('2026120100_buoy.wmo', 'marine', datetime(2026, 12, 1, tzinfo=timezone.utc), 'ingest'),
    ]


def test_skips_unchanged_files_but_reprocesses_appends(tmp_path, monkeypatch):
    args = setup(tmp_path)
    path = args.input_root / 'metar/2026120100_metar.wmo'
    path.write_text('one')
    calls = []
    async def process(paths, options):
        calls.append(paths[0].read_text())
        return 0
    monkeypatch.setattr(run, 'process', process)
    for _ in range(2):
        assert asyncio.run(archives.ingest_archives(args, now=NOW)) == 0
    path.write_text('one\ntwo')
    assert asyncio.run(archives.ingest_archives(args, now=NOW)) == 0
    assert calls == ['one', 'one\ntwo']


def test_failed_or_growing_inputs_are_retried(tmp_path, monkeypatch):
    args = setup(tmp_path)
    path = args.input_root / 'metar/2026120100_metar.wmo'
    path.write_text('one')
    calls = []
    async def process(paths, options):
        calls.append(1)
        if len(calls) == 1:
            return 1
        if len(calls) == 2:
            path.write_text('one\ntwo')
        return 0
    monkeypatch.setattr(run, 'process', process)
    assert asyncio.run(archives.ingest_archives(args, now=NOW)) == 1
    assert not (args.state_dir / 'checkpoint.json').exists()
    assert asyncio.run(archives.ingest_archives(args, now=NOW)) == 0
    assert not (args.state_dir / 'checkpoint.json').exists()
    assert asyncio.run(archives.ingest_archives(args, now=NOW)) == 0
    assert (args.state_dir / 'checkpoint.json').is_file()
    assert len(calls) == 3


def test_dry_run_ignores_checkpoint_and_leaves_state_and_inputs_unchanged(tmp_path, monkeypatch):
    args = setup(tmp_path)
    path = args.input_root / 'metar/2026120100_metar.wmo'
    path.write_text('one')
    calls = []
    async def process(paths, options):
        calls.append(options.dry_run)
        return 0
    monkeypatch.setattr(run, 'process', process)
    asyncio.run(archives.ingest_archives(args, now=NOW))
    before = (args.state_dir / 'checkpoint.json').read_bytes()
    args.dry_run = True
    asyncio.run(archives.ingest_archives(args, now=NOW))
    assert calls == [False, True]
    assert (args.state_dir / 'checkpoint.json').read_bytes() == before
    assert path.read_text() == 'one'


def test_parser_and_missing_directories(tmp_path):
    args = run.build_parser().parse_args(['archives', '--lookback-hours', '3', '--dry-run'])
    assert args.input_root == Path('/data/surface')
    assert args.lookback_hours == 3
    assert args.dry_run
    try:
        archives.recent_archives(tmp_path, NOW, 2)
    except ValueError as exc:
        assert 'missing' in str(exc)
    else:
        raise AssertionError('missing inputs must not silently succeed')


def test_binning_policy_changes_reprocess_unchanged_archives(tmp_path, monkeypatch):
    args = setup(tmp_path)
    (args.input_root / 'metar/2026120100_metar.wmo').write_text('one')
    calls = []
    async def process(paths, options):
        calls.append(getattr(options, 'bin_minutes', None))
        return 0
    monkeypatch.setattr(run, 'process', process)
    asyncio.run(archives.ingest_archives(args, now=NOW))
    args.bin_minutes = 60
    asyncio.run(archives.ingest_archives(args, now=NOW))
    asyncio.run(archives.ingest_archives(args, now=NOW))
    args.bin_minutes = 20
    asyncio.run(archives.ingest_archives(args, now=NOW))
    assert calls == [None, 60, 20]
