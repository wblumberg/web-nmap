"""Decode a bounded batch of upper-air bulletins from standard input."""

import argparse
from datetime import datetime
import json
import sys

from backend.ingest_pipelines.observations.sounding.temp import decode_temp_bulletins


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference-time", required=True,
                        help="receipt time with UTC offset, e.g. 2026-12-10T12:00:00Z")
    args = parser.parse_args()
    reference = datetime.fromisoformat(args.reference_time.replace("Z", "+00:00"))
    profiles = decode_temp_bulletins(sys.stdin.read(), reference)
    json.dump(profiles, sys.stdout, allow_nan=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
