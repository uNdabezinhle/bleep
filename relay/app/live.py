"""Public BleepLive metadata and authenticated streaming controls."""

import asyncio
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import IntegrityError

from .accounts import guard_device
from .auth import require_mailbox
from .config import settings
from .db import get_session, SessionLocal
from .models import LiveBroadcast, LiveChannel, LiveChat, LiveFollow, LiveReport, LiveRestriction, Mailbox
from .rate import check
from .util import client_ip, new_id, require_region, utcnow

router = APIRouter(prefix="/v1/live")
Category = Literal["gaming", "music", "sports", "talk", "creative", "other"]
ACTIVE = ("starting", "live")
MAX_BYTES = 2 * 1024**3


def enabled():
    if not settings.bleep_live_enabled:
        raise HTTPException(404, "BleepLive is unavailable")


async def actor(request: Request, session: AsyncSession, required: bool = True):
    if not required and not request.headers.get("authorization"):
        return None
    principal = await require_mailbox(authorization=request.headers.get("authorization"))
    mailbox = await guard_device(principal, session)
    if not mailbox.account_id:
        raise HTTPException(403, "A linked Bleep account is required")
    return mailbox


def worker(authorization: str | None = Header(default=None)):
    enabled()
    secret = settings.bleep_live_worker_secret
    if len(secret) < 32 or not hmac.compare_digest(authorization or "", f"Bearer {secret}"):
        raise HTTPException(403, "Media worker required")


def listed_account(user, value):
    return bool(user and user.account_id in {item.strip() for item in value.split(",")})


def moderator(user, channel_id):
    return bool(user and (user.account_id == channel_id or listed_account(user, settings.bleep_live_moderators)))


def digest(value: str):
    return hashlib.sha256(value.encode()).hexdigest()


def current_date(value):
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


async def write_lock(session):
    if session.bind.dialect.name == "postgresql":
        await session.execute(text("SELECT pg_advisory_xact_lock(782445313)"))
    else:
        await session.execute(text("UPDATE live_channels SET suspended = suspended WHERE 1 = 0"))


def query():
    return select(LiveBroadcast, Mailbox.handle).join(LiveChannel, LiveChannel.account_id == LiveBroadcast.channel_id).join(
        Mailbox, (Mailbox.account_id == LiveChannel.account_id) & Mailbox.unlink_dead.is_(False)
    ).where(Mailbox.handle.is_not(None), LiveChannel.suspended.is_(False))


def preview_token(id, window=None):
    window = window if window is not None else int(utcnow().timestamp()) // 1800
    return hmac.new(settings.bleep_token_secret.encode(), f"live-preview:{id}:{window}".encode(), hashlib.sha256).hexdigest()


def valid_preview(id, token):
    window = int(utcnow().timestamp()) // 1800
    return any(hmac.compare_digest(preview_token(id, value), token) for value in (window, window - 1))


def render(row, handle, user=None):
    mine = bool(user and user.account_id == row.channel_id)
    origin = settings.bleep_live_origin.rstrip("/")
    playback = None
    if row.state == "live":
        playback = f"{origin}/watch/{row.id}/live/index.m3u8"
    elif row.replay == "published":
        playback = f"{origin}/watch/{row.id}/public/replay.mp4"
    elif row.replay == "ready" and mine:
        playback = f"{origin}/watch/{row.id}/{preview_token(row.id)}/replay.mp4"
    return {"id": row.id, "channel": handle, "title": row.title, "category": row.category,
            "state": row.state, "replay": row.replay, "mine": mine, "can_moderate": moderator(user, row.channel_id),
            "playback": playback, "paused": row.state == "live" and row.paused}


class BroadcastIn(BaseModel):
    title: str = Field(min_length=3, max_length=120)
    category: Category
    source: Literal["browser", "android", "obs"]
    record: bool = False


def ingest(row, secret):
    return {"id": row.id, "whip": f"{settings.bleep_live_origin.rstrip('/')}/ingest/{row.id}/whip",
            "rtmps": settings.bleep_live_rtmps.rstrip("/") + "/ingest",
            "key": f"{row.id}?key={secret}", "whip_token": secret}


@router.get("/status")
async def status(request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    if not settings.bleep_live_enabled:
        return {"enabled": False}
    user = await actor(request, session, False)
    return {"enabled": True, "can_broadcast": bool(user and user.handle and listed_account(user, settings.bleep_live_creators)),
            "authenticated": user is not None, "moderator": listed_account(user, settings.bleep_live_moderators)}


@router.get("/broadcasts")
async def browse(request: Request, q: str = Query("", max_length=120), category: Category | None = None,
                 view: Literal["live", "following", "replays", "mine"] = "live", offset: int = Query(0, ge=0, le=10000),
                 session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    check(f"live-browse:{client_ip(request)}", 240, window=60)
    user = await actor(request, session, view in ("following", "mine"))
    rows = query()
    if view == "mine":
        rows = rows.where(LiveBroadcast.channel_id == user.account_id)
    elif view == "replays":
        rows = rows.where(LiveBroadcast.replay == "published")
    else:
        rows = rows.where(LiveBroadcast.state == "live")
        if view == "following":
            rows = rows.join(LiveFollow, LiveFollow.channel_id == LiveBroadcast.channel_id).where(LiveFollow.account_id == user.account_id)
    if category:
        rows = rows.where(LiveBroadcast.category == category)
    if q.strip():
        search = q.strip().lower()
        rows = rows.where(or_(func.lower(LiveBroadcast.title).contains(search, autoescape=True),
                              Mailbox.handle.contains(search.removeprefix("@"), autoescape=True)))
    result = (await session.execute(rows.order_by(LiveBroadcast.created_at.desc(), LiveBroadcast.id.desc()).offset(offset).limit(24))).all()
    return {"items": [render(row, handle, user) for row, handle in result], "next": offset + 24 if len(result) == 24 else None}


@router.post("/broadcasts", status_code=201)
async def start(body: BroadcastIn, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    if not user.handle or not listed_account(user, settings.bleep_live_creators):
        raise HTTPException(403, "Broadcasting is limited to pilot creators with a published handle")
    if (len(settings.bleep_live_worker_secret) < 32 or not settings.bleep_live_origin.startswith("https://")
            or not settings.bleep_live_rtmps.startswith("rtmps://")):
        raise HTTPException(503, "The media host is not configured")
    if len(body.title.strip()) < 3:
        raise HTTPException(400, "Enter a broadcast title")
    check(f"live-start:{user.account_id}", 12, window=3600)
    await write_lock(session)
    channel = await session.get(LiveChannel, user.account_id)
    if channel is None:
        channel = LiveChannel(account_id=user.account_id)
        session.add(channel)
        await session.flush()
    if channel.suspended or channel.active_id:
        raise HTTPException(409, "Your channel already has a broadcast or is suspended")
    count = await session.scalar(select(func.count()).select_from(LiveBroadcast).where(LiveBroadcast.state.in_(ACTIVE)))
    if count >= settings.bleep_live_capacity:
        raise HTTPException(503, "The live host is at capacity")
    secret = secrets.token_urlsafe(32)
    now = utcnow()
    row = LiveBroadcast(id=new_id(16), channel_id=user.account_id, title=body.title.strip(), category=body.category,
                        source=body.source, state="starting", key_digest=digest(secret), record=body.record,
                        created_at=now, updated_at=now)
    channel.active_id = row.id
    session.add(row)
    await session.commit()
    return {**render(row, user.handle, user), **ingest(row, secret)}


async def visible(id, session, user=None):
    result = (await session.execute(query().where(LiveBroadcast.id == id))).first()
    if result:
        row, handle = result
        if row.state == "live" or row.replay == "published" or moderator(user, row.channel_id):
            return row, handle
    raise HTTPException(404, "Broadcast unavailable")


@router.get("/broadcasts/{id}")
async def get_broadcast(id: str, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session, False)
    row, handle = await visible(id, session, user)
    following = bool(user and await session.get(LiveFollow, (row.channel_id, user.account_id)))
    return {**render(row, handle, user), "following": following}


@router.post("/broadcasts/{id}/rotate")
async def rotate(id: str, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    await write_lock(session)
    row = await session.get(LiveBroadcast, id)
    if not row or row.channel_id != user.account_id or row.state != "starting" or row.publisher_id:
        raise HTTPException(409, "End the active stream before changing its key")
    secret = secrets.token_urlsafe(32)
    row.key_digest = digest(secret)
    row.updated_at = utcnow()
    await session.commit()
    return ingest(row, secret)


async def finish(session, row):
    row.state = "ended"
    row.key_digest = None
    row.publisher_id = None
    row.updated_at = utcnow()
    if row.record and row.replay == "none":
        row.replay = "processing"
    channel = await session.get(LiveChannel, row.channel_id)
    if channel and channel.active_id == row.id:
        channel.active_id = None


@router.post("/broadcasts/{id}/end")
async def end(id: str, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    await write_lock(session)
    row = await session.get(LiveBroadcast, id)
    if not row or not moderator(user, row.channel_id):
        raise HTTPException(404, "Broadcast unavailable")
    if row.state in ACTIVE:
        await finish(session, row)
        await session.commit()
    return {"ended": True}


class PauseIn(BaseModel):
    paused: bool


@router.put("/broadcasts/{id}/pause")
async def pause(id: str, body: PauseIn, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    await write_lock(session)
    row = await session.get(LiveBroadcast, id)
    if not row or row.channel_id != user.account_id:
        raise HTTPException(404, "Broadcast unavailable")
    if row.state not in ACTIVE or row.source == "obs":
        raise HTTPException(409, "This broadcast cannot be paused here")
    row.paused = body.paused
    await session.commit()
    return {"paused": row.paused}


@router.put("/broadcasts/{id}/follow")
@router.delete("/broadcasts/{id}/follow")
async def follow(id: str, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    row, _handle = await visible(id, session, user)
    key = (row.channel_id, user.account_id)
    existing = await session.get(LiveFollow, key)
    following = request.method == "PUT"
    try:
        if following and existing is None:
            session.add(LiveFollow(channel_id=key[0], account_id=key[1]))
        elif not following and existing is not None:
            await session.delete(existing)
        await session.commit()
    except IntegrityError:
        await session.rollback()
    return {"following": following}


@router.put("/broadcasts/{id}/replay")
@router.delete("/broadcasts/{id}/replay")
async def replay(id: str, request: Request, unpublish: bool = False, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    await write_lock(session)
    row = await session.get(LiveBroadcast, id)
    if not row or not moderator(user, row.channel_id):
        raise HTTPException(404, "Replay unavailable")
    if request.method == "PUT" and not unpublish:
        if row.channel_id != user.account_id or row.replay not in ("ready", "published"):
            raise HTTPException(409, "This replay is not ready")
        row.replay = "published"
    elif unpublish and row.replay == "published":
        row.replay = "ready"
        row.updated_at = utcnow()
    elif request.method == "DELETE" and row.state == "ended":
        row.replay = "deleted"
        row.recorded_bytes = 0
    else:
        raise HTTPException(409, "Replay unavailable")
    await session.commit()
    return {"replay": row.replay}


class MessageIn(BaseModel):
    text: str = Field(min_length=1, max_length=400)


@router.post("/broadcasts/{id}/chat", status_code=201)
async def say(id: str, body: MessageIn, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    if not user.handle:
        raise HTTPException(403, "Publish a handle to chat")
    check(f"live-chat:{user.account_id}", 12, window=30)
    row, _handle = await visible(id, session, user)
    if row.state != "live":
        raise HTTPException(409, "Chat is closed")
    restriction = await session.get(LiveRestriction, (row.channel_id, user.account_id))
    if restriction and (not restriction.expires_at or current_date(restriction.expires_at) > utcnow()):
        raise HTTPException(403, "This channel has restricted your chat access")
    if not body.text.strip():
        raise HTTPException(400, "Enter a message")
    item = LiveChat(id=new_id(16), broadcast_id=id, sender=user.account_id, text=body.text.strip(), created_at=utcnow())
    session.add(item)
    await session.commit()
    return {"id": item.id}


async def chat_rows(session, id):
    rows = (await session.execute(select(LiveChat, Mailbox.handle).join(
        Mailbox, (Mailbox.account_id == LiveChat.sender) & Mailbox.unlink_dead.is_(False)
    ).where(LiveChat.broadcast_id == id, LiveChat.removed.is_(False), Mailbox.handle.is_not(None))
      .order_by(LiveChat.created_at.desc(), LiveChat.id.desc()).limit(60))).all()
    return [{"id": item.id, "handle": handle, "text": item.text} for item, handle in reversed(rows)]


@router.websocket("/broadcasts/{id}/chat")
async def watch_chat(socket: WebSocket, id: str):
    if not settings.bleep_live_enabled:
        await socket.close(code=1008)
        return
    try:
        check(f"live-socket:{socket.client.host if socket.client else 'unknown'}", 50, window=60)
        async with SessionLocal() as session:
            await visible(id, session)
    except HTTPException:
        await socket.close(code=1008)
        return
    await socket.accept()
    previous = None
    try:
        while True:
            async with SessionLocal() as session:
                row, _handle = await visible(id, session)
                if row.state != "live":
                    await socket.close(code=1000)
                    return
                current = await chat_rows(session, id)
            if current != previous:
                await socket.send_json({"items": current})
                previous = current
            try:
                event = await asyncio.wait_for(socket.receive(), timeout=1.5)
                if event["type"] == "websocket.disconnect":
                    return
            except TimeoutError:
                pass
    except HTTPException:
        await socket.close(code=1008)
    except (WebSocketDisconnect, OSError):
        return


class ModerateIn(BaseModel):
    action: Literal["remove", "mute", "ban", "restore"]


@router.post("/broadcasts/{id}/chat/{message_id}/moderate")
async def moderate(id: str, message_id: str, body: ModerateIn, request: Request,
                   session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    row, _handle = await visible(id, session, user)
    item = await session.get(LiveChat, message_id)
    if not moderator(user, row.channel_id) or not item or item.broadcast_id != id:
        raise HTTPException(404, "Message unavailable")
    if body.action == "remove":
        item.removed = True
    elif body.action == "restore":
        await session.execute(delete(LiveRestriction).where(LiveRestriction.channel_id == row.channel_id, LiveRestriction.account_id == item.sender))
    elif item.sender != row.channel_id:
        await session.merge(LiveRestriction(channel_id=row.channel_id, account_id=item.sender,
                                            expires_at=utcnow() + timedelta(minutes=10) if body.action == "mute" else None))
    await session.commit()
    return {"ok": True}


class ReportIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)
    chat_id: str | None = Field(default=None, max_length=32)


@router.post("/broadcasts/{id}/report", status_code=201)
async def report(id: str, body: ReportIn, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    await visible(id, session, user)
    check(f"live-report:{user.account_id}", 10, window=3600)
    if body.chat_id:
        item = await session.get(LiveChat, body.chat_id)
        if not item or item.broadcast_id != id:
            raise HTTPException(404, "Message unavailable")
    session.add(LiveReport(id=new_id(16), broadcast_id=id, reporter=user.account_id, chat_id=body.chat_id,
                           reason=body.reason.strip(), created_at=utcnow()))
    await session.commit()
    return {"reported": True}


@router.get("/reports")
async def reports(request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    if not listed_account(user, settings.bleep_live_moderators):
        raise HTTPException(403, "Moderator access required")
    rows = (await session.scalars(select(LiveReport).where(LiveReport.resolved.is_(False)).order_by(LiveReport.created_at).limit(50))).all()
    return {"items": [{"id": item.id, "broadcast_id": item.broadcast_id, "chat_id": item.chat_id, "reason": item.reason} for item in rows]}


@router.delete("/reports/{id}")
async def resolve_report(id: str, request: Request, session: AsyncSession = Depends(get_session), _=Depends(require_region)):
    enabled()
    user = await actor(request, session)
    if not listed_account(user, settings.bleep_live_moderators):
        raise HTTPException(403, "Moderator access required")
    row = await session.get(LiveReport, id)
    if not row:
        raise HTTPException(404, "Report unavailable")
    row.resolved = True
    await session.commit()
    return {"resolved": True}


class MediaAuth(BaseModel):
    action: str
    path: str = ""
    protocol: str = ""
    id: str = Field(default="", max_length=80)
    query: str = ""
    token: str = ""


@router.post("/worker/authorize", dependencies=[Depends(worker)])
async def authorize(body: MediaAuth, session: AsyncSession = Depends(get_session)):
    if body.action == "read" and body.protocol == "rtsp":
        return {"ok": True}  # RTSP is accessible only on the dedicated media Docker network.
    if body.action != "publish" or body.protocol not in ("rtmp", "webrtc") or not body.id or not body.path.startswith("ingest/"):
        raise HTTPException(403, "Ingest unavailable")
    await write_lock(session)
    row = await session.get(LiveBroadcast, body.path.removeprefix("ingest/"))
    secret = body.token or parse_qs(body.query).get("key", [""])[0]
    if (not row or row.state not in ACTIVE or not row.key_digest or
        (row.state == "starting" and utcnow() - current_date(row.created_at) > timedelta(minutes=5)) or
        (row.source == "browser") != (body.protocol == "webrtc") or
        not hmac.compare_digest(row.key_digest, digest(secret)) or (row.publisher_id and row.publisher_id != body.id)):
        raise HTTPException(403, "Ingest unavailable")
    if not (await session.execute(query().where(LiveBroadcast.id == row.id))).first():
        raise HTTPException(403, "Ingest unavailable")
    row.publisher_id = body.id
    await session.commit()
    return {"ok": True}


@router.get("/worker/jobs", dependencies=[Depends(worker)])
async def jobs(session: AsyncSession = Depends(get_session)):
    await write_lock(session)
    now = utcnow()
    rows = (await session.execute(query().where(or_(LiveBroadcast.state.in_(ACTIVE),
                                                     LiveBroadcast.replay.in_(("processing", "ready", "published")))))).all()
    visible_ids = {row.id for row, _handle in rows}
    orphaned = (await session.scalars(select(LiveBroadcast).where(
        LiveBroadcast.state.in_(ACTIVE), LiveBroadcast.id.not_in(visible_ids)
    ))).all()
    for row in orphaned:
        await finish(session, row)
    items = []
    for row, _handle in rows:
        age = now - current_date(row.updated_at)
        if row.state in ACTIVE and (age > timedelta(hours=4) or
                (row.state == "starting" and now - current_date(row.created_at) > timedelta(minutes=5)) or
                (row.state == "live" and age > timedelta(seconds=35))):
            await finish(session, row)
        if row.replay == "ready" and age > timedelta(days=7):
            row.replay = "deleted"
            row.recorded_bytes = 0
        items.append({"id": row.id, "state": row.state, "record": row.record, "replay": row.replay,
                      "publisher_id": row.publisher_id})
    await session.commit()
    return {"items": items}


class EventIn(BaseModel):
    event: Literal["ready", "ended", "replay", "failed"]
    size: int = Field(default=0, ge=0, le=MAX_BYTES)


@router.post("/worker/jobs/{id}", dependencies=[Depends(worker)])
async def event(id: str, body: EventIn, session: AsyncSession = Depends(get_session)):
    await write_lock(session)
    row = await session.get(LiveBroadcast, id)
    if not row:
        raise HTTPException(404, "Broadcast unavailable")
    if body.event == "ready" and row.state in ACTIVE and row.publisher_id:
        if utcnow() - current_date(row.created_at) >= timedelta(hours=4):
            await finish(session, row)
        else:
            row.state = "live"
            row.updated_at = utcnow()
    elif body.event == "ended" and row.state in ACTIVE:
        await finish(session, row)
    elif row.state == "ended" and row.replay == "processing" and body.event in ("replay", "failed"):
        usage = await session.scalar(select(func.sum(LiveBroadcast.recorded_bytes)).where(LiveBroadcast.channel_id == row.channel_id))
        row.replay = "ready" if body.event == "replay" and 0 < body.size <= MAX_BYTES - (usage or 0) else "failed"
        row.recorded_bytes = body.size if row.replay == "ready" else 0
        row.updated_at = utcnow()
    await session.commit()
    return {"state": row.state, "replay": row.replay}


@router.get("/worker/playback/{id}/{access}", dependencies=[Depends(worker)])
async def playback(id: str, access: str, session: AsyncSession = Depends(get_session)):
    found = (await session.execute(query().where(LiveBroadcast.id == id))).first()
    if found:
        row, _handle = found
        if ((access == "live" and row.state == "live") or (access == "public" and row.replay == "published") or
                (row.replay == "ready" and valid_preview(row.id, access))):
            return {"ok": True}
    raise HTTPException(403, "Playback unavailable")
