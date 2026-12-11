"""Shared database configuration for API services and standalone tools."""

import os
from pathlib import Path

from dotenv import load_dotenv


# Resolve from this file so configuration does not depend on the working directory.
from backend.paths import PROJECT_ROOT
load_dotenv(PROJECT_ROOT / ".env", override=False)


def get_db_dsn() -> str:
    """Read the database DSN, preserving explicit environment overrides."""
    dsn = os.environ.get("TIMESCALE_CONN")
    if not dsn:
        raise RuntimeError(
            "TIMESCALE_CONN is not set. Configure it in the project root .env "
            "or export it in the environment, using a DSN such as: "
            "postgresql+asyncpg://user:pass@host:5432/dbname"
        )
    return dsn
