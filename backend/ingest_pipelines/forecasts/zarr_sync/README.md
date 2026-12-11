# Zarr Sync Ingest

This tool synchronizes an HTTP-hosted Zarr v2 dataset to local disk using
consolidated metadata (`.zmetadata`).

## Script

`backend/ingest_pipelines/forecasts/zarr_sync/run.py`

Run manually:

```bash
python -m backend.ingest_pipelines.forecasts.zarr_sync.run \
  --base-url "https://www.spc.noaa.gov/exper/refs/data/2026/11/03/refs-spc_20261103_1800.zarr/" \
  --output-dir "/data/store/grid/refs/refs-spc_20261103_1800.zarr" \
  --workers 12 \
  --timeout 60
```

Optional filters:

```bash
python -m backend.ingest_pipelines.forecasts.zarr_sync.run \
  --base-url "https://example.org/dataset.zarr/" \
  --output-dir "/data/store/grid/refs/example.zarr" \
  --variables "z500_mean,t500_mean,u500_mean"
```

## Behaviors

- Rebuilds individual `.zarray` and `.zattrs` files from `.zmetadata`
- Downloads chunk objects in parallel using retry-enabled HTTP sessions
- Uses atomic `.part` writes
- Stores object-level sync metadata in `.sync_manifest.json`
- Supports `--verify-remote` to HEAD-check existing files against manifest

## Environment file template

Use `deploy/environment_templates/zarr_sync.env.example` as the template.

Suggested install path per job instance:

`/etc/webnmap/zarr-sync/<instance>.env`

## systemd templates

- `deploy/systemd/webnmap-zarr-sync@.service`
- `deploy/systemd/webnmap-zarr-sync@.timer`

Install example for instance `refs-spc`:

```bash
sudo mkdir -p /etc/webnmap/zarr-sync
sudo cp deploy/environment_templates/zarr_sync.env.example /etc/webnmap/zarr-sync/refs-spc.env
sudo cp deploy/systemd/webnmap-zarr-sync@.service /etc/systemd/system/
sudo cp deploy/systemd/webnmap-zarr-sync@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now webnmap-zarr-sync@refs-spc.timer
```

Manual run via systemd:

```bash
sudo systemctl start webnmap-zarr-sync@refs-spc.service
sudo journalctl -u webnmap-zarr-sync@refs-spc.service -n 200 --no-pager
```

## Notes

- The service template currently runs as `ldm:ldm`. Change this user/group if
  your target directories or environment require a different account.
- The timer defaults to 15-minute cadence (`OnUnitActiveSec=15m`).
  Tune this per dataset update frequency.
