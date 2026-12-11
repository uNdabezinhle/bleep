from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_DEV_TOKEN_SECRET = "dev-only-change-me"
_DEV_OPS_TOKEN = "dev-ops"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=None, extra="ignore")

    bleep_region: str = "ZA-JHB"
    database_url: str = "sqlite+aiosqlite:///./bleep.db"
    bleep_token_secret: str = _DEV_TOKEN_SECRET
    bleep_ops_token: str = _DEV_OPS_TOKEN
    bleep_max_ttl_seconds: int = 36 * 3600
    # 1 MiB is 1/64 of the mailbox quota, so a handful of blobs cannot fill it.
    bleep_envelope_max_bytes: int = 1 * 1024 * 1024
    bleep_mailbox_quota_bytes: int = 64 * 1024 * 1024
    bleep_drops_per_hour: int = 400
    bleep_prekey_fetch_per_hour: int = 120
    bleep_handle_min_len: int = 3
    bleep_handle_max_len: int = 24
    bleep_env: str = "dev"
    bleep_public_origin: str = "https://bleep.de5.net"
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_pass: str = ""
    smtp_from: str = ""
    bleep_communities_enabled: bool = False
    bleep_restore_otp_enabled: bool = False
    bleep_recovery_key_enabled: bool = False
    bleep_live_enabled: bool = False
    bleep_live_creators: str = ""
    bleep_live_moderators: str = ""
    bleep_live_worker_secret: str = ""
    bleep_live_origin: str = ""
    bleep_live_rtmps: str = ""
    bleep_live_capacity: int = 3
    bleep_marketplace_enabled: bool = False
    bleep_vapid_public: str = ""
    bleep_vapid_private: str = ""
    bleep_vapid_sub: str = "mailto:hello@bleep.de5.net"
    turn_user: str = "bleep"
    turn_pass: str = "bleep-dev"
    # Comma-separated proxy addresses allowed to set X-Forwarded-For. Empty trusts nobody.
    bleep_trusted_proxies: str = ""

    @model_validator(mode="after")
    def refuse_weak_secrets(self) -> "Settings":
        if self.bleep_env == "dev":
            return self
        weak: list[str] = []
        for name, default in (
            ("bleep_token_secret", _DEV_TOKEN_SECRET),
            ("bleep_ops_token", _DEV_OPS_TOKEN),
        ):
            value = getattr(self, name)
            if value == default or len(value.encode("utf-8")) < 32:
                weak.append(name)
        if weak:
            raise ValueError(
                "Refusing to start outside BLEEP_ENV=dev with default or short secrets: " + ", ".join(weak)
            )
        return self


settings = Settings()
