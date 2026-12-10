"""Opt-in, exact-match directory for Bleep-to-Bleep calls."""

import re
import secrets

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, StrictBool
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .accounts import guard_device
from .auth import Principal, require_mailbox
from .db import get_session
from .models import BleepNumber, Mailbox
from .rate import check
from .util import client_ip, identity_fields, require_region

router = APIRouter(prefix="/v1/bleep-numbers", dependencies=[Depends(require_region)])


class SharingIn(BaseModel):
    enabled: StrictBool


class NumberLookupIn(BaseModel):
    number: str


async def own_number(session: AsyncSession, mailbox_id: str) -> BleepNumber | None:
    return await session.scalar(select(BleepNumber).where(BleepNumber.mailbox_id == mailbox_id))


@router.get("/me")
async def get_number(principal: Principal = Depends(require_mailbox), session: AsyncSession = Depends(get_session)):
    await guard_device(principal, session)
    row = await own_number(session, principal.mailbox_id)
    return {"number": row.number if row else None, "enabled": bool(row and row.enabled)}


@router.put("/me")
async def set_number(body: SharingIn, principal: Principal = Depends(require_mailbox), session: AsyncSession = Depends(get_session)):
    await guard_device(principal, session)
    mailbox_id = principal.mailbox_id
    await session.execute(update(Mailbox).where(Mailbox.id == mailbox_id).values(id=mailbox_id))
    session.expire_all()
    await guard_device(principal, session)
    row = await own_number(session, mailbox_id)
    if row is None and body.enabled:
        for _ in range(8):
            candidate = BleepNumber(number=str(10**11 + secrets.randbelow(9 * 10**11)), mailbox_id=mailbox_id, enabled=True)
            try:
                async with session.begin_nested():
                    session.add(candidate)
                    await session.flush()
            except IntegrityError:
                continue
            row = candidate
            break
        if row is None:
            raise HTTPException(status_code=503, detail="number assignment unavailable")
    if row:
        row.enabled = body.enabled
    result = {"number": row.number if row else None, "enabled": bool(row and row.enabled)}
    await session.commit()
    return result


@router.post("/resolve")
async def resolve_number(
    body: NumberLookupIn,
    request: Request,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
):
    await guard_device(principal, session)
    check(f"bleep-number:mailbox:{principal.mailbox_id}", 30, window=3600)
    check(f"bleep-number:ip:{client_ip(request)}", 120, window=3600)
    number = body.number
    box = None
    if re.fullmatch(r"[0-9]{12}", number):
        box = await session.scalar(
            select(Mailbox).join(BleepNumber, BleepNumber.mailbox_id == Mailbox.id).where(
                BleepNumber.number == number, BleepNumber.enabled.is_(True), Mailbox.unlink_dead.is_(False),
            )
        )
    if box is None:
        raise HTTPException(status_code=404, detail="Bleep number unavailable")
    return {"mailbox_id": box.id, "handle": box.handle, "short_id": box.short_id, **identity_fields(box)}
