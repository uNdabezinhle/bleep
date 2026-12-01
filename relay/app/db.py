from collections.abc import AsyncIterator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool, StaticPool

from .config import settings


class Base(DeclarativeBase):
    pass


connect_args = {}
engine_kwargs: dict = {"echo": False}
if settings.database_url.startswith("sqlite"):
    connect_args = {"check_same_thread": False}
    # A file-backed database can use separate connections for requests and the TTL worker.
    engine_kwargs["poolclass"] = StaticPool if settings.database_url.endswith(":memory:") else NullPool

engine = create_async_engine(
    settings.database_url, connect_args=connect_args, **engine_kwargs
)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        yield session
