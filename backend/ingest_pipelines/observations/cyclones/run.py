"""Incremental NHC A-deck ingestion using the shared ATCF feed framework."""
from .feeds import NHC_URL as AID_PUBLIC_URL, parser, run, main as _cli_main


def main(min_age_hours=0, source_id='ATCF_TRACKS', persist_files=False, dry_run=False):
    """Preserve the historical Python entry point while sharing the CLI pipeline."""
    args = parser('nhc').parse_args([])
    args.min_age_hours, args.source_id = min_age_hours, source_id
    args.persist_files, args.dry_run = persist_files, dry_run
    return run(args)


if __name__ == '__main__':
    raise SystemExit(_cli_main('nhc'))
