"""Keep pending column approvals current while the API is serving."""

import asyncio
from contextlib import asynccontextmanager
from langboard_shared.core.logger import Logger
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.ColumnApprovals import ColumnApprovals


def _sweep():
    with DomainService.use() as service:
        ColumnApprovals(service).sweep()


@asynccontextmanager
async def column_approval_lifespan():
    async def reconcile():
        while True:
            await asyncio.sleep(60)
            try:
                await asyncio.to_thread(_sweep)
            except Exception as error:
                Logger.main.warning("Column approval sweep will retry (%s)", type(error).__name__)

    task = asyncio.create_task(reconcile())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
