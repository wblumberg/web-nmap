"""Hourly draft-only cleanup, independent of weather ingest retention."""
import asyncio
import logging
from sqlalchemy.exc import SQLAlchemyError
from backend.data_access.postgres.forecasts import cleanup_drafts

logger = logging.getLogger(__name__)


async def draft_retention_loop():
    while True:
        try:
            # Bound each transaction; yield between batches during large cleanups.
            deleted = await cleanup_drafts()
            total = deleted
            while deleted == 1000:
                await asyncio.sleep(0)
                deleted = await cleanup_drafts()
                total += deleted
            if total:
                logger.info('Removed %d expired forecast drafts; submitted forecasts retained', total)
        except SQLAlchemyError:
            logger.exception('Forecast draft cleanup failed; will retry in one hour')
        await asyncio.sleep(3600)
