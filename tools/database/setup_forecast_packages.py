"""Apply package lifecycle support: python -m tools.database.setup_forecast_packages."""
import asyncio
from pathlib import Path
from sqlalchemy import text
from backend.data_access.postgres.engine import get_engine


async def main():
    engine = get_engine()
    try:
        async with engine.begin() as connection:
            await connection.execute(text('SELECT pg_advisory_xact_lock(714017)'))
            path = Path(__file__).resolve().parents[2] / 'backend/data_access/postgres/migrations/017_forecast_packages.sql'
            for statement in path.read_text().split(';'):
                if statement.strip():
                    await connection.execute(text(statement))
        print('Forecast package schema is ready.')
    finally:
        await engine.dispose()


if __name__ == '__main__':
    asyncio.run(main())
