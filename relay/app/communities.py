"""Account-scoped social data, separate from the private mailbox vault."""

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .accounts import guard_device
from .auth import Principal, require_mailbox, require_ops
from .config import settings
from .db import get_session
from .models import Community, CommunityMedia, CommunityMember, CommunityPost, CommunityReport
from .rate import check
from .util import client_ip, new_id, require_region, utcnow

router = APIRouter(prefix="/v1/communities", dependencies=[Depends(require_region)])
MEDIA_MAX = 4 * 1024 * 1024
COMMUNITY_MEDIA_MAX = 64 * 1024 * 1024


async def member_account(
    request: Request,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
) -> str:
    if not settings.bleep_communities_enabled:
        raise HTTPException(404, "Communities unavailable")
    box = await guard_device(principal, session)
    if not box.account_id:
        raise HTTPException(403, "A signed-in account is required")
    check(f"community-read:{box.account_id}", 240, window=600)
    check(f"community-ip:{client_ip(request)}", 800, window=600)
    return box.account_id


class CommunityInput(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    description: str = Field(default="", max_length=400)


class PostInput(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    name: str = Field(default="Bleep member", max_length=40)


class ReportInput(BaseModel):
    reason: str = Field(min_length=1, max_length=400)


async def room(session: AsyncSession, id: str, lock: bool = False) -> Community:
    query = select(Community).where(Community.id == id, Community.closed.is_(False))
    if lock:
        query = query.with_for_update()
    result = await session.scalar(query)
    if not result:
        raise HTTPException(404, "Community unavailable")
    return result


async def view(session: AsyncSession, row: Community, account: str) -> dict:
    membership = await session.get(CommunityMember, (row.id, account))
    return {"id": row.id, "name": row.name, "description": row.description,
            "joined": membership is not None, "owner": row.owner == account}


@router.get("")
async def discover(account: str = Depends(member_account), session: AsyncSession = Depends(get_session),
                   q: str = Query("", max_length=60), offset: int = Query(0, ge=0, le=10000)):
    query = select(Community).where(Community.closed.is_(False), Community.name_key.contains(q.strip().casefold(), autoescape=True))
    rows = list(await session.scalars(query.order_by(Community.name_key).offset(offset).limit(25)))
    return {"items": [await view(session, row, account) for row in rows], "next": offset + 25 if len(rows) == 25 else None}


@router.post("", status_code=201)
async def create(body: CommunityInput, account: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    check(f"community-create:{account}", 8)
    name = body.name.strip()
    if len(name) < 2 or not name.isprintable():
        raise HTTPException(400, "Choose a valid community name")
    row = Community(id=new_id(16), owner=account, name=name, name_key=name.casefold(), description=body.description.strip())
    try:
        session.add(row)
        await session.flush()
        session.add(CommunityMember(community_id=row.id, account_id=account))
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "Community name already in use") from None
    return await view(session, row, account)


@router.get("/{id}")
async def community(id: str, account: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    return await view(session, await room(session, id), account)


@router.delete("/{id}")
async def close(id: str, account: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    row = await room(session, id, lock=True)
    if row.owner != account:
        raise HTTPException(403, "Only the owner can close the community")
    row.closed = True
    await session.commit()
    return {"closed": True}


@router.put("/{id}/membership")
async def join(id: str, account: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    await room(session, id, lock=True)
    if not await session.get(CommunityMember, (id, account)):
        session.add(CommunityMember(community_id=id, account_id=account))
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            if not await session.get(CommunityMember, (id, account)):
                raise
    return {"joined": True}


@router.delete("/{id}/membership")
async def leave(id: str, account: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    if (await room(session, id, lock=True)).owner == account:
        raise HTTPException(409, "The owner must close the community before leaving")
    row = await session.get(CommunityMember, (id, account))
    if row:
        await session.delete(row)
        await session.commit()
    return {"joined": False}


def render(row: CommunityPost) -> dict:
    return {"id": row.id, "name": row.author_name, "text": row.body, "at": row.created_at.isoformat()}


async def post_row(session: AsyncSession, id: str, post: str) -> CommunityPost:
    await room(session, id)
    row = await session.get(CommunityPost, post)
    if not row or row.community_id != id or row.removed:
        raise HTTPException(404, "Post unavailable")
    if row.parent_id:
        parent = await session.get(CommunityPost, row.parent_id)
        if not parent or parent.removed:
            raise HTTPException(404, "Post unavailable")
    return row


async def feed_page(session: AsyncSession, id: str, parent: str | None, offset: int) -> dict:
    query = select(CommunityPost).where(
        CommunityPost.community_id == id, CommunityPost.parent_id == parent, CommunityPost.removed.is_(False),
    ).order_by(CommunityPost.created_at.desc(), CommunityPost.id.desc()).offset(offset).limit(25)
    rows = list(await session.scalars(query))
    media = set(await session.scalars(select(CommunityMedia.post_id).where(CommunityMedia.post_id.in_([row.id for row in rows]))))
    return {"items": [{**render(row), "media": row.id in media} for row in rows], "next": offset + 25 if len(rows) == 25 else None}


@router.get("/{id}/posts")
async def feed(id: str, offset: int = Query(0, ge=0, le=10000), _: str = Depends(member_account),
               session: AsyncSession = Depends(get_session)):
    await room(session, id)
    return await feed_page(session, id, None, offset)


@router.get("/{id}/posts/{post}")
async def detail(id: str, post: str, offset: int = Query(0, ge=0, le=10000), _: str = Depends(member_account),
                 session: AsyncSession = Depends(get_session)):
    row = await post_row(session, id, post)
    media = await session.scalar(select(CommunityMedia.post_id).where(CommunityMedia.post_id == post))
    return {"post": {**render(row), "media": media is not None}, **await feed_page(session, id, post, offset)}


async def publish(session: AsyncSession, id: str, account: str, body: PostInput, parent: str | None) -> dict:
    await room(session, id, lock=True)
    if not await session.get(CommunityMember, (id, account)):
        raise HTTPException(403, "Join this community to participate")
    if parent and (await post_row(session, id, parent)).parent_id:
        raise HTTPException(400, "Comments belong to a post")
    check(f"community-write:{account}", 60)
    if not body.text.strip():
        raise HTTPException(400, "Write something first")
    row = CommunityPost(id=new_id(16), community_id=id, author=account, author_name=body.name.strip() or "Bleep member",
                        body=body.text.strip(), parent_id=parent, created_at=utcnow(), removed=False)
    session.add(row)
    await session.commit()
    return render(row)


@router.post("/{id}/posts", status_code=201)
async def add_post(id: str, body: PostInput, account: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    return await publish(session, id, account, body, None)


@router.post("/{id}/posts/{post}/comments", status_code=201)
async def comment(id: str, post: str, body: PostInput, account: str = Depends(member_account),
                  session: AsyncSession = Depends(get_session)):
    return await publish(session, id, account, body, post)


@router.put("/{id}/posts/{post}/report")
async def report(id: str, post: str, body: ReportInput, account: str = Depends(member_account),
                 session: AsyncSession = Depends(get_session)):
    await post_row(session, id, post)
    check(f"community-report:{account}", 20)
    reason = body.reason.strip()
    if not reason:
        raise HTTPException(400, "Explain why you are reporting this")
    row = await session.get(CommunityReport, (post, account))
    if row:
        row.reason = reason
    else:
        session.add(CommunityReport(post_id=post, reporter=account, reason=reason))
    await session.commit()
    return {"reported": True}


@router.get("/ops/reports")
async def reported(offset: int = Query(0, ge=0, le=10000), authorization: str | None = Header(default=None),
                   session: AsyncSession = Depends(get_session)):
    require_ops(authorization)
    if not settings.bleep_communities_enabled:
        raise HTTPException(404, "Communities unavailable")
    rows = (await session.execute(
        select(CommunityReport, CommunityPost).join(CommunityPost, CommunityPost.id == CommunityReport.post_id)
        .order_by(CommunityReport.post_id, CommunityReport.reporter).offset(offset).limit(25)
    )).all()
    return {"items": [{"post": render(post), "community_id": post.community_id,
                       "reason": report.reason, "removed": post.removed} for report, post in rows],
            "next": offset + 25 if len(rows) == 25 else None}


@router.delete("/{id}/posts/{post}")
async def remove(id: str, post: str, account: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    group = await room(session, id, lock=True)
    row = await post_row(session, id, post)
    if account not in (group.owner, row.author):
        raise HTTPException(403, "Removal is unavailable")
    row.removed = True
    attachment = await session.get(CommunityMedia, post)
    if attachment:
        await session.delete(attachment)
    await session.commit()
    return {"removed": True}


@router.put("/{id}/posts/{post}/media")
async def upload(id: str, post: str, request: Request, account: str = Depends(member_account),
                 session: AsyncSession = Depends(get_session)):
    check(f"community-upload:{account}", 12)
    row = await post_row(session, id, post)
    if row.parent_id or row.author != account or not await session.get(CommunityMember, (id, account)):
        raise HTTPException(403, "Upload unavailable")
    mime = request.headers.get("content-type", "")
    if mime not in {"image/png", "image/jpeg", "image/webp", "video/mp4"}:
        raise HTTPException(415, "Use PNG, JPEG, WebP, or MP4")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MEDIA_MAX:
            raise HTTPException(413, "Attachments are limited to 4 MiB")
        data.extend(chunk)
    valid = {
        "image/png": data.startswith(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg": data.startswith(b"\xff\xd8\xff"),
        "image/webp": data.startswith(b"RIFF") and data[8:12] == b"WEBP",
        "video/mp4": data[4:8] == b"ftyp",
    }
    if not valid[mime]:
        raise HTTPException(415, "The file does not match its media type")
    await room(session, id, lock=True)
    await session.refresh(row)
    if row.removed or not await session.get(CommunityMember, (id, account)):
        raise HTTPException(403, "Upload unavailable")
    used = await session.scalar(select(func.sum(CommunityMedia.size)).where(CommunityMedia.community_id == id)) or 0
    row_media = await session.get(CommunityMedia, post)
    if used - (row_media.size if row_media else 0) + len(data) > COMMUNITY_MEDIA_MAX:
        raise HTTPException(413, "Community attachment quota reached")
    if row_media is None:
        row_media = CommunityMedia(post_id=post, community_id=id)
        session.add(row_media)
    row_media.mime, row_media.data, row_media.size = mime, bytes(data), len(data)
    await session.commit()
    return {"media": True}


@router.get("/{id}/posts/{post}/media")
async def media(id: str, post: str, _: str = Depends(member_account), session: AsyncSession = Depends(get_session)):
    await post_row(session, id, post)
    row = await session.get(CommunityMedia, post)
    if not row:
        raise HTTPException(404, "Attachment unavailable")
    return Response(row.data, media_type=row.mime, headers={
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, no-store",
    })
