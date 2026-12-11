# WebNMAP systemd deployment

Use `./webnmap services render` to generate the current templates and per-job
timers in `generated/`. Nothing is installed or started by rendering. The
generated manifest lists exactly which files and service account were selected.

See [the operations guide](../../docs/ingest-operations.md) for configuration,
installation, enabling selected jobs, status, logs, troubleshooting and retention.
Every retention policy is initially disabled until its age is chosen.

The standalone MRMS and Zarr-sync units alongside this README are legacy examples.
Prefer the generated templates for new deployments; do not enable both versions
of the same ingest job.
