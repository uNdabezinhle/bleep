"""Opt-in physical-goods listings. This pilot does not accept payments."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .accounts import guard_device
from .auth import Principal, require_mailbox
from .config import settings
from .db import get_session
from .models import Mailbox, MarketplaceListing
from .rate import check
from .util import new_id, require_region, utcnow

Category = Literal["electronics", "home", "clothing", "books", "sports", "other"]
router = APIRouter(prefix="/v1/marketplace", dependencies=[Depends(require_region)])


async def marketplace_user(principal: Principal = Depends(require_mailbox), session: AsyncSession = Depends(get_session)):
    if not settings.bleep_marketplace_enabled:
        raise HTTPException(404, "Marketplace pilot is unavailable")
    mailbox = await guard_device(principal, session)
    if not mailbox.account_id:
        raise HTTPException(403, "A signed-in account is required")
    check(f"marketplace:{mailbox.account_id}", 200, window=600)
    return mailbox


class ListingIn(BaseModel):
    title: str = Field(min_length=3, max_length=90)
    description: str = Field(min_length=1, max_length=1200)
    category: Category
    price_cents: int = Field(strict=True, ge=1, le=10_000_000)


def render(row: MarketplaceListing, seller: Mailbox, account: str | None):
    return {
        "id": row.id, "title": row.title, "description": row.description, "category": row.category,
        "price_cents": row.price_cents, "currency": "ZAR", "mine": row.seller_account == account,
        "seller_handle": seller.handle, "seller_short_id": seller.short_id,
    }


@router.get("/listings")
async def listings(q: str = Query("", max_length=90), category: Category | None = None,
                   offset: int = Query(0, ge=0, le=10000), user: Mailbox = Depends(marketplace_user),
                   session: AsyncSession = Depends(get_session)):
    query = select(MarketplaceListing, Mailbox).join(Mailbox, Mailbox.id == MarketplaceListing.seller_mailbox).where(
        MarketplaceListing.closed.is_(False), Mailbox.unlink_dead.is_(False),
        Mailbox.account_id == MarketplaceListing.seller_account,
        func.lower(MarketplaceListing.title).contains(q.strip().lower(), autoescape=True),
    )
    if category:
        query = query.where(MarketplaceListing.category == category)
    rows = (await session.execute(query.order_by(MarketplaceListing.created_at.desc(), MarketplaceListing.id.desc()).offset(offset).limit(25))).all()
    return {"items": [render(row, seller, user.account_id) for row, seller in rows],
            "next": offset + 25 if len(rows) == 25 else None}


@router.post("/listings", status_code=201)
async def create(body: ListingIn, user: Mailbox = Depends(marketplace_user), session: AsyncSession = Depends(get_session)):
    title, description = body.title.strip(), body.description.strip()
    if len(title) < 3 or not description:
        raise HTTPException(400, "Enter a title and description")
    check(f"marketplace-create:{user.account_id}", 10)
    row = MarketplaceListing(id=new_id(16), seller_account=user.account_id, seller_mailbox=user.id,
                             category=body.category, price_cents=body.price_cents, title=title,
                             description=description, created_at=utcnow(), closed=False)
    session.add(row)
    await session.commit()
    return render(row, user, user.account_id)


@router.delete("/listings/{id}")
async def close(id: str, user: Mailbox = Depends(marketplace_user), session: AsyncSession = Depends(get_session)):
    row = await session.get(MarketplaceListing, id)
    if not row or row.seller_account != user.account_id:
        raise HTTPException(404, "Listing unavailable")
    row.closed = True
    await session.commit()
    return {"closed": True}
