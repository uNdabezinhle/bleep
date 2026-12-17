from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, LargeBinary, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


class Mailbox(Base):
    """Routing destination. Identity private keys never live here."""

    __tablename__ = "mailboxes"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    identity_ed25519: Mapped[bytes] = mapped_column(LargeBinary(32), unique=True)
    identity_x25519: Mapped[bytes] = mapped_column(LargeBinary(32))
    spk_id: Mapped[int] = mapped_column(Integer)
    spk_pub: Mapped[bytes] = mapped_column(LargeBinary(32))
    spk_sig: Mapped[bytes] = mapped_column(LargeBinary(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_connect_band: Mapped[str | None] = mapped_column(String(16), nullable=True)
    handle: Mapped[str | None] = mapped_column(String(24), unique=True, nullable=True)
    short_id: Mapped[str | None] = mapped_column(String(8), unique=True, nullable=True)
    unlink_dead: Mapped[bool] = mapped_column(Boolean, default=False)
    region: Mapped[str] = mapped_column(String(16), default="ZA-JHB")
    bytes_in_flight: Mapped[int] = mapped_column(Integer, default=0)
    account_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    mlkem_pub: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    mlkem_sig: Mapped[bytes | None] = mapped_column(LargeBinary(64), nullable=True)
    registration_sig: Mapped[bytes | None] = mapped_column(LargeBinary(64), nullable=True)
    last_seen: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class BleepNumber(Base):
    __tablename__ = "bleep_numbers"

    number: Mapped[str] = mapped_column(String(12), primary_key=True)
    mailbox_id: Mapped[str] = mapped_column(String(64), unique=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)


class MarketplaceListing(Base):
    __tablename__ = "marketplace_listings"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    seller_account: Mapped[str] = mapped_column(String(32), index=True)
    seller_mailbox: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(90))
    description: Mapped[str] = mapped_column(Text)
    category: Mapped[str] = mapped_column(String(20), index=True)
    price_cents: Mapped[int] = mapped_column(Integer)
    closed: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Community(Base):
    __tablename__ = "communities"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(60))
    name_key: Mapped[str] = mapped_column(String(120), unique=True)
    description: Mapped[str] = mapped_column(String(400))
    owner: Mapped[str] = mapped_column(String(32))
    closed: Mapped[bool] = mapped_column(Boolean, default=False)


class CommunityMember(Base):
    __tablename__ = "community_members"
    community_id: Mapped[str] = mapped_column(ForeignKey("communities.id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(32), primary_key=True)


class CommunityPost(Base):
    __tablename__ = "community_posts"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    community_id: Mapped[str] = mapped_column(ForeignKey("communities.id", ondelete="CASCADE"), index=True)
    author: Mapped[str] = mapped_column(String(32))
    author_name: Mapped[str] = mapped_column(String(40))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    parent_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    removed: Mapped[bool] = mapped_column(Boolean, default=False)


class CommunityReport(Base):
    __tablename__ = "community_reports"
    post_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    reporter: Mapped[str] = mapped_column(String(32), primary_key=True)
    reason: Mapped[str] = mapped_column(String(400))


class CommunityMedia(Base):
    __tablename__ = "community_media"
    post_id: Mapped[str] = mapped_column(ForeignKey("community_posts.id", ondelete="CASCADE"), primary_key=True)
    community_id: Mapped[str] = mapped_column(ForeignKey("communities.id", ondelete="CASCADE"), index=True)
    mime: Mapped[str] = mapped_column(String(40))
    data: Mapped[bytes] = mapped_column(LargeBinary)
    size: Mapped[int] = mapped_column(Integer)


class Channel(Base):
    """Public room. Posts are plaintext. The relay can read them."""

    __tablename__ = "channels"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(40), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    owner_mailbox: Mapped[str] = mapped_column(String(64))


class ChannelPost(Base):
    __tablename__ = "channel_posts"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    channel_id: Mapped[str] = mapped_column(String(32), ForeignKey("channels.id"), index=True)
    author_mailbox: Mapped[str] = mapped_column(String(64))
    author_name: Mapped[str] = mapped_column(String(40))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class PushSub(Base):
    """Browser push subscription. The wake body is fixed and has no message text."""

    __tablename__ = "push_subscriptions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    mailbox_id: Mapped[str] = mapped_column(String(64), index=True)
    endpoint: Mapped[str] = mapped_column(String(2000), unique=True)
    p256dh: Mapped[str] = mapped_column(String(200))
    auth: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Account(Base):
    """Login record. Identity private keys never live here."""

    __tablename__ = "accounts"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str] = mapped_column(String(256))
    email_confirmed: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class PendingHandle(Base):
    """A username held until the account enrolls its first mailbox."""

    __tablename__ = "pending_handles"

    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    handle: Mapped[str] = mapped_column(String(24), unique=True)


class Device(Base):
    __tablename__ = "devices"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id"), index=True)
    label: Mapped[str] = mapped_column(String(64), default="device")
    credential_hash: Mapped[str] = mapped_column(String(64))
    created_band: Mapped[str] = mapped_column(String(16))
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    erase_requested: Mapped[bool] = mapped_column(Boolean, default=False)


class RestoreChallenge(Base):
    __tablename__ = "restore_challenges"

    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    mailbox_id: Mapped[str] = mapped_column(String(64))
    attempt: Mapped[str] = mapped_column(String(64))
    code_digest: Mapped[str] = mapped_column(String(64))
    proof_digest: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    failures: Mapped[int] = mapped_column(Integer, default=0)


class DeviceLink(Base):
    __tablename__ = "device_links"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    mailbox_id: Mapped[str] = mapped_column(String(64))
    recipient_key: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    transfer: Mapped[str | None] = mapped_column(Text, nullable=True)


class VaultBackup(Base):
    __tablename__ = "vault_backups"

    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    mailbox_id: Mapped[str] = mapped_column(String(64))
    credential_id: Mapped[str] = mapped_column(Text)
    salt: Mapped[str] = mapped_column(String(64))
    nonce: Mapped[str] = mapped_column(String(32))
    ciphertext: Mapped[str] = mapped_column(Text)


class HistoryBlob(Base):
    """Sealed account history. Ciphertext only. No thread table."""

    __tablename__ = "history_blobs"

    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id"), primary_key=True)
    generation: Mapped[int] = mapped_column(Integer, default=0)
    nonce: Mapped[bytes] = mapped_column(LargeBinary(12))
    blob: Mapped[bytes] = mapped_column(LargeBinary)
    size_bytes: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class HistoryFile(Base):
    """Sealed attachment. Ciphertext only. Not a thread row."""

    __tablename__ = "history_files"

    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id"), primary_key=True)
    file_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    nonce: Mapped[bytes] = mapped_column(LargeBinary(12))
    blob: Mapped[bytes] = mapped_column(LargeBinary)
    size_bytes: Mapped[int] = mapped_column(Integer)
    mime: Mapped[str] = mapped_column(String(128), default="application/octet-stream")
    name: Mapped[str] = mapped_column(String(200), default="file")


class HistoryExtra(Base):
    """Sealed side blob, keyed by an id the client chose. Ciphertext only."""

    __tablename__ = "history_extras"

    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id"), primary_key=True)
    extra_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    generation: Mapped[int] = mapped_column(Integer, default=0)
    nonce: Mapped[bytes] = mapped_column(LargeBinary(12))
    blob: Mapped[bytes] = mapped_column(LargeBinary)
    size_bytes: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ConfirmToken(Base):
    __tablename__ = "confirm_tokens"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used: Mapped[bool] = mapped_column(Boolean, default=False)


class ResetToken(Base):
    __tablename__ = "reset_tokens"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(32), ForeignKey("accounts.id"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used: Mapped[bool] = mapped_column(Boolean, default=False)


class OneTimePrekey(Base):
    __tablename__ = "one_time_prekeys"

    pk: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    mailbox_id: Mapped[str] = mapped_column(String(64), ForeignKey("mailboxes.id"), index=True)
    key_id: Mapped[int] = mapped_column(Integer)
    pub: Mapped[bytes] = mapped_column(LargeBinary(32))


class Envelope(Base):
    """Sealed blob addressed to one mailbox. No sender column (T7)."""

    __tablename__ = "envelopes"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    dest_mailbox_id: Mapped[str] = mapped_column(String(64), index=True)
    blob: Mapped[bytes] = mapped_column(LargeBinary)
    size_bytes: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class DemandLog(Base):
    """What we were asked, not what a chat contained."""

    __tablename__ = "demand_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    mailbox_id: Mapped[str] = mapped_column(String(64), index=True)
    kind: Mapped[str] = mapped_column(String(32))
    note: Mapped[str] = mapped_column(Text, default="")


class LiveChannel(Base):
    __tablename__ = "live_channels"

    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    active_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    suspended: Mapped[bool] = mapped_column(Boolean, default=False)


class LiveBroadcast(Base):
    __tablename__ = "live_broadcasts"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    channel_id: Mapped[str] = mapped_column(ForeignKey("live_channels.account_id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(120))
    category: Mapped[str] = mapped_column(String(24))
    source: Mapped[str] = mapped_column(String(12))
    state: Mapped[str] = mapped_column(String(20), index=True)
    key_digest: Mapped[str | None] = mapped_column(String(64), nullable=True)
    publisher_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    record: Mapped[bool] = mapped_column(Boolean)
    paused: Mapped[bool] = mapped_column(Boolean, default=False)
    replay: Mapped[str] = mapped_column(String(20), default="none", index=True)
    recorded_bytes: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LiveFollow(Base):
    __tablename__ = "live_follows"

    channel_id: Mapped[str] = mapped_column(ForeignKey("live_channels.account_id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)


class LiveChat(Base):
    __tablename__ = "live_chat"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    broadcast_id: Mapped[str] = mapped_column(ForeignKey("live_broadcasts.id", ondelete="CASCADE"), index=True)
    sender: Mapped[str] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"))
    text: Mapped[str] = mapped_column(String(400))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    removed: Mapped[bool] = mapped_column(Boolean, default=False)


class LiveRestriction(Base):
    __tablename__ = "live_restrictions"

    channel_id: Mapped[str] = mapped_column(ForeignKey("live_channels.account_id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LiveReport(Base):
    __tablename__ = "live_reports"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    broadcast_id: Mapped[str] = mapped_column(ForeignKey("live_broadcasts.id", ondelete="CASCADE"), index=True)
    reporter: Mapped[str] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"))
    chat_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    reason: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    resolved: Mapped[bool] = mapped_column(Boolean, default=False)
