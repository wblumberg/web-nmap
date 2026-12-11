"""Explicit, dry-run-first retention for published stores and input archives."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import uuid

from backend.paths import PROJECT_ROOT
from .configuration import expand, load_configuration


_DURATION = re.compile(r'^(\d+(?:\.\d+)?)(s|m|h|d|w)$')
_RESERVED = ('.ready', '.partial', '.lock', '.tmp', '.part')


def duration(value):
    match = _DURATION.fullmatch(str(value))
    if not match or float(match[1]) <= 0:
        raise ValueError('Age must be positive, e.g. 30m, 48h, 7d, or 2w')
    return timedelta(seconds=float(match[1]) * {'s':1, 'm':60, 'h':3600, 'd':86400, 'w':604800}[match[2]])


def checked_root(value):
    root = Path(value).expanduser().absolute()
    resolved = root.resolve()
    protected = (Path('/'), Path('/home'), Path('/etc'), Path('/usr'), Path('/var'), Path('/tmp'))
    if resolved in protected or resolved == PROJECT_ROOT or resolved in PROJECT_ROOT.parents or PROJECT_ROOT in resolved.parents:
        raise ValueError(f'Retention root must be a dedicated data directory outside the checkout: {root}')
    return resolved


def safe_child(path, root):
    try:
        relative = path.relative_to(root)
    except ValueError:
        return False
    if not relative.parts:
        return False
    cursor = root
    for part in relative.parts:
        if part.startswith('.') or part in ('..', '.'):
            return False
        cursor = cursor / part
        if cursor.is_symlink():
            return False
    return True


def read_timestamp(value):
    date = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if date.tzinfo is None:
        raise ValueError('Stored timestamps must include a timezone')
    return date.astimezone(timezone.utc)


def identity(path):
    info = path.lstat()
    return (info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size)


@contextmanager
def locks(paths):
    """Use the publishers' locks; a busy writer causes a skip, never a wait."""
    with ExitStack() as stack:
        for path in sorted(set(paths)):
            if path.is_symlink():
                raise ValueError(f'Refusing a symlink lock: {path}')
            stream = stack.enter_context(path.open('a'))
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def _metadata(path, kind, pipeline):
    if kind == 'files':
        if not path.is_file() or path.name.endswith(_RESERVED):
            return None
        if any(parent.suffix == '.zarr' for parent in path.parents):
            return None
        return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
    if any((path / name).is_symlink() for name in ('.zgroup', '.zattrs', 'webnmap.json')):
        return None
    if not path.is_dir() or path.suffix != '.zarr' or not (path / '.zgroup').is_file():
        return None
    if kind == 'forecast':
        from .forecast_models import MODEL_FEEDS
        value = json.loads((path / 'webnmap.json').read_text())
        source = value['config']['source_id'].lower()
        allowed = {'dynamical_' + feed for feed in MODEL_FEEDS.get(pipeline, ())} | {'dynamical_' + pipeline}
        if pipeline == 'hrrr':
            allowed.add('dynamical_hrrr60')
        if pipeline == 'rrfs':
            allowed.add('dynamical_rrfs18')
        if source not in allowed or path.parent.name != source or value['cycle'] != path.stem or not value['products']:
            return None
        return datetime.strptime(value['cycle'], '%Y%m%d%H').replace(tzinfo=timezone.utc)
    attrs = json.loads((path / '.zattrs').read_text())
    if kind == 'mrms' and (not attrs.get('input_sha256') or not attrs.get('product') or not path.name.startswith('data_')):
        return None
    if kind == 'goes' and (not attrs.get('input_signature') or attrs.get('region') != 'CONUS' or not path.name.startswith('CONUS_GOES-')):
        return None
    return read_timestamp(attrs['valid_time'])


def _policy(pipeline, target, env, age, root, preview, keep_latest):
    config = load_configuration('retention', env)
    policy = dict(config['pipelines'].get(pipeline, {}).get(target, {}))
    # An explicit age is a policy choice for this invocation only.
    if age is not None:
        duration(age)
        policy.update(enabled=True, max_age=age)
    if root is not None:
        policy['root'] = str(root)
    elif preview and target == 'processed':
        policy['root'] = policy.get('preview_root', policy.get('root'))
    if keep_latest is not None:
        if keep_latest < 0:
            raise ValueError('keep-latest must be nonnegative')
        policy['keep_latest'] = keep_latest
    return policy


def _collect(pipeline, target, policy, env, now):
    result = {'pipeline':pipeline, 'target':target, 'enabled':bool(policy.get('enabled')),
              'eligible':[], 'protected':[], 'skipped':[]}
    if type(policy.get('enabled', False)) is not bool:
        raise ValueError('Retention enabled must be a JSON boolean')
    if not policy.get('enabled'):
        result['reason'] = 'disabled: choose max_age and enable this policy first'
        return result
    if not policy.get('max_age'):
        raise ValueError(f'{pipeline}/{target}: enabled policy needs max_age')
    limit = now - duration(policy['max_age'])
    idle_before = now - duration(policy.get('min_idle', '15m'))
    if not policy.get('root') or not policy.get('patterns'):
        result['reason'] = 'no archive root/patterns configured; database rows and pending spools are not managed here'
        return result
    root = checked_root(expand(policy['root'], env))
    result['root'] = str(root)
    if not root.is_dir():
        result['reason'] = 'configured data directory does not exist'
        return result
    kind = policy.get('kind', 'files')
    if kind not in ('forecast', 'goes', 'mrms', 'files'):
        raise ValueError(f'Unsupported retention kind: {kind}')
    groups = {}
    if not isinstance(policy['patterns'], list) or not all(isinstance(p, str) for p in policy['patterns']):
        raise ValueError('Retention patterns must be a list of strings')
    for pattern in policy['patterns']:
        if Path(pattern).is_absolute() or '..' in Path(pattern).parts or not pattern:
            raise ValueError('Retention patterns must be relative to their data root')
        for path in root.glob(pattern):
            if not safe_child(path, root):
                continue
            try:
                date = _metadata(path, kind, pipeline)
                if date is None:
                    continue
                item = {'path':str(path), 'time':date.isoformat(), 'identity':identity(path), 'root':str(root)}
                groups.setdefault(path.parent, {})[path] = item
            except (OSError, ValueError, KeyError, TypeError):
                result['skipped'].append({'path':str(path), 'reason':'unrecognized or incomplete publication metadata'})
    keep = policy.get('keep_latest', 2)
    if type(keep) is not int or keep < 0:
        raise ValueError('keep_latest must be a nonnegative integer')
    for items in groups.values():
        ordered = sorted(items.values(), key=lambda item:(item['time'], item['path']), reverse=True)
        for index, item in enumerate(ordered):
            path = Path(item['path'])
            if index < keep:
                result['protected'].append({'path':str(path), 'reason':'newest retained item in this feed/channel/product'})
            elif read_timestamp(item['time']) < limit and datetime.fromtimestamp(path.stat().st_mtime, timezone.utc) < idle_before:
                result['eligible'].append(item)
    return result


def _writer_locks(result, policy, env):
    kind = policy.get('kind', 'files')
    root = Path(result['root'])
    paths = [root / '.cleanup.lock']
    parents = {Path(item['path']).parent for item in result['eligible']}
    if kind == 'forecast':
        paths.extend(parent / '.process.lock' for parent in parents)
    elif kind == 'mrms':
        paths.extend(parent / '.ingest.lock' for parent in parents)
    elif kind == 'goes':
        paths.append(root / '.goes-ingest.lock')
    if policy.get('writer_root'):
        writer_root = checked_root(expand(policy['writer_root'], env))
        for pattern in policy.get('writer_locks', []):
            if '..' in Path(pattern).parts or Path(pattern).is_absolute():
                raise ValueError('Writer lock pattern must be relative')
            if '*' in pattern:
                paths.extend(writer_root.glob(pattern))
            else:
                paths.append(writer_root / pattern)
    return paths


def _cleanup(pipeline, env, *, apply=False, target='processed', age=None, root=None,
            preview=False, keep_latest=None, now=None):
    """Plan or apply configured retention. No policy is enabled implicitly."""
    now = now or datetime.now(timezone.utc)
    targets = ('processed','inputs') if target == 'all' else (target,)
    results = []
    for name in targets:
        selected_root = root if name == 'processed' or target == 'inputs' else None
        policy = _policy(pipeline, name, env, age, selected_root, preview, keep_latest)
        result = _collect(pipeline, name, policy, env, now)
        result.update(applied=apply, deleted=[], errors=[])
        if apply and result['eligible']:
            try:
                with locks(_writer_locks(result, policy, env)):
                    # Recompute newest-item protection after obtaining publisher locks.
                    fresh = _collect(pipeline, name, policy, env, now)
                    planned = {item['path']:item for item in result['eligible']}
                    for item in fresh['eligible']:
                        path = Path(item['path'])
                        previous = planned.get(str(path))
                        if previous is None or tuple(previous['identity']) != identity(path) or not safe_child(path, Path(item['root'])):
                            result['skipped'].append({'path':str(path), 'reason':'changed since planning'})
                            continue
                        try:
                            if path.is_dir():
                                # Remove from inventories atomically before deleting chunks.
                                trash = path.with_name('.cleanup-' + uuid.uuid4().hex)
                                path.rename(trash)
                                shutil.rmtree(trash)
                            else:
                                path.unlink()
                            result['deleted'].append(str(path))
                        except OSError as exc:
                            result['errors'].append({'path':str(path), 'reason':str(exc)})
            except BlockingIOError:
                result['reason'] = 'skipped: publisher or another cleanup is active'
            except (OSError, ValueError) as exc:
                result['errors'].append({'reason':str(exc)})
        results.append(result)
    report = {'pipeline':pipeline, 'checked_at':now.isoformat(), 'apply':apply, 'targets':results}
    if apply:
        _audit(report, env)
    return report


def cleanup(pipeline, env, **options):
    if not options.get('apply'):
        return _cleanup(pipeline, env, **options)
    # Streaming publishers expose per-frame locks; holding their process lock
    # would prevent all retention while they are running.
    profile = load_configuration('services', env)['profiles'].get(pipeline, {})
    if profile.get('kind') == 'stream':
        return _cleanup(pipeline, env, **options)
    from .runtime import pipeline_lock
    try:
        with pipeline_lock(pipeline, env):
            return _cleanup(pipeline, env, **options)
    except BlockingIOError:
        report = {'pipeline':pipeline, 'apply':True, 'checked_at':datetime.now(timezone.utc).isoformat(),
            'targets':[{'target':options.get('target','processed'), 'eligible':[], 'deleted':[],
                        'protected':[], 'errors':[], 'reason':'skipped: ingest worker is active'}]}
        _audit(report, env)
        return report


def _audit(report, env):
    import tempfile
    directory = Path(env.get('WEBNMAP_STATE_ROOT','/data/store/state')) / 'cleanup'
    directory.mkdir(parents=True, exist_ok=True)
    summary = {'pipeline':report['pipeline'], 'checked_at':report['checked_at'], 'targets':[
        {'target':item['target'], 'eligible_count':len(item['eligible']), 'deleted_count':len(item['deleted']),
         'reason':item.get('reason'), 'errors':item['errors']} for item in report['targets']]}
    with tempfile.NamedTemporaryFile('w', dir=directory, delete=False) as stream:
        json.dump(summary, stream, indent=2)
        temporary = stream.name
    os.replace(temporary, directory / (report['pipeline'] + '.json'))


def print_report(report, as_json=False):
    if as_json:
        print(json.dumps(report, indent=2))
        return
    for item in report['targets']:
        print(f"{report['pipeline']}/{item['target']}: {len(item['eligible'])} eligible, "
              f"{len(item['deleted'])} deleted, {len(item['protected'])} protected")
        if item.get('reason'):
            print('  ' + item['reason'])
        if not report['apply']:
            for candidate in item['eligible']:
                print(f"  would delete {candidate['path']} ({candidate['time']})")
        else:
            for path in item['deleted']:
                print(f'  deleted {path}')
        for error in item['errors']:
            print('  error: ' + error['reason'])
