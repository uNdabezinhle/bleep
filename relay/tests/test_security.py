import asyncio
import os

import pytest
from nacl.signing import VerifyKey
from pydantic import ValidationError
from sqlalchemy import func, select
from starlette.requests import Request

from app.b64 import b64d
from app.config import Settings, settings
from app.crypto import registration_message, verify_ed25519
from app.db import SessionLocal
from app.models import OneTimePrekey
from app.util import client_ip
from tests.helpers import b64e, dummy_blob, os_urandom
from tests.test_relay import HDR, client, register


def _request(peer: str, forwarded: str | None = None) -> Request:
    headers = []
    if forwarded is not None:
        headers.append((b"x-forwarded-for", forwarded.encode()))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/",
        "raw_path": b"/",
        "query_string": b"",
        "headers": headers,
        "client": (peer, 1234),
        "server": ("relay", 8000),
    }
    return Request(scope)


def test_forwarded_for_is_used_only_from_a_trusted_proxy(monkeypatch):
    monkeypatch.setattr(settings, "bleep_trusted_proxies", "172.28.10.20,172.28.10.30")
    assert client_ip(_request("172.28.10.20", "203.0.113.9, 172.28.10.30")) == "203.0.113.9"
    assert client_ip(_request("203.0.113.8", "198.51.100.4")) == "203.0.113.8"
    assert client_ip(_request("172.28.10.20", None)) == "172.28.10.20"
    monkeypatch.setattr(settings, "bleep_trusted_proxies", "")


def test_secrets_refuse_defaults_outside_dev():
    with pytest.raises(ValidationError):
        Settings(bleep_env="prod", bleep_token_secret="dev-only-change-me", bleep_ops_token="x" * 32)
    with pytest.raises(ValidationError):
        Settings(bleep_env="box", bleep_token_secret="y" * 32, bleep_ops_token="dev-ops")
    with pytest.raises(ValidationError):
        Settings(bleep_env="test", bleep_token_secret="short", bleep_ops_token="z" * 32)
    dev = Settings(bleep_env="dev", bleep_token_secret="dev-only-change-me", bleep_ops_token="dev-ops")
    assert dev.bleep_token_secret == "dev-only-change-me"
    assert settings.bleep_envelope_max_bytes * 16 <= settings.bleep_mailbox_quota_bytes


def test_lookup_returns_a_registration_signature_the_identity_key_verifies():
    with client() as c:
        owner = register(c)
        other = register(c)
        headers = {**HDR, "Authorization": f"Bearer {other['token']}"}
        c.put("/v1/handles", json={"handle": "adaone"}, headers={**HDR, "Authorization": f"Bearer {owner['token']}"})
        row = c.get("/v1/handles/adaone", headers=headers)
        assert row.status_code == 200, row.text
        body = row.json()
        ed = b64d(body["identity_ed25519_b64"])
        x = b64d(body["identity_x25519_b64"])
        sig = b64d(body["registration_sig_b64"])
        assert verify_ed25519(ed, registration_message(body["mailbox_id"], x), sig)
        short = c.get(f"/v1/ids/{owner['short_id']}", headers=headers)
        assert short.status_code == 200
        assert short.json()["registration_sig_b64"] == body["registration_sig_b64"]
        bundle = c.get(f"/v1/mailboxes/{owner['mailbox_id']}/prekey", headers=headers)
        assert bundle.status_code == 200, bundle.text
        got = bundle.json()
        spk = got["signed_prekey"]
        spk_pub = b64d(spk["pub_b64"])
        spk_msg = b"BLEEP-SPK-v1|" + spk["key_id"].to_bytes(4, "big") + spk_pub
        assert VerifyKey(ed).verify(spk_msg, b64d(spk["sig_b64"]))
        assert got["registration_sig_b64"] == body["registration_sig_b64"]


def test_directory_underscore_is_literal():
    with client() as c:
        a = register(c)
        b = register(c)
        c.put("/v1/handles", json={"handle": "aaaa"}, headers={**HDR, "Authorization": f"Bearer {a['token']}"})
        c.put("/v1/handles", json={"handle": "bbbb"}, headers={**HDR, "Authorization": f"Bearer {b['token']}"})
        headers = {**HDR, "Authorization": f"Bearer {a['token']}"}
        wild = c.get("/v1/directory", params={"q": "__"}, headers=headers)
        assert wild.status_code == 200
        assert wild.json() == []
        hit = c.get("/v1/directory", params={"q": "aa"}, headers=headers)
        assert [row["handle"] for row in hit.json()] == ["aaaa"]


def test_one_time_prekeys_pop_once():
    with client() as c:
        owner = register(c)
        other = register(c)
        headers = {**HDR, "Authorization": f"Bearer {other['token']}"}
        seen = []
        for _ in range(5):
            row = c.get(f"/v1/mailboxes/{owner['mailbox_id']}/prekey", headers=headers)
            assert row.status_code == 200, row.text
            opk = row.json()["one_time_prekey"]
            assert opk is not None
            seen.append(opk["key_id"])
        assert len(set(seen)) == 5
        empty = c.get(f"/v1/mailboxes/{owner['mailbox_id']}/prekey", headers=headers)
        assert empty.json()["one_time_prekey"] is None

        async def left():
            async with SessionLocal() as session:
                return await session.scalar(
                    select(func.count()).select_from(OneTimePrekey).where(OneTimePrekey.mailbox_id == owner["mailbox_id"])
                )

        assert asyncio.run(left()) == 0


def test_cursor_reaches_mail_past_the_first_page_and_ack_clears_it():
    with client() as c:
        sender = register(c)
        dest = register(c)
        auth_s = {**HDR, "Authorization": f"Bearer {sender['token']}"}
        auth_d = {**HDR, "Authorization": f"Bearer {dest['token']}", "X-Bleep-Retain": "1"}
        ids = []
        for i in range(51):
            dropped = c.post(
                "/v1/mail",
                json={"dest_mailbox_id": dest["mailbox_id"], "blob_b64": dummy_blob(), "ttl_seconds": 3600},
                headers=auth_s,
            )
            assert dropped.status_code == 202, dropped.text
            ids.append(dropped.json()["id"])
        first = c.get("/v1/mail", headers=auth_d)
        assert first.status_code == 200
        assert len(first.json()) == 50
        cursor = first.headers.get("x-bleep-next-cursor")
        assert cursor
        second = c.get("/v1/mail", params={"cursor": cursor}, headers=auth_d)
        assert second.status_code == 200, second.text
        assert len(second.json()) == 1
        assert "x-bleep-next-cursor" not in second.headers
        seen = [row["id"] for row in first.json() + second.json()]
        assert seen[49] == cursor
        assert set(seen) == set(ids)
        assert len(seen) == 51
        huge = b64e(b"\x01" + os_urandom(settings.bleep_envelope_max_bytes))
        rejected = c.post(
            "/v1/mail",
            json={"dest_mailbox_id": dest["mailbox_id"], "blob_b64": huge},
            headers=auth_s,
        )
        assert rejected.status_code == 413
        for start in range(0, len(ids), 50):
            ack = c.post("/v1/mail/ack", json={"ids": ids[start : start + 50]}, headers=auth_d)
            assert ack.status_code == 204
        cleared = c.get("/v1/mail", headers=auth_d)
        assert cleared.json() == []


def test_presence_is_empty_and_wake_checks_the_device():
    with client() as c:
        box = register(c)
        stranger = register(c)
        seen = c.get(
            f"/v1/presence?mailbox_id={box['mailbox_id']}",
            headers={**HDR, "Authorization": f"Bearer {stranger['token']}"},
        )
        assert seen.status_code == 200
        assert seen.json() == {"items": []}
        assert "last_seen" not in seen.text
        with c.websocket_connect(f"/v1/wake?token={box['token']}") as ws:
            hello = ws.receive_json()
            assert hello["wake"] is True

        async def link_without_device():
            from app.models import Mailbox

            async with SessionLocal() as session:
                row = await session.get(Mailbox, box["mailbox_id"])
                row.account_id = "missing-account"
                await session.commit()

        asyncio.run(link_without_device())
        denied = c.get("/v1/presence", headers={**HDR, "Authorization": f"Bearer {box['token']}"})
        assert denied.status_code == 401
        with pytest.raises(Exception):
            with c.websocket_connect(f"/v1/wake?token={box['token']}") as ws:
                ws.receive_json()


def test_ops_token_is_not_the_dev_default():
    assert os.environ["BLEEP_OPS_TOKEN"] != "dev-ops"
    assert len(os.environ["BLEEP_TOKEN_SECRET"]) >= 32
