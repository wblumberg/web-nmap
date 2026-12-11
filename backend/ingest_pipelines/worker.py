"""Execute a native pipeline, retaining CPU and peak RSS even on exceptions."""
import runpy
import sys

from .common import telemetry


def main():
    module, *arguments = sys.argv[1:]
    sys.argv = [module, *arguments]
    try:
        runpy.run_module(module, run_name='__main__', alter_sys=True)
    finally:
        telemetry.report(**telemetry.resource_usage())


if __name__ == '__main__':
    main()
