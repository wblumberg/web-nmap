"""Offline manifest preparation and explicit single-pass HTTP preflight."""
import argparse
import json
from collections import Counter
from pathlib import Path

from .client import access_headers, confirmed_target, preflight
from .har import import_har
from .reporting import write_report
from .workload import load_workload
from .load_profile import load_profile
from .zarr_manifest import forecast_manifest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    validate = commands.add_parser('validate', help='Validate a workload offline; sends no requests')
    validate.add_argument('workload', type=Path)
    profile = commands.add_parser('validate-profile', help='Validate a bounded load profile offline')
    profile.add_argument('profile', type=Path)
    capture = commands.add_parser('prepare-zarr', help='Freeze forecast-frame paths from public Zarr metadata')
    capture.add_argument('--source', required=True)
    capture.add_argument('--cycle', required=True)
    capture.add_argument('--fhrs', required=True, type=float, nargs='+')
    capture.add_argument('--fields', required=True, nargs='+')
    capture.add_argument('--host', required=True)
    capture.add_argument('--confirm-target', required=True)
    capture.add_argument('--access-auth', choices=['none', 'service-token'], default='none')
    capture.add_argument('--output', type=Path, required=True)
    har = commands.add_parser('import-har', help='Create a sanitized JSON manifest offline')
    har.add_argument('har', type=Path)
    har.add_argument('--source-origin', required=True)
    har.add_argument('--output', type=Path, required=True)
    check = commands.add_parser('preflight', help='GET every distinct workload request once')
    check.add_argument('workload', type=Path)
    check.add_argument('--host', required=True)
    check.add_argument('--confirm-target', required=True)
    check.add_argument('--access-auth', choices=['none', 'service-token'], default='none')
    check.add_argument('--require-cache-hit', action='store_true')
    check.add_argument('--first-only', action='store_true', help='Diagnose only the first request, without running the full preflight')
    check.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == 'validate-profile':
            profile = load_profile(args.profile)
            print(json.dumps({'maximum_users': max(s[1] for s in profile.stages),
                'duration_seconds': sum(s[0] for s in profile.stages), 'load_profile_sha256': profile.fingerprint}))
        elif args.command == 'prepare-zarr':
            import requests
            if args.output.exists():
                raise ValueError('Output already exists; choose a new manifest path')
            host = confirmed_target(args.host, args.confirm_target, args.access_auth)
            headers = access_headers(args.access_auth)
            with requests.Session() as session:
                def fetch_json(path):
                    from .workload import Request, validate_response
                    try:
                        response = session.get(host + path, headers=headers, timeout=30, allow_redirects=False)
                    except requests.RequestException:
                        raise ValueError('Metadata connection failed or timed out') from None
                    spec = Request('metadata', path, 'json', (), (), 1, None, False)
                    error = validate_response(spec, response.status_code, response.headers, response.content)
                    if error:
                        raise ValueError(f'Metadata request failed: {error}')
                    return response.json()
                data = forecast_manifest(args.source, args.cycle, args.fhrs, args.fields, fetch_json)
            write_report(args.output, data)
            print(f'Prepared {len(load_workload(args.output).unique_requests())} distinct requests; chunks not downloaded')
        elif args.command == 'import-har':
            if args.output.exists():
                raise ValueError('Output already exists; choose a new manifest path')
            data, skipped = import_har(json.loads(args.har.read_text()), args.source_origin)
            write_report(args.output, data)
            print(f'Imported {len(data["scenarios"][0]["stages"])} requests; skipped {skipped}. '
                  'Review sequential stages before defining concurrent frame batches.')
        else:
            workload = load_workload(args.workload)
            if args.command == 'validate':
                print(json.dumps({'scenarios': len(workload.scenarios),
                    'distinct_requests': len(workload.unique_requests()), 'concurrency': workload.concurrency,
                    'workload_sha256': workload.fingerprint}, indent=2))
            else:
                host = confirmed_target(args.host, args.confirm_target, args.access_auth)
                report = preflight(workload, host, access_headers(args.access_auth),
                                   require_hit=args.require_cache_hit, first_only=args.first_only)
                write_report(args.output, report)
                print(f'Preflight: {len(report["failures"])} failures; report: {args.output}')
                errors = Counter((item['error'], item.get('diagnostics', {}).get('category', 'unclassified'))
                                 for item in report['failures'])
                for (error, category), count in errors.most_common(3):
                    print(f'  {count}x {error} [{category}]')
                return int(bool(report['failures']))
    except (ValueError, KeyError, TypeError, OSError) as exc:
        # Workload loader errors can contain local filenames, but not HAR bodies.
        parser.exit(2, f'{type(exc).__name__}: {exc}\n')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
