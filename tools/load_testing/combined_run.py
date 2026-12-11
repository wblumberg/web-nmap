"""Sustain weather reads and scheduled write bursts in one disposable API."""
import json
import math
from pathlib import Path
import subprocess
import time
import os

from .forecast_burst import load_identities, plan_document, run_burst
from .load_profile import load_profile
from .reporting import write_report


def timing_summary(samples):
    values = sorted(s['duration_ms'] for s in samples)
    def percentile(p):
        return round(values[max(0, math.ceil(len(values) * p) - 1)], 3) if values else None
    return {'samples': len(values), 'failures': sum(s['failed'] for s in samples),
            'p50_ms': percentile(.5), 'p95_ms': percentile(.95), 'p99_ms': percentile(.99)}


def summarize_timings(samples, windows):
    def overlaps(sample):
        start = sample['start_time']
        end = start + sample['duration_ms'] / 1000
        return any(start <= window['end_epoch'] and end >= window['start_epoch'] for window in windows)
    return {kind: {'all': timing_summary([s for s in samples if s['type'] == kind]),
                   'during_forecast_workflows': timing_summary([s for s in samples if s['type'] == kind and overlaps(s)]),
                   'outside_forecast_workflows': timing_summary([s for s in samples if s['type'] == kind and not overlaps(s)])}
            for kind in ('GET', 'SESSION')}


def process_sample(pid):
    # Read only numeric process statistics; never environment/command lines.
    status = Path(f'/proc/{pid}/status').read_text()
    rss = next(int(line.split()[1]) * 1024 for line in status.splitlines() if line.startswith('VmRSS:'))
    raw = Path(f'/proc/{pid}/stat').read_text()
    fields = raw[raw.rfind(')') + 2:].split()
    return {'rss_bytes': rss, 'cpu_seconds': (int(fields[11]) + int(fields[12])) / os.sysconf('SC_CLK_TCK')}


def validate_schedule(profile_path, burst_at):
    profile = load_profile(profile_path)
    duration = sum(s[0] for s in profile.stages)
    if (not burst_at or any(type(t) not in (int, float) or not math.isfinite(t) or t < 0 or t > duration - 5 for t in burst_at)
            or list(burst_at) != sorted(set(burst_at))):
        raise ValueError('Burst times must be distinct, increasing, and at least five seconds before profile end')
    return profile, duration


def run_combined(args, config, root, api, environment):
    import requests
    from .weather_snapshot import verify_snapshot
    root = Path(root)
    profile, duration = validate_schedule(args.load_profile, args.burst_at)
    host = config['host']
    descriptor = json.loads((root / 'weather/snapshot.json').read_text())
    verify_snapshot(host, descriptor, api.pid)
    weather_prefix = root / 'weather-load'
    delivery = root / 'weather-delivery.json'
    samples_path = root / 'weather-samples.jsonl'
    command = [str(args.load_python), '-m', 'locust',
        '-f', 'tools/load_testing/locustfile.py,tools/load_testing/shaped_load.py',
        '--workload', str(args.weather_workload.resolve()), '--load-profile', str(args.load_profile.resolve()),
        '--host', host, '--confirm-target', host, '--delivery-mode', 'origin',
        '--delivery-report', str(delivery), '--request-samples', str(samples_path),
        '--headless', '--stop-timeout', '10', '--csv', str(weather_prefix), '--csv-full-history',
        '--html', str(weather_prefix.with_suffix('.html')), '--only-summary']
    (root / 'bursts').mkdir()
    resources, bursts, next_burst = [], [], 0
    with requests.Session() as session:
        def status():
            response = session.get(host + '/api/v1/benchmark/status', timeout=10)
            response.raise_for_status()
            value = response.json()
            if value['process_id'] != api.pid:
                raise ValueError('Combined workload did not reach the selected API process')
            return value
        initial = status()
        with (root / 'weather-locust.log').open('w') as log:
            started = time.monotonic()
            child = subprocess.Popen(command, env=environment, stdout=log, stderr=log)
            last_progress = -30
            try:
                while child.poll() is None:
                    elapsed = time.monotonic() - started
                    if api.poll() is not None:
                        raise RuntimeError('Combined API stopped during weather load')
                    state = status()
                    resources.append({'elapsed_seconds': round(elapsed, 3),
                        **process_sample(api.pid), 'weather_requests': state['weather_requests'],
                        'forecast_requests': state['forecast_requests']})
                    # Maintained burst times leave the complete ramp behind.
                    # Record actual elapsed times as well as the schedule.
                    if next_burst < len(args.burst_at) and elapsed >= args.burst_at[next_burst]:
                        number = next_burst + 1
                        plan = plan_document(root / f'plan-{number:03}.json')
                        identities = load_identities(root / 'identities.json', host, args.participants)
                        before = status()
                        start_epoch = time.time()
                        print(f'Combined run {elapsed:.0f}s: starting forecast burst {number}/{len(args.burst_at)}', flush=True)
                        report_path = root / 'bursts' / f'round-{number:03}.json'
                        burst = run_burst(plan, identities, host,
                            checkpoint=lambda progress: write_report(report_path, progress))
                        end_epoch = time.time()
                        after = status()
                        write_report(report_path, burst)
                        bursts.append({'round': number, 'scheduled_seconds': args.burst_at[next_burst],
                            'actual_start_seconds': round(elapsed, 3), 'start_epoch': start_epoch,
                            'end_epoch': end_epoch, 'api_process_id': api.pid,
                            'overlapping_weather_requests': after['weather_requests'] - before['weather_requests'],
                            'report': str(report_path), 'completed': burst['completed'],
                            'participants': burst['participants'], 'latency': burst['latency'],
                            'submit_start_skew_ms': burst['submit_start_skew_ms']})
                        next_burst += 1
                        print(f'Forecast burst {number}: {burst["completed"]}/{args.participants} verified; '
                              f'{bursts[-1]["overlapping_weather_requests"]} weather requests overlapped', flush=True)
                        if burst['completed'] != args.participants:
                            raise RuntimeError(f'Forecast burst failed; inspect {report_path}')
                    if elapsed - last_progress >= 30:
                        print(f'Combined run {elapsed:.0f}/{duration:g}s: weather={state["weather_requests"]}, '
                              f'forecast={state["forecast_requests"]}', flush=True)
                        last_progress = elapsed
                    if elapsed > duration + 45:
                        raise RuntimeError('Weather load exceeded the profile shutdown deadline')
                    time.sleep(1)
            finally:
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=5)
            if child.returncode != 0:
                raise RuntimeError(f'Weather load failed; inspect {root / "weather-locust.log"}')
        final = status()
    if next_burst != len(args.burst_at):
        raise RuntimeError('Weather load ended before all scheduled forecast bursts')
    weather = json.loads(delivery.read_text())
    if max((level['users'] for level in weather['observed_load_levels']), default=0) != max(stage[1] for stage in profile.stages):
        raise RuntimeError('Weather load did not reach the selected peak concurrency')
    samples = [json.loads(line) for line in samples_path.read_text().splitlines()]
    write_report(root / 'resources.json', {'api_process_id': api.pid, 'samples': resources})
    return {'version': 1, 'mode': 'combined-isolated', 'target_origin': host, 'api_process_id': api.pid,
        'duration_seconds': duration, 'load_profile_sha256': profile.fingerprint,
        'workload_sha256': weather['workload_sha256'], 'completed': sum(b['completed'] for b in bursts),
        'participants': args.participants, 'rounds': len(bursts), 'bursts': bursts,
        'weather': weather, 'weather_latency': summarize_timings(samples, bursts),
        'api_request_counts': {'weather': final['weather_requests'] - initial['weather_requests'],
                               'forecasts': final['forecast_requests'] - initial['forecast_requests']},
        'api_resources': {'maximum_rss_bytes': max(s['rss_bytes'] for s in resources),
            'first_rss_bytes': resources[0]['rss_bytes'], 'last_rss_bytes': resources[-1]['rss_bytes'],
            'cpu_seconds': round(resources[-1]['cpu_seconds'] - resources[0]['cpu_seconds'], 3)},
        'artifacts': {'weather_delivery': str(delivery), 'weather_csv': str(weather_prefix) + '_stats.csv',
            'weather_html': str(weather_prefix.with_suffix('.html')), 'request_samples': str(samples_path),
            'resources': str(root / 'resources.json'), 'snapshot': str(root / 'weather/snapshot.json')},
        'weather_snapshot': {'source_origin': descriptor['source_origin'],
            'captured_objects': len(descriptor['objects']),
            'captured_response_bytes': sum(item['bytes'] for item in descriptor['objects'])}}
