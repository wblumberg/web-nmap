"""Bounded load profiles shared by offline validation and Locust's shape."""
from dataclasses import dataclass
import hashlib
import json
import math

from backend.configuration_io import load_document


@dataclass(frozen=True)
class LoadProfile:
    stages: tuple[tuple[float, int, float], ...]
    fingerprint: str

    def tick(self, elapsed):
        end = 0
        for duration, users, rate in self.stages:
            end += duration
            if elapsed < end:
                return users, rate
        return None


def load_profile(path):
    data = load_document(path)
    if (not isinstance(data, dict) or set(data) != {'version', 'stages'}
            or type(data['version']) is not int or data['version'] != 1
            or not isinstance(data['stages'], list) or not data['stages']):
        raise ValueError('Expected a version 1 profile with nonempty stages')
    stages = []
    for stage in data['stages']:
        if not isinstance(stage, dict) or set(stage) != {'duration_seconds', 'users', 'spawn_rate'}:
            raise ValueError('Each load stage needs duration_seconds, users, and spawn_rate')
        seconds, users, rate = stage['duration_seconds'], stage['users'], stage['spawn_rate']
        if type(users) is not int or not 1 <= users <= 30:
            raise ValueError('Load profiles support 1–30 concurrent users')
        if any(type(x) not in (int, float) or not math.isfinite(x) or x <= 0 for x in (seconds, rate)):
            raise ValueError('Duration and spawn rate must be positive finite numbers')
        stages.append((seconds, users, rate))
    return LoadProfile(tuple(stages), hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest())
