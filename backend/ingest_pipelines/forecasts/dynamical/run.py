"""Run model-oriented forecast jobs while preserving separate upstream cycles."""
import argparse
import contextlib
from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path

import numpy as np

from backend.paths import FIELD_RECIPES_ROOT
from backend.ingest_pipelines.forecast_models import MODEL_FEEDS
from backend.ingest_pipelines.common.progress import timed, add_progress_arguments, configure_logging
from backend.ingest_pipelines.common import telemetry
from backend.ingest_pipelines.display_encoding import DEFAULT_MODEL_ENCODING, MODEL_ENCODINGS, display_policy
from .dynamical_forecasts import IncompleteCycleError, load_config, open_remote, run, timestamp
from .feed import PRODUCTS, feed_for_cycle, fetch_feed, latest_run, parse_cycle

IFS_DATASETS = {
    'long': 'ecmwf-ifs-ens-forecast-15-day-0-25-degree-virtual',
    'short': 'ecmwf-ifs-ens-forecast-6-day-0-25-degree-virtual',
}


@timed(logging.getLogger(__name__), 'Discover latest forecast cycle')
def latest_cycle(config):
    with contextlib.closing(open_remote(config)) as ds:
        cycles=np.asarray(ds.init_time.values,dtype='datetime64[ns]')
        now=np.datetime64(datetime.now(timezone.utc).replace(tzinfo=None),'ns')
        usable=cycles[(~np.isnat(cycles)) & (cycles<=now)]
        if not len(usable):raise ValueError('No initialized cycles are available')
        return np.datetime_as_string(usable.max(),unit='s')+'Z'


@timed(logging.getLogger(__name__), 'Find unfinished forecast cycles')
def unfinished_cycles(model, feed, root):
    """Find locally started cycles still present in the provider feed."""
    feed_cycles = {}
    for kind, product in PRODUCTS[model].items():
        for item in feed['products'][product]['runs']:
            cycle = parse_cycle(item['init_time'])
            if item['status'] in ('in_flight', 'complete') and feed_for_cycle(model, cycle) == kind:
                feed_cycles[cycle.strftime('%Y%m%d%H')] = (cycle, kind)
    prefixes = ('dynamical_rrfs84', 'dynamical_rrfs18', 'dynamical_rrfs_subhourly') if model == 'rrfs' else ('dynamical_ifs_ens',)
    progress = {}
    for prefix in prefixes:
        for path in (Path(root) / prefix).glob('*_f*.zarr'):
            manifest = json.loads((path / 'webnmap.json').read_text())
            cycle = manifest['cycle']
            if cycle not in feed_cycles:
                continue
            expected = set(manifest['expected_lead_hours'])
            entry = progress.setdefault(cycle, {'expected': expected, 'available': set()})
            if entry['expected'] != expected:
                raise ValueError(f'{cycle}: inconsistent expected lead inventories in {path}')
            entry['available'].update(manifest['lead_hours'])
    return [feed_cycles[cycle] for cycle, item in sorted(progress.items(), reverse=True)
            if item['expected'] - item['available']]


@timed(logging.getLogger(__name__), 'Find unfinished local forecast cycles')
def unfinished_local_cycles(config, root):
    """Find locally started incomplete cycles still in the source coordinates."""
    directory = Path(root) / config['source_id'].lower()
    progress = {}
    for path in directory.glob('*_f*.zarr'):
        manifest = json.loads((path / 'webnmap.json').read_text())
        cycle = manifest['cycle']
        expected = set(manifest['expected_lead_hours'])
        entry = progress.setdefault(cycle, {'expected': expected, 'available': set()})
        if entry['expected'] != expected:
            raise ValueError(f'{cycle}: inconsistent expected lead inventories in {path}')
        entry['available'].update(manifest['lead_hours'])
    cycles = [cycle for cycle, item in progress.items() if item['expected'] - item['available']]
    if not cycles:
        return []
    with contextlib.closing(open_remote(config)) as ds:
        available = set(np.asarray(ds.init_time.values, dtype='datetime64[h]'))
    return [datetime.strptime(cycle, '%Y%m%d%H').replace(tzinfo=timezone.utc).isoformat()
            for cycle in sorted(cycles, reverse=True)
            if np.datetime64(datetime.strptime(cycle, '%Y%m%d%H'), 'h') in available]


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model',choices=MODEL_FEEDS,required=True)
    parser.add_argument('--preview',action='store_true')
    parser.add_argument('--dry-run',action='store_true')
    parser.add_argument('--cycle',default=os.environ.get('WEBNMAP_FORECAST_CYCLE','latest'))
    parser.add_argument('--output-root',type=Path)
    parser.add_argument('--encoding', choices=MODEL_ENCODINGS, default=DEFAULT_MODEL_ENCODING, help='Display storage (default: packed-v1); float16 retains the previous default, legacy retains Float32')
    parser.add_argument('--workers',type=int,default=int(os.environ.get('WEBNMAP_DYNAMICAL_WORKERS','2')))
    parser.add_argument('--read-cache-mib', type=int, default=int(os.environ.get('WEBNMAP_DYNAMICAL_READ_CACHE_MIB', '512')),
                        help='Decoded regional input cache per cycle; 0 disables (default: 512 MiB)')
    add_progress_arguments(parser)
    args=parser.parse_args(argv)
    configure_logging(args)
    if args.workers < 1:
        parser.error('--workers must be at least one')
    if args.read_cache_mib < 0:
        parser.error('--read-cache-mib must be nonnegative')
    os.environ['WEBNMAP_DYNAMICAL_READ_CACHE_MIB'] = str(args.read_cache_mib)
    logging.info('Forecast job: model=%s preview=%s cycle=%s workers=%d encoding=%s read_cache=%dMiB',
                 args.model, args.preview, args.cycle, args.workers, args.encoding, args.read_cache_mib)
    directory=FIELD_RECIPES_ROOT/'dynamical_org'
    directory=directory/('previews/full_suites' if args.preview else 'operational')
    output=args.output_root or Path(os.environ.get('WEBNMAP_DYNAMICAL_PRODUCTS_ROOT',
        '/data/store/grid/dynamical-products-preview' if args.preview else '/data/store/grid/dynamical'))
    if args.encoding == 'display-v1' and args.output_root is None:
        output=output.with_name(output.name+'-'+args.encoding)
    if args.model in ('rrfs', 'ifs_ens'):
        if args.cycle == 'latest':
            feed_data = fetch_feed()
            cycle, kind, status = latest_run(args.model, feed_data)
            logging.info('%s %s: %s (%s/%s provider inputs)',
                         args.model, cycle.isoformat(), status['status'],
                         status['leads_available'], status['leads_expected'])
            candidates = [(cycle, kind)]
            if not args.dry_run:
                candidates.extend(candidate for candidate in unfinished_cycles(args.model, feed_data, output)
                                  if candidate != (cycle, kind))
        else:
            cycle = parse_cycle(args.cycle)
            kind = feed_for_cycle(args.model, cycle)
            candidates = [(cycle, kind)]
        import dask
        last_error = None
        completed = False
        with dask.config.set(scheduler='threads', num_workers=args.workers):
            for cycle, kind in candidates:
                feed = kind if args.model == 'rrfs' else 'ifs_ens'
                config = load_config(directory/(feed+'_conus.yaml'))
                if args.model == 'ifs_ens':
                    config['dataset_id'] = IFS_DATASETS[kind]
                    config['label'] = 'ECMWF IFS ENS · '+kind+' virtual'
                policy = display_policy(feed, args.encoding)
                if policy:
                    config = {**config, 'storage_encoding': policy, 'display_encoding': args.encoding}
                else:
                    config = {**config, 'display_encoding': 'float16' if args.encoding == 'display-v1' else args.encoding}
                config['cycle'] = cycle.isoformat()
                try:
                    path = run(config, output, args.dry_run, incremental=not args.dry_run)
                except IncompleteCycleError as exc:
                    logging.warning('%s', exc)
                    last_error = exc
                    continue
                completed = True
                if path:
                    print(path)
        if not completed and last_error:
            raise last_error
        return
    completed_cycle=None
    import dask
    with dask.config.set(scheduler='threads',num_workers=args.workers):
        for feed in MODEL_FEEDS[args.model]:
            config=load_config(directory/(feed+'_conus.yaml'))
            policy=display_policy(feed,args.encoding)
            if policy:
                config={**config,'storage_encoding':policy,'display_encoding':args.encoding}
            else:
                config={**config,'display_encoding':'float16' if args.encoding == 'display-v1' else args.encoding}
            cycle=args.cycle
            if cycle!='latest':
                # Extended HRRR cycles occur at a subset of short-feed cycles.
                with contextlib.closing(open_remote(config)) as remote:
                    if timestamp(cycle) not in remote.init_time.values:
                        if args.model=='hrrr' and feed=='hrrr48':continue
                        raise ValueError(f'{feed}: requested initialization is unavailable')
            elif args.model=='hrrr' and feed=='hrrr18':
                short_cycle=latest_cycle(config)
                compact=np.datetime_as_string(timestamp(short_cycle),unit='h').replace('-','').replace('T','')
                if compact==completed_cycle:
                    logging.info('HRRR extended forecast already covers the latest short cycle %s',compact)
                    continue
            config={**config,'cycle':cycle}
            try:
                path=run(config,output,args.dry_run,incremental=not args.dry_run)
            except IncompleteCycleError as exc:
                logging.warning('%s', exc)
                path = None
            if path:
                completed_cycle=path.stem.split('_f')[0]
                print(path)
            if cycle == 'latest' and not args.dry_run:
                for pending in unfinished_local_cycles(config, output):
                    if pending[:13].replace('-', '').replace('T', '') == completed_cycle:
                        continue
                    try:
                        path = run(config, output, target_cycle=pending, incremental=True)
                    except IncompleteCycleError as exc:
                        logging.warning('%s', exc)
                        continue
                    if path:
                        print(path)
            if path is None and not args.dry_run:
                raise IncompleteCycleError(f'{feed}: no eligible forecast hours were published')


def entrypoint():
    try:
        main()
    except IncompleteCycleError as exc:
        reason = str(exc)
        telemetry.report(outcome='waiting', waiting_reason=reason)
        logging.warning('Waiting for provider coverage: %s', reason)
        return 75  # Temporary failure: another poll may find the missing fields.
    return 0


if __name__=='__main__':
    raise SystemExit(entrypoint())
