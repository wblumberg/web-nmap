# Local development startup

Run these commands from the repository root with the backend environment active.

```sh
bash tools/launchers/run_api.sh --reload --reload-dir backend
```

In another terminal:

```sh
cd frontend
npm run dev
```

For a remote checkout, forward the API and frontend ports:

```sh
ssh -L 8000:localhost:8000 -L 5173:localhost:5173 meso
```

Weather ingestion uses `./webnmap ingest`. Inspect available jobs with
`./webnmap ingest list` and a planned command with `--plan` before execution.
The historical SQLite observation-store prototype has been retired. Current
observation storage uses PostgreSQL with TimescaleDB/PostGIS.

See [the backend architecture guide](../backend/ARCHITECTURE.md),
[the ingest operations guide](ingest-operations.md), and
[development/production separation](development-production.md) for environment,
database, spool and deployment settings. Starting the API does not start ingest
jobs or apply database migrations.
