import re
import secrets
from datetime import datetime, timezone

from fastapi import Header, HTTPException, Request

from .config import settings

MAILBOX_RE = re.compile(r"^[a-z0-9]{16,64}$")
HANDLE_RE = re.compile(r"^[a-z][a-z0-9_]{2,23}$")
SHORT_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"


def new_short_id() -> str:
    return "".join(secrets.choice(SHORT_ALPHABET) for _ in range(8))


def normalize_short_id(raw: str) -> str | None:
    s = raw.strip().lower().replace("-", "").replace(" ", "")
    if len(s) == 8 and all(c in SHORT_ALPHABET for c in s):
        return s
    return None


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def hour_band(ts: datetime | None = None) -> str:
    t = ts or utcnow()
    return t.strftime("%Y-%m-%dT%H")


def new_id(n: int = 18) -> str:
    return secrets.token_hex(n)[: n * 2]


def require_region(x_bleep_region: str | None = Header(default=None, alias="X-Bleep-Region")) -> str:
    if x_bleep_region is None:
        return settings.bleep_region
    if x_bleep_region != settings.bleep_region:
        raise HTTPException(
            status_code=421,
            detail={
                "error": "region_mismatch",
                "pinned": settings.bleep_region,
                "got": x_bleep_region,
            },
        )
    return x_bleep_region


def trusted_proxies() -> set[str]:
    raw = settings.bleep_trusted_proxies.strip()
    if not raw:
        return set()
    return {part.strip() for part in raw.split(",") if part.strip()}


def client_ip(request: Request) -> str:
    """Peer address, or the rightmost untrusted X-Forwarded-For hop when the peer is a trusted proxy.

    Coarse, in-memory rate limiting only. Not persisted. A direct client cannot
    pick their bucket by sending the header: the header is read only from a
    proxy in BLEEP_TRUSTED_PROXIES, and hops that are themselves proxies are skipped.
    """
    peer = request.client.host if request.client else ""
    trusted = trusted_proxies()
    if peer and peer in trusted:
        forwarded = request.headers.get("x-forwarded-for", "")
        hops = [hop.strip() for hop in forwarded.split(",") if hop.strip()]
        for hop in reversed(hops):
            if hop not in trusted:
                return hop
    return peer or "0.0.0.0"


_CURSOR_ID = re.compile(r"^[0-9a-f]{8,64}$")


def encode_mail_cursor(envelope_id: str) -> str:
    return envelope_id


def decode_mail_cursor(cursor: str) -> str | None:
    if cursor and _CURSOR_ID.fullmatch(cursor):
        return cursor
    return None


def identity_fields(box) -> dict:
    """Public identity material a client can check. ML-KEM is omitted unless its signature is stored."""
    from .b64 import b64e

    kem = box.mlkem_pub if box.mlkem_pub and box.mlkem_sig else None
    return {
        "identity_ed25519_b64": b64e(box.identity_ed25519),
        "identity_x25519_b64": b64e(box.identity_x25519),
        "registration_sig_b64": b64e(box.registration_sig) if box.registration_sig else None,
        "identity_mlkem_b64": b64e(kem) if kem else None,
        "mlkem_sig_b64": b64e(box.mlkem_sig) if kem else None,
    }


def valid_mailbox_id(value: str) -> str:
    if not MAILBOX_RE.match(value):
        raise HTTPException(status_code=400, detail="bad mailbox id")
    return value
