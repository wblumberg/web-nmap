"""Async database engine helper for TimescaleDB/PostGIS connections.

Provides a minimal async engine and session helper using SQLAlchemy async.
Configure `TIMESCALE_CONN` in the project root `.env` or environment, e.g.

  postgresql+asyncpg://user:pass@host:5432/dbname

API request handlers and ingest writers share this engine helper. Queries and
schema migrations live alongside it in backend/data_access/postgres/.
"""
from sqlalchemy.ext.asyncio import create_async_engine, AsyncEngine

from .config import get_db_dsn


_engine: AsyncEngine | None = None


def get_engine() -> AsyncEngine:
    """Return the shared SQLAlchemy asynchronous engine."""
    global _engine
    if _engine is None:
        dsn = get_db_dsn()
        _engine = create_async_engine(dsn, pool_size=10, max_overflow=20, pool_pre_ping=True)
    return _engine
