# PostgreSQL data access

This directory contains connection and query code for PostgreSQL with
TimescaleDB and PostGIS. It serves both API requests and ingest writers.

- `config.py` resolves the database connection setting.
- `engine.py` manages the shared asynchronous SQLAlchemy engine.
- Observation, account, forecast and contour modules own their database queries.
- `migrations/` contains ordered, reviewed SQL schema migrations.

Configure `TIMESCALE_CONN` through the environment or checkout `.env`. Database
migrations run explicitly; importing these modules or starting the API does not
apply them. Use a disposable database for integration tests.

Published weather stores and database files live at deployment locations outside
this source directory. See [backend architecture](../../ARCHITECTURE.md) for
ownership, settings, migration guidance and operational boundaries.
