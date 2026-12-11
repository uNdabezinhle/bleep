"""Account login, devices, sealed history, and the handle directory.

The identity private key is not accepted here.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import smtplib
import ssl
from datetime import datetime, timedelta, timezone

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from sqlalchemy import and_, delete, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import IntegrityError

from .account_email import CONFIRM_ADDRESS, RESET_PASSWORD, AccountEmail, build_account_email, build_restore_email
from .auth import Principal, consume_challenge, mint_account_token, mint_token, parse_account_token, require_mailbox
from .b64 import b64d, b64e
from .config import settings
from .crypto import auth_message, verify_ed25519
from .db import get_session
from .models import Account, ConfirmToken, Device, DeviceLink, Envelope, HistoryBlob, HistoryExtra, HistoryFile, Mailbox, OneTimePrekey, PendingHandle, ResetToken, RestoreChallenge, VaultBackup
from .rate import check
from .util import HANDLE_RE, client_ip, hour_band, identity_fields, new_id, require_region, utcnow, valid_mailbox_id

router = APIRouter()
_ph = PasswordHasher()
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SAME_LOGIN = "Email or password is wrong."
RESET_COPY = "If that inbox is ours, a link is on its way."
RESET_OFF = "Password reset mail is not configured on this box."
CONFIRM_OFF = "This address was not confirmed because reset mail is not configured on this box."
CONFIRM_SENT = "Check the inbox to confirm this address."
ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,80}$")


class AccountIn(BaseModel):
    email: str
    password: str = Field(min_length=8, max_length=200)


class SignupIn(AccountIn):
    username: str | None = Field(default=None, max_length=64)


async def lock_handle_claim(session: AsyncSession, handle: str) -> None:
    if session.bind.dialect.name == "postgresql":
        await session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:handle))"), {"handle": "bleep-handle:" + handle})
    else:
        # Promote the SQLite transaction to a writer before checking both tables.
        await session.execute(text("UPDATE accounts SET id = id WHERE 1 = 0"))


async def handle_reserved(session: AsyncSession, handle: str) -> bool:
    return await session.scalar(select(PendingHandle.account_id).where(PendingHandle.handle == handle)) is not None


class FreshStartIn(BaseModel):
    mailbox_id: str
    password: str = Field(min_length=8, max_length=200)
    confirmation: str = Field(max_length=32)


class DeviceIn(BaseModel):
    label: str = Field(default="browser", max_length=64)
    mailbox_id: str
    nonce: str
    signature_b64: str
    link_id: str | None = Field(default=None, max_length=32)
    fresh_start: FreshStartIn | None = None


class VaultBackupIn(BaseModel):
    credential_id: str = Field(min_length=1, max_length=1400, pattern=r"^[A-Za-z0-9_-]+$")
    salt: str = Field(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]+$")
    nonce: str = Field(min_length=16, max_length=16, pattern=r"^[A-Za-z0-9_-]+$")
    ciphertext: str = Field(min_length=43, max_length=8192, pattern=r"^[A-Za-z0-9_-]+$")
    expected_nonce: str | None = Field(default=None, min_length=16, max_length=16, pattern=r"^[A-Za-z0-9_-]+$")


class DeviceLinkIn(BaseModel):
    recipient_key: str = Field(max_length=64)


class DeviceLinkTransfer(BaseModel):
    transfer: str = Field(min_length=1, max_length=8192)


class PasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=200)


class RecoverIn(BaseModel):
    email: str


class RecoverCompleteIn(BaseModel):
    token: str
    password: str = Field(min_length=8, max_length=200)


class HistoryIn(BaseModel):
    generation: int = Field(ge=1)
    nonce_b64: str
    blob_b64: str


class CloseIn(BaseModel):
    password: str


class ConfirmIn(BaseModel):
    token: str


class FileIn(BaseModel):
    nonce_b64: str
    blob_b64: str
    mime: str = "application/octet-stream"
    name: str = "file"


class ExtraIn(BaseModel):
    generation: int = Field(ge=1)
    nonce_b64: str
    blob_b64: str


EXTRA_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def _email(value: str) -> str:
    email = value.strip().lower()
    if not EMAIL_RE.match(email) or len(email) > 254:
        raise HTTPException(status_code=400, detail="bad email")
    return email


def _hash_cred(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def require_account(authorization: str | None = Header(default=None)) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="account token required")
    token, _ = _restore_credentials(authorization)
    return parse_account_token(token)


def _restore_credentials(authorization: str | None) -> tuple[str, str]:
    value = (authorization or "").partition(" ")[2].strip()
    token, _, proof = value.partition("~")
    return token, proof


def _restore_digest(kind: str, *parts: str) -> str:
    body = "|".join(("bleep-restore-v1", kind, *parts)).encode()
    return hmac.new(settings.bleep_token_secret.encode(), body, hashlib.sha256).hexdigest()


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


async def _require_restore(session: AsyncSession, account_id: str, mailbox_id: str,
                           authorization: str | None) -> RestoreChallenge | None:
    if not settings.bleep_restore_otp_enabled:
        return None
    token, proof = _restore_credentials(authorization)
    row = await session.get(RestoreChallenge, account_id)
    attempt = _hash_cred(token)
    if (not row or row.mailbox_id != mailbox_id or row.attempt != attempt or _aware(row.expires_at) <= utcnow()
            or not row.proof_digest or not proof or
            not hmac.compare_digest(row.proof_digest, _restore_digest("proof", account_id, mailbox_id, attempt, proof))):
        raise HTTPException(status_code=403, detail="Verify your email to restore this mailbox.")
    return row


async def guard_device(principal: Principal, session: AsyncSession) -> Mailbox:
    box = await session.get(Mailbox, principal.mailbox_id)
    if not box or box.unlink_dead:
        raise HTTPException(status_code=401, detail="unknown mailbox")
    if box.account_id and not principal.device_id:
        raise HTTPException(status_code=401, detail="device credential required")
    if principal.device_id:
        dev = await session.get(Device, principal.device_id)
        if not dev or dev.account_id != box.account_id:
            raise HTTPException(status_code=401, detail="device revoked")
        if dev.erase_requested:
            raise HTTPException(status_code=403, detail="erase")
        if dev.revoked:
            raise HTTPException(status_code=401, detail="device revoked")
    return box


def smtp_configured() -> bool:
    return bool(settings.smtp_host and settings.smtp_from)


def _send_link(email: str, template: AccountEmail, link: str) -> None:
    msg = build_account_email(settings.smtp_from, email, template, link)
    _deliver_email(msg)


def _deliver_email(msg) -> None:
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as smtp:
        smtp.starttls(context=ssl.create_default_context())
        if settings.smtp_user:
            smtp.login(settings.smtp_user, settings.smtp_pass)
        smtp.send_message(msg)


def _send_reset(email: str, token: str) -> None:
    link = f"{settings.bleep_public_origin.rstrip('/')}/register?reset={token}"
    _send_link(email, RESET_PASSWORD, link)


@router.post("/v1/accounts", status_code=201)
async def create_account(
    body: SignupIn,
    request: Request,
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    check(f"acct:{client_ip(request)}", 20, window=3600)
    email = _email(body.email)
    handle = body.username.strip().lower().removeprefix("@") if body.username is not None else f"bleep_{secrets.token_hex(6)}"
    if not HANDLE_RE.fullmatch(handle):
        raise HTTPException(status_code=400, detail="Use 3 to 24 characters, starting with a letter. Use letters, digits, or underscores.")
    await lock_handle_claim(session, handle)
    if await handle_reserved(session, handle) or await session.scalar(select(Mailbox.id).where(Mailbox.handle == handle)):
        raise HTTPException(status_code=409, detail="username taken")
    taken = await session.scalar(select(Account).where(Account.email == email))
    if taken:
        raise HTTPException(status_code=409, detail="email taken")
    confirmed = not smtp_configured()
    row = Account(
        id=new_id(16),
        email=email,
        password_hash=_ph.hash(body.password),
        email_confirmed=confirmed,
        created_at=utcnow(),
    )
    session.add(row)
    await session.flush()
    session.add(PendingHandle(account_id=row.id, handle=handle))
    mail = "unconfigured"
    detail = CONFIRM_OFF
    if not confirmed:
        token = secrets.token_urlsafe(32)
        session.add(
            ConfirmToken(
                id=new_id(16),
                account_id=row.id,
                token_hash=_hash_cred(token),
                expires_at=utcnow() + timedelta(minutes=30),
                used=False,
            )
        )
        mail = "sent"
        detail = CONFIRM_SENT
    await session.commit()
    if mail == "sent":
        link = f"{settings.bleep_public_origin.rstrip('/')}/register?confirm={token}"
        try:
            _send_link(row.email, CONFIRM_ADDRESS, link)
        except Exception:
            pass
    return {
        "account_id": row.id,
        "account_token": mint_account_token(row.id),
        "email_confirmed": confirmed,
        "mail": mail,
        "detail": detail,
    }


@router.post("/v1/accounts/login")
async def login_account(
    body: AccountIn,
    request: Request,
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    check(f"login:{client_ip(request)}", 30, window=600)
    identifier = body.email.strip().lower()
    handle = identifier.removeprefix("@")
    if HANDLE_RE.fullmatch(handle):
        row = await session.scalar(
            select(Account)
            .outerjoin(Mailbox, and_(Mailbox.account_id == Account.id, Mailbox.unlink_dead.is_(False)))
            .outerjoin(PendingHandle, PendingHandle.account_id == Account.id)
            .where(or_(Mailbox.handle == handle, PendingHandle.handle == handle))
        )
    else:
        row = await session.scalar(select(Account).where(Account.email == _email(identifier)))
    if not row:
        raise HTTPException(status_code=401, detail=SAME_LOGIN)
    try:
        _ph.verify(row.password_hash, body.password)
    except VerifyMismatchError:
        raise HTTPException(status_code=401, detail=SAME_LOGIN) from None
    box = await session.scalar(select(Mailbox).where(Mailbox.account_id == row.id, Mailbox.unlink_dead.is_(False)))
    prior_mailbox = box or await session.scalar(select(Mailbox.id).where(Mailbox.account_id == row.id).limit(1))
    return {
        "account_id": row.id,
        "account_token": mint_account_token(row.id),
        "mailbox_id": box.id if box else None,
        "email": row.email,
        "restore_otp_required": settings.bleep_restore_otp_enabled and box is not None,
        "setup_pending": row.email_confirmed and prior_mailbox is None,
        "email_confirmed": row.email_confirmed,
    }


class RestoreCodeIn(BaseModel):
    code: str = Field(pattern=r"^[0-9]{6}$")


async def _restore_owner(account_id: str, session: AsyncSession):
    if not settings.bleep_restore_otp_enabled:
        raise HTTPException(status_code=404, detail="Email verification unavailable")
    await session.execute(update(Account).where(Account.id == account_id).values(id=account_id))
    account = await session.get(Account, account_id)
    box = await session.scalar(select(Mailbox).where(Mailbox.account_id == account_id, Mailbox.unlink_dead.is_(False)))
    if not account or not account.email_confirmed or not box:
        raise HTTPException(status_code=404, detail="Active mailbox required")
    return account, box


@router.post("/v1/accounts/restore-code", status_code=204)
async def send_restore_code(
    request: Request,
    authorization: str | None = Header(default=None),
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    check(f"restore-send-ip:{client_ip(request)}", 15, window=600)
    check(f"restore-send:{account_id}", 5, window=600)
    account, box = await _restore_owner(account_id, session)
    if not smtp_configured():
        raise HTTPException(status_code=503, detail="Verification email is unavailable.")
    now = utcnow()
    previous = await session.get(RestoreChallenge, account_id)
    if previous and _aware(previous.created_at) + timedelta(seconds=60) > now:
        raise HTTPException(status_code=429, detail="Wait 60 seconds before requesting another code.")
    attempt = _hash_cred(_restore_credentials(authorization)[0])
    code = f"{secrets.randbelow(1_000_000):06d}"
    try:
        await run_in_threadpool(_deliver_email, build_restore_email(settings.smtp_from, account.email, code))
    except (OSError, smtplib.SMTPException):
        raise HTTPException(status_code=503, detail="Verification email could not be sent.") from None
    row = previous or RestoreChallenge(account_id=account_id)
    row.mailbox_id = box.id
    row.attempt = attempt
    row.code_digest = _restore_digest("code", account_id, box.id, attempt, code)
    row.proof_digest = None
    row.failures = 0
    row.created_at = now
    row.expires_at = now + timedelta(minutes=10)
    session.add(row)
    await session.commit()


@router.post("/v1/accounts/restore-code/verify")
async def verify_restore_code(
    body: RestoreCodeIn,
    request: Request,
    response: Response,
    authorization: str | None = Header(default=None),
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    check(f"restore-verify-ip:{client_ip(request)}", 40, window=600)
    _, box = await _restore_owner(account_id, session)
    token, _ = _restore_credentials(authorization)
    attempt = _hash_cred(token)
    row = await session.get(RestoreChallenge, account_id)
    error = HTTPException(status_code=400, detail="Code invalid or expired. Request a new code.")
    if (not row or row.attempt != attempt or row.mailbox_id != box.id or row.proof_digest
            or _aware(row.expires_at) <= utcnow() or row.failures >= 5):
        raise error
    if not hmac.compare_digest(row.code_digest, _restore_digest("code", account_id, box.id, attempt, body.code)):
        row.failures += 1
        await session.commit()
        raise error
    proof = secrets.token_urlsafe(32)
    row.proof_digest = _restore_digest("proof", account_id, box.id, attempt, proof)
    row.expires_at = utcnow() + timedelta(minutes=10)
    await session.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"account_token": f"{token}~{proof}"}


@router.get("/v1/accounts/vault-backup")
async def get_vault_backup(
    authorization: str | None = Header(default=None),
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    if settings.bleep_restore_otp_enabled:
        mailbox_id = await session.scalar(select(Mailbox.id).where(Mailbox.account_id == account_id, Mailbox.unlink_dead.is_(False)))
        if mailbox_id:
            await _require_restore(session, account_id, mailbox_id, authorization)
    row = await session.get(VaultBackup, account_id)
    if not row:
        return {"backup": None}
    box = await session.get(Mailbox, row.mailbox_id)
    if not box or box.unlink_dead or box.account_id != account_id:
        return {"backup": None}
    return {"backup": {
        "mailbox_id": row.mailbox_id, "credential_id": row.credential_id,
        "salt": row.salt, "nonce": row.nonce, "ciphertext": row.ciphertext,
    }}


@router.get("/v1/accounts/vault-backup/status")
async def vault_backup_status(
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    row = await session.get(VaultBackup, box.account_id) if box.account_id else None
    active = row if row and row.mailbox_id == box.id else None
    if settings.bleep_recovery_key_enabled:
        return {"ready": active is not None, "allows_recovery_key": True,
                "method": "recovery-key" if active and active.credential_id == "recovery-key-v1" else None,
                "version": active.nonce if active else None}
    if active and active.credential_id == "recovery-key-v1":
        return {"ready": True, "method": "recovery-key"}
    return {"ready": active is not None}


async def _lock_backup_owner(principal: Principal, session: AsyncSession) -> str:
    box = await guard_device(principal, session)
    account_id = box.account_id
    if not account_id:
        raise HTTPException(status_code=403, detail="linked device required")
    await session.execute(update(Account).where(Account.id == account_id).values(id=account_id))
    session.expire_all()
    box = await guard_device(principal, session)
    if box.account_id != account_id:
        raise HTTPException(status_code=409, detail="mailbox changed")
    return account_id


@router.put("/v1/accounts/vault-backup", status_code=204)
async def put_vault_backup(
    body: VaultBackupIn,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    if body.credential_id == "recovery-key-v1" and not settings.bleep_recovery_key_enabled:
        raise HTTPException(status_code=403, detail="Recovery key setup is unavailable")
    account_id = await _lock_backup_owner(principal, session)
    row = await session.get(VaultBackup, account_id)
    payload = body.model_dump(exclude={"expected_nonce"})
    if row:
        if (body.credential_id != "recovery-key-v1" or row.mailbox_id != principal.mailbox_id
                or body.expected_nonce != row.nonce or body.nonce == row.nonce):
            raise HTTPException(status_code=409, detail="The backup changed. Refresh before replacing it.")
        for field, value in payload.items():
            setattr(row, field, value)
    elif body.expected_nonce is not None:
        raise HTTPException(status_code=409, detail="The backup changed. Refresh before replacing it.")
    else:
        session.add(VaultBackup(account_id=account_id, mailbox_id=principal.mailbox_id, **payload))
    await session.commit()


@router.delete("/v1/accounts/vault-backup", status_code=204)
async def delete_vault_backup(
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    account_id = await _lock_backup_owner(principal, session)
    await session.execute(delete(VaultBackup).where(VaultBackup.account_id == account_id))
    await session.commit()


@router.post("/v1/accounts/device-links", status_code=201)
async def create_device_link(
    body: DeviceLinkIn,
    authorization: str | None = Header(default=None),
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    check(f"device-link:{account_id}", 12, window=600)
    try:
        if len(b64d(body.recipient_key)) != 32 or b64e(b64d(body.recipient_key)) != body.recipient_key:
            raise ValueError()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="invalid pairing key") from exc
    box = await session.scalar(select(Mailbox).where(Mailbox.account_id == account_id, Mailbox.unlink_dead.is_(False)))
    account = await session.get(Account, account_id)
    if not box or not account or not account.email_confirmed:
        raise HTTPException(status_code=404, detail="active mailbox required")
    await _require_restore(session, account_id, box.id, authorization)
    link = DeviceLink(id=new_id(16), account_id=account_id, mailbox_id=box.id,
                      recipient_key=body.recipient_key, expires_at=utcnow() + timedelta(minutes=5))
    session.add(link)
    await session.commit()
    return {"id": link.id, "mailbox_id": box.id, "identity_key": b64e(box.identity_ed25519)}


def _active_link(link_id: str, account_id: str):
    return (
        DeviceLink.id == link_id,
        DeviceLink.account_id == account_id,
        DeviceLink.expires_at > utcnow(),
    )


@router.get("/v1/accounts/device-links/{link_id}")
async def get_device_link(
    link_id: str,
    authorization: str | None = Header(default=None),
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    link = await session.scalar(select(DeviceLink).where(*_active_link(link_id, account_id)))
    if not link:
        raise HTTPException(status_code=404, detail="pairing request expired or cancelled")
    await _require_restore(session, account_id, link.mailbox_id, authorization)
    return {"transfer": link.transfer}


@router.put("/v1/accounts/device-links/{link_id}/{recipient_key}", status_code=204)
async def approve_device_link(
    link_id: str,
    recipient_key: str,
    body: DeviceLinkTransfer,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    if not box.account_id:
        raise HTTPException(status_code=403, detail="linked device required")
    result = await session.execute(
        update(DeviceLink).where(
            *_active_link(link_id, box.account_id),
            DeviceLink.mailbox_id == box.id,
            DeviceLink.recipient_key == recipient_key,
            DeviceLink.transfer.is_(None),
        ).values(transfer=body.transfer)
    )
    if not result.rowcount:
        raise HTTPException(status_code=409, detail="pairing request unavailable")
    await session.commit()


@router.delete("/v1/accounts/device-links/{link_id}", status_code=204)
async def delete_device_link(
    link_id: str,
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    await session.execute(delete(DeviceLink).where(DeviceLink.id == link_id, DeviceLink.account_id == account_id))
    await session.commit()


@router.post("/v1/accounts/password")
async def change_password(
    body: PasswordIn,
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    row = await session.get(Account, account_id)
    if not row:
        raise HTTPException(status_code=401, detail=SAME_LOGIN)
    try:
        _ph.verify(row.password_hash, body.current_password)
    except VerifyMismatchError:
        raise HTTPException(status_code=401, detail=SAME_LOGIN) from None
    row.password_hash = _ph.hash(body.new_password)
    await session.commit()
    return {"ok": True}


@router.post("/v1/accounts/devices", status_code=201)
async def add_device(
    body: DeviceIn,
    authorization: str | None = Header(default=None),
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    # Serialize first-device enrollment, including on SQLite.
    await session.execute(update(Account).where(Account.id == account_id).values(id=account_id))
    account = await session.get(Account, account_id)
    if not account or not account.email_confirmed:
        raise HTTPException(status_code=403, detail="confirm email")
    valid_mailbox_id(body.mailbox_id)
    box = await session.get(Mailbox, body.mailbox_id)
    if not box or box.unlink_dead:
        raise HTTPException(status_code=401, detail="unknown mailbox")
    if box.account_id and box.account_id != account_id:
        raise HTTPException(status_code=409, detail="mailbox linked elsewhere")
    old_box = None
    if body.fresh_start:
        reset = body.fresh_start
        if reset.confirmation != "START FRESH" or body.link_id or box.account_id is not None:
            raise HTTPException(status_code=400, detail="invalid fresh start request")
        try:
            _ph.verify(account.password_hash, reset.password)
        except VerifyMismatchError:
            raise HTTPException(status_code=401, detail=SAME_LOGIN) from None
        old_box = await session.get(Mailbox, reset.mailbox_id)
        if not old_box or old_box.unlink_dead or old_box.account_id != account_id:
            raise HTTPException(status_code=409, detail="mailbox changed; sign in again")
    elif box.account_id is None:
        linked = await session.scalar(select(Mailbox.id).where(Mailbox.account_id == account_id).limit(1))
        if linked is not None:
            raise HTTPException(status_code=409, detail="account already has a mailbox")
    restore = None
    if old_box or box.account_id:
        restore = await _require_restore(session, account_id, (old_box or box).id, authorization)
    try:
        sig = b64d(body.signature_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="bad b64") from exc
    if not consume_challenge(body.nonce):
        raise HTTPException(status_code=401, detail="challenge expired")
    if not verify_ed25519(box.identity_ed25519, auth_message(body.mailbox_id, body.nonce), sig):
        raise HTTPException(status_code=401, detail="bad signature")
    if body.link_id:
        consumed = await session.execute(delete(DeviceLink).where(
            *_active_link(body.link_id, account_id),
            DeviceLink.mailbox_id == box.id,
            DeviceLink.transfer.is_not(None),
        ))
        if not consumed.rowcount:
            raise HTTPException(status_code=409, detail="pairing request unavailable")
    if old_box:
        handle = old_box.handle
        old_box.handle = None
        old_box.unlink_dead = True
        old_box.account_id = None
        old_box.bytes_in_flight = 0
        await session.execute(delete(OneTimePrekey).where(OneTimePrekey.mailbox_id == old_box.id))
        await session.execute(delete(Envelope).where(Envelope.dest_mailbox_id == old_box.id))
        for model in (Device, DeviceLink, HistoryBlob, HistoryFile, HistoryExtra, VaultBackup):
            await session.execute(delete(model).where(model.account_id == account_id))
        await session.flush()
        box.handle = handle
    pending_handle = await session.get(PendingHandle, account_id)
    if pending_handle is not None:
        box.handle = pending_handle.handle
        await session.delete(pending_handle)
    box.account_id = account_id
    credential = secrets.token_urlsafe(32)
    dev = Device(
        id=new_id(16),
        account_id=account_id,
        label=body.label.strip() or "browser",
        credential_hash=_hash_cred(credential),
        created_band=hour_band(),
        revoked=False,
        erase_requested=False,
    )
    session.add(dev)
    if restore is not None:
        restore.proof_digest = None
        restore.failures = 5
    from .shortid import assign_short_id

    short_id = await assign_short_id(session, box)
    await session.commit()
    return {
        "device_id": dev.id,
        "device_credential": credential,
        "token": mint_token(box.id, dev.id),
        "mailbox_id": box.id,
        "short_id": short_id,
        "handle": box.handle,
    }


@router.get("/v1/accounts/devices")
async def list_devices(
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    if not box.account_id:
        return []
    rows = (
        await session.scalars(select(Device).where(Device.account_id == box.account_id))
    ).all()
    return [
        {
            "device_id": d.id,
            "label": d.label,
            "created_band": d.created_band,
            "revoked": d.revoked,
            "erase_requested": d.erase_requested,
            "this_device": d.id == principal.device_id,
        }
        for d in rows
    ]


@router.post("/v1/accounts/devices/{device_id}/revoke")
async def revoke_device(
    device_id: str,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    dev = await session.get(Device, device_id)
    if not dev or dev.account_id != box.account_id:
        raise HTTPException(status_code=404, detail="no device")
    dev.revoked = True
    await session.commit()
    return {"ok": True}


@router.post("/v1/accounts/devices/{device_id}/erase")
async def erase_device_remote(
    device_id: str,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    dev = await session.get(Device, device_id)
    if not dev or dev.account_id != box.account_id:
        raise HTTPException(status_code=404, detail="no device")
    dev.revoked = True
    dev.erase_requested = True
    await session.commit()
    return {"ok": True, "note": "The wipe runs when that device next contacts this box."}


@router.post("/v1/accounts/recover")
async def recover(
    body: RecoverIn,
    request: Request,
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    check(f"recover:{client_ip(request)}", 10, window=3600)
    if not smtp_configured():
        return {"ok": True, "mail": "unconfigured", "detail": RESET_OFF}
    email = body.email.strip().lower()
    row = await session.scalar(select(Account).where(Account.email == email)) if EMAIL_RE.match(email) else None
    if row:
        token = secrets.token_urlsafe(32)
        session.add(
            ResetToken(
                id=new_id(16),
                account_id=row.id,
                token_hash=_hash_cred(token),
                expires_at=utcnow() + timedelta(minutes=30),
                used=False,
            )
        )
        await session.commit()
        try:
            _send_reset(row.email, token)
        except Exception:
            pass
    return {"ok": True, "mail": "sent", "detail": RESET_COPY}


@router.post("/v1/accounts/recover/complete")
async def recover_complete(
    body: RecoverCompleteIn,
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    digest = _hash_cred(body.token)
    row = await session.scalar(select(ResetToken).where(ResetToken.token_hash == digest, ResetToken.used.is_(False)))
    exp = row.expires_at if row else None
    if exp is not None and exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if not row or exp is None or exp < utcnow():
        raise HTTPException(status_code=400, detail="reset link expired")
    account = await session.get(Account, row.account_id)
    if not account:
        raise HTTPException(status_code=400, detail="reset link expired")
    account.password_hash = _ph.hash(body.password)
    row.used = True
    await session.commit()
    return {"ok": True}


@router.get("/v1/history")
async def get_history(
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    if not box.account_id:
        raise HTTPException(status_code=404, detail="no history")
    row = await session.get(HistoryBlob, box.account_id)
    if not row:
        return {"generation": 0}
    return {
        "generation": row.generation,
        "nonce_b64": b64e(row.nonce),
        "blob_b64": b64e(row.blob),
    }


@router.put("/v1/history")
async def put_history(
    body: HistoryIn,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    if not box.account_id or not principal.device_id:
        raise HTTPException(status_code=401, detail="device credential required")
    try:
        nonce = b64d(body.nonce_b64)
        blob = b64d(body.blob_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="bad b64") from exc
    if len(nonce) != 12 or len(blob) > settings.bleep_envelope_max_bytes:
        raise HTTPException(status_code=400, detail="bad history")
    row = await session.get(HistoryBlob, box.account_id)
    if body.generation != (row.generation if row else 0) + 1:
        raise HTTPException(status_code=409, detail="stale generation")
    now = utcnow()
    if row:
        changed = await session.execute(update(HistoryBlob).where(
            HistoryBlob.account_id == box.account_id, HistoryBlob.generation == body.generation - 1,
        ).values(generation=body.generation, nonce=nonce, blob=blob, size_bytes=len(blob), updated_at=now))
        if not changed.rowcount:
            raise HTTPException(status_code=409, detail="stale generation")
    else:
        session.add(
            HistoryBlob(
                account_id=box.account_id,
                generation=body.generation,
                nonce=nonce,
                blob=blob,
                size_bytes=len(blob),
                updated_at=now,
            )
        )
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(status_code=409, detail="stale generation") from None
    return {"generation": body.generation}


@router.get("/v1/directory")
async def directory(
    q: str = "",
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    await guard_device(principal, session)
    check(f"dir:{principal.mailbox_id}", 60, window=600)
    query = q.strip().lower()
    if len(query) < 2 or not re.fullmatch(r"[a-z0-9_]+", query):
        return []
    rows = (
        await session.scalars(
            select(Mailbox)
            .where(
                Mailbox.handle.is_not(None),
                Mailbox.unlink_dead.is_(False),
                Mailbox.handle.startswith(query, autoescape=True),
            )
            .limit(20)
        )
    ).all()
    return [
        {
            "handle": box.handle,
            "mailbox_id": box.id,
            **identity_fields(box),
        }
        for box in rows
        if box.handle
    ]


def _sealed(nonce_b64: str, blob_b64: str) -> tuple[bytes, bytes]:
    try:
        nonce = b64d(nonce_b64)
        blob = b64d(blob_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="bad b64") from exc
    if len(nonce) != 12 or len(blob) > settings.bleep_envelope_max_bytes:
        raise HTTPException(status_code=400, detail="bad blob")
    return nonce, blob


def _live_account(box: Mailbox, principal: Principal) -> str:
    if not box.account_id or not principal.device_id:
        raise HTTPException(status_code=401, detail="device credential required")
    return box.account_id


@router.post("/v1/accounts/close")
async def close_account(
    body: CloseIn,
    account_id: str = Depends(require_account),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    row = await session.get(Account, account_id)
    if not row:
        raise HTTPException(status_code=401, detail=SAME_LOGIN)
    try:
        _ph.verify(row.password_hash, body.password)
    except VerifyMismatchError:
        raise HTTPException(status_code=401, detail=SAME_LOGIN) from None
    boxes = (await session.scalars(select(Mailbox).where(Mailbox.account_id == account_id))).all()
    for box in boxes:
        box.unlink_dead = True
        box.handle = None
        box.account_id = None
        box.bytes_in_flight = 0
        await session.execute(delete(OneTimePrekey).where(OneTimePrekey.mailbox_id == box.id))
        await session.execute(delete(Envelope).where(Envelope.dest_mailbox_id == box.id))
    await session.execute(delete(Device).where(Device.account_id == account_id))
    await session.execute(delete(DeviceLink).where(DeviceLink.account_id == account_id))
    await session.execute(delete(VaultBackup).where(VaultBackup.account_id == account_id))
    await session.execute(delete(ResetToken).where(ResetToken.account_id == account_id))
    await session.execute(delete(ConfirmToken).where(ConfirmToken.account_id == account_id))
    await session.execute(delete(HistoryBlob).where(HistoryBlob.account_id == account_id))
    await session.execute(delete(HistoryFile).where(HistoryFile.account_id == account_id))
    await session.execute(delete(HistoryExtra).where(HistoryExtra.account_id == account_id))
    await session.delete(row)
    await session.commit()
    return {"ok": True}


@router.post("/v1/accounts/confirm")
async def confirm_account(
    body: ConfirmIn,
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    digest = _hash_cred(body.token)
    row = await session.scalar(
        select(ConfirmToken).where(ConfirmToken.token_hash == digest, ConfirmToken.used.is_(False))
    )
    exp = row.expires_at if row else None
    if exp is not None and exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if not row or exp is None or exp < utcnow():
        raise HTTPException(status_code=400, detail="confirm link expired")
    account = await session.get(Account, row.account_id)
    if not account:
        raise HTTPException(status_code=400, detail="confirm link expired")
    account.email_confirmed = True
    row.used = True
    await session.commit()
    return {"ok": True}


@router.put("/v1/history/files/{file_id}")
async def put_history_file(
    file_id: str,
    body: FileIn,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    account_id = _live_account(box, principal)
    if not ID_RE.fullmatch(file_id):
        raise HTTPException(status_code=400, detail="bad id")
    nonce, blob = _sealed(body.nonce_b64, body.blob_b64)
    mime = (body.mime or "application/octet-stream").replace("\n", "")[:128] or "application/octet-stream"
    name = (body.name or "file").replace("\n", "")[:200] or "file"
    row = await session.get(HistoryFile, (account_id, file_id))
    if row:
        row.nonce = nonce
        row.blob = blob
        row.size_bytes = len(blob)
        row.mime = mime
        row.name = name
    else:
        session.add(
            HistoryFile(
                account_id=account_id,
                file_id=file_id,
                nonce=nonce,
                blob=blob,
                size_bytes=len(blob),
                mime=mime,
                name=name,
            )
        )
    await session.commit()
    return {"ok": True}


@router.get("/v1/history/files/{file_id}")
async def get_history_file(
    file_id: str,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    if not box.account_id:
        raise HTTPException(status_code=404, detail="no file")
    if not ID_RE.fullmatch(file_id):
        raise HTTPException(status_code=400, detail="bad id")
    row = await session.get(HistoryFile, (box.account_id, file_id))
    if not row:
        raise HTTPException(status_code=404, detail="no file")
    return {
        "nonce_b64": b64e(row.nonce),
        "blob_b64": b64e(row.blob),
        "mime": row.mime,
        "name": row.name,
    }


@router.get("/v1/history/extras")
async def list_history_extras(
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    if not box.account_id:
        return []
    rows = (
        await session.scalars(select(HistoryExtra).where(HistoryExtra.account_id == box.account_id))
    ).all()
    return [{"id": row.extra_id, "generation": row.generation} for row in rows]


@router.get("/v1/history/extras/{extra_id}")
async def get_history_extra(
    extra_id: str,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    if not box.account_id:
        raise HTTPException(status_code=404, detail="no extra")
    if not EXTRA_RE.fullmatch(extra_id):
        raise HTTPException(status_code=400, detail="bad id")
    row = await session.get(HistoryExtra, (box.account_id, extra_id))
    if not row:
        raise HTTPException(status_code=404, detail="no extra")
    return {
        "id": row.extra_id,
        "generation": row.generation,
        "nonce_b64": b64e(row.nonce),
        "blob_b64": b64e(row.blob),
    }


@router.put("/v1/history/extras/{extra_id}")
async def put_history_extra(
    extra_id: str,
    body: ExtraIn,
    principal: Principal = Depends(require_mailbox),
    session: AsyncSession = Depends(get_session),
    _region: str = Depends(require_region),
):
    box = await guard_device(principal, session)
    account_id = _live_account(box, principal)
    if not EXTRA_RE.fullmatch(extra_id):
        raise HTTPException(status_code=400, detail="bad id")
    nonce, blob = _sealed(body.nonce_b64, body.blob_b64)
    row = await session.get(HistoryExtra, (account_id, extra_id))
    if row and body.generation <= row.generation:
        raise HTTPException(status_code=409, detail="stale generation")
    now = utcnow()
    if row:
        row.generation = body.generation
        row.nonce = nonce
        row.blob = blob
        row.size_bytes = len(blob)
        row.updated_at = now
    else:
        session.add(
            HistoryExtra(
                account_id=account_id,
                extra_id=extra_id,
                generation=body.generation,
                nonce=nonce,
                blob=blob,
                size_bytes=len(blob),
                updated_at=now,
            )
        )
    await session.commit()
    return {"generation": body.generation}
