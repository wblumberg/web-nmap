"""Apply the additive account/export schema: python -m tools.database.setup_accounts."""
import asyncio
from pathlib import Path

from sqlalchemy import text
from backend.data_access.postgres.engine import get_engine


async def main():
    path = Path(__file__).resolve().parents[2] / 'backend/data_access/postgres/migrations/014_application_accounts.sql'
    engine = get_engine()
    try:
        async with engine.begin() as connection:
            await connection.execute(text('SELECT pg_advisory_xact_lock(714014)'))
            for statement in path.read_text().split(';'):
                if statement.strip():
                    await connection.execute(text(statement))
        print('Account and product-export tables are ready. Procedure storage is unchanged.')
    finally:
        await engine.dispose()


if __name__ == '__main__':
    asyncio.run(main())
