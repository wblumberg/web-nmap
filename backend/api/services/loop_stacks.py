"""A bounded watchdog samples Python stacks while the API heartbeat is overdue.

No locals or source text are captured. A Python sampler cannot execute while a
C extension holds the GIL; sampling gaps are exported to make that limit clear.
"""
from collections import deque
import sys
import threading
import time


class LoopStackSampler:
    def __init__(self, loop_thread_id, interval=.25, threshold=.1):
        self.loop_thread_id = loop_thread_id
        self.interval = interval
        self.threshold = threshold
        self.expected = time.monotonic() + interval
        self.samples = deque(maxlen=24)
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._run, name='event-loop-stack-watchdog', daemon=True)

    def _run(self):
        previous = time.monotonic()
        last_sample = 0
        episode = 0
        in_stall = False
        episode_samples = 0
        while not self.stop_event.wait(.025):
            now = time.monotonic()
            gap = (now - previous) * 1000
            previous = now
            overdue = now - self.expected
            if overdue < self.threshold:
                in_stall = False
                continue
            if not in_stall:
                episode += 1
                episode_samples = 0
                in_stall = True
            if episode_samples >= 3 or now - last_sample < .25:
                continue
            frames = sys._current_frames()
            names = {thread.ident: thread.name for thread in threading.enumerate()}
            selected = [(self.loop_thread_id, 'event-loop')]
            selected += [(ident, name) for ident, name in names.items()
                if ident != self.loop_thread_id and name.startswith(('inventory', 'status-inventory', 'asyncio'))
                and ident in frames and frames[ident].f_code.co_name != '_worker']
            threads = []
            for ident, name in selected[:8]:
                frame = frames.get(ident)
                stack = []
                for _ in range(12):
                    if frame is None:
                        break
                    stack.append({'file': frame.f_code.co_filename, 'line': frame.f_lineno,
                        'function': frame.f_code.co_name})
                    frame = frame.f_back
                threads.append({'thread_id': ident, 'name': name, 'stack': list(reversed(stack))})
            del frames, frame
            with self.lock:
                self.samples.append({'timestamp': time.time(), 'episode': episode,
                    'overdue_ms': round(overdue * 1000, 3), 'sampling_gap_ms': round(gap, 3), 'threads': threads})
            episode_samples += 1
            last_sample = now

    def snapshot(self):
        with self.lock:
            return list(self.samples)
