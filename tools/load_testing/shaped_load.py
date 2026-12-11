"""Load with -f locustfile.py,shaped_load.py to apply a bounded YAML profile."""
from locust import LoadTestShape, events

from tools.load_testing.load_profile import load_profile


@events.init_command_line_parser.add_listener
def profile_argument(parser):
    parser.add_argument('--load-profile', required=True, help='YAML profile capped at 30 users')


@events.init.add_listener
def initialize_profile(environment, **kwargs):
    environment.weather_load_profile = load_profile(environment.parsed_options.load_profile)


class ProfileShape(LoadTestShape):
    def tick(self):
        return self.runner.environment.weather_load_profile.tick(self.get_run_time())
