"""Weather journeys with bounded request bursts and separate session timing.

Run from the repository root; see docs/load-testing.md. All GETs remain relative
to a separately confirmed host. Redirects and HTTP retries are disabled.
"""
import os
import json
from pathlib import Path
import random
import time

import gevent
from gevent.pool import Pool
from locust import FastHttpUser, events, task
from locust.exception import StopUser
from locust.runners import MasterRunner

from tools.load_testing.client import access_headers, confirmed_target
from tools.load_testing.reporting import DeliverySummary, write_report
from tools.load_testing.workload import load_workload, validate_response


@events.init_command_line_parser.add_listener
def arguments(parser):
    parser.add_argument('--workload', required=True, help='YAML settings or sanitized JSON manifest')
    parser.add_argument('--confirm-target', required=True, help='Exact --host origin being tested')
    parser.add_argument('--access-auth', choices=['none', 'service-token'], default='none')
    parser.add_argument('--delivery-mode', required=True,
        choices=['origin', 'edge-bypass', 'edge-cold', 'edge-warm'],
        help='Reporting label only; does not configure Cloudflare or mutate requests')
    parser.add_argument('--delivery-report', required=True, help='Output JSON path; workers append their PID')
    parser.add_argument('--request-samples', help='Optional private JSONL timings; excludes URLs, headers, bodies')


@events.init.add_listener
def initialize(environment, **kwargs):
    options = environment.parsed_options
    try:
        environment.weather_target = confirmed_target(options.host, options.confirm_target, options.access_auth)
        environment.weather_workload = load_workload(options.workload)
        # Master has no HTTP clients; credentials are only needed by workers.
        environment.weather_headers = {} if isinstance(environment.runner, MasterRunner) else access_headers(options.access_auth)
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    environment.weather_delivery = DeliverySummary()
    environment.weather_levels = []
    environment.weather_started = time.perf_counter()
    def record_level(user_count, **kwargs):
        environment.weather_levels.append({'elapsed_seconds': round(time.perf_counter() - environment.weather_started, 3),
                                           'users': user_count})
    environment.events.spawning_complete.add_listener(record_level)
    environment.weather_samples = None
    if options.request_samples and not isinstance(environment.runner, MasterRunner):
        path = Path(options.request_samples)
        if options.worker:
            path = path.with_name(f'{path.stem}.worker-{os.getpid()}{path.suffix}')
        path.parent.mkdir(parents=True, exist_ok=True)
        environment.weather_samples = path.open('x')
        def sample(request_type, name, response_time, response_length, start_time, exception, **kwargs):
            environment.weather_samples.write(json.dumps({'type': request_type, 'name': name,
                'start_time': start_time, 'duration_ms': response_time, 'response_bytes': response_length,
                'failed': exception is not None}) + '\n')
        environment.events.request.add_listener(sample)
    WebNMAPUser.network_timeout = environment.weather_workload.timeout_seconds
    WebNMAPUser.connection_timeout = min(10, WebNMAPUser.network_timeout)
    WebNMAPUser.concurrency = environment.weather_workload.concurrency


@events.test_start.add_listener
def reset_summary(environment, **kwargs):
    confirmed_target(environment.host, environment.weather_target,
                     environment.parsed_options.access_auth)
    environment.weather_delivery = DeliverySummary()
    environment.weather_levels = []
    environment.weather_started = time.perf_counter()


@events.quitting.add_listener
def save_delivery(environment, **kwargs):
    if not hasattr(environment, 'weather_delivery') or isinstance(environment.runner, MasterRunner):
        return
    options = environment.parsed_options
    path = Path(options.delivery_report)
    if options.worker:
        path = path.with_name(f'{path.stem}.worker-{os.getpid()}{path.suffix}')
    try:
        write_report(path, environment.weather_delivery.document(
            workload_sha256=environment.weather_workload.fingerprint,
            target_origin=environment.weather_target, delivery_mode=options.delivery_mode,
            process_id=os.getpid(), distributed_worker=bool(options.worker),
            load_profile_sha256=getattr(getattr(environment, 'weather_load_profile', None), 'fingerprint', None),
            observed_load_levels=environment.weather_levels))
    finally:
        if environment.weather_samples:
            environment.weather_samples.close()


class WebNMAPUser(FastHttpUser):
    max_retries = 0
    max_redirects = 0
    insecure = False

    def on_start(self):
        # Locust's web UI or a distributed master can change the host after
        # initialization. Never send credentials to an unconfirmed replacement.
        try:
            confirmed_target(self.client.base_url, self.environment.weather_target,
                             self.environment.parsed_options.access_auth)
        except ValueError:
            raise StopUser('The target changed after confirmation') from None

    def wait_time(self):
        return random.uniform(*self.environment.weather_workload.think_seconds)

    def _request(self, spec):
        with self.client.get(spec.path, name=spec.name, headers=self.environment.weather_headers,
                             allow_redirects=False, catch_response=True) as response:
            headers = response.headers or {}
            if response.request_meta.get('exception') is not None:
                body = b''
                error = 'Connection failed or response download was incomplete'
            else:
                body = response.content or b''
                error = validate_response(spec, response.status_code, headers, body)
            if error:
                response.failure(error)
            self.environment.weather_delivery.record(spec.name, response.status_code,
                headers, len(body), bool(error))
            return error

    @task
    def journey(self):
        workload = self.environment.weather_workload
        scenario = random.choices(workload.scenarios, weights=[s.weight for s in workload.scenarios])[0]
        started = time.perf_counter()
        started_at = time.time()
        seen = set()
        failed = False
        for stage in scenario.stages:
            if stage.pause_seconds:
                gevent.sleep(stage.pause_seconds)
            # Reuse only explicitly opted-in requests, and only after successful
            # fetches. The cache lasts for this journey, not the virtual user's
            # entire lifetime. Failures stop dependent stages.
            requests = []
            queued = set()
            for spec in stage.requests:
                if spec.reuse and (spec.path in seen or spec.path in queued):
                    continue
                requests.append(spec)
                if spec.reuse:
                    queued.add(spec.path)
            pool = Pool(workload.concurrency)
            try:
                jobs = [(spec, pool.spawn(self._request, spec)) for spec in requests]
                pool.join()
            finally:
                # A user can be stopped during spawn/join. Its outstanding
                # HTTP requests must not outlive the journey.
                pool.kill(block=True)
            for spec, job in jobs:
                if not job.successful() or job.value is not None:
                    failed = True
                elif spec.reuse:
                    seen.add(spec.path)
            if failed:
                break
        self.environment.events.request.fire(request_type='SESSION', name=scenario.name,
            response_time=(time.perf_counter() - started) * 1000, response_length=0,
            exception=RuntimeError('Weather journey failed') if failed else None,
            context={}, start_time=started_at, url=None, response=None)
