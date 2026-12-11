import asyncio
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from app.db import Base, engine
from app.main import app
from app.rate import _hits
from tests.helpers import b64e, register_body

HDR = {"X-Bleep-Region": "ZA-JHB"}


def reset_db() -> None:
    async def _():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(_())


def client() -> TestClient:
    reset_db()
    _hits.clear()
    return TestClient(app)


def auth(token: str) -> dict:
    return {**HDR, "Authorization": f"Bearer {token}"}


def sign_in_device(c: TestClient, account_token: str, reg: dict, label: str, link_id: str | None = None, status: int = 201, fresh_start: dict | None = None) -> dict:
    ch = c.get("/v1/auth/challenge", headers=HDR).json()["nonce"]
    msg = b"BLEEP-AUTH-v1|" + reg["mailbox_id"].encode() + b"|" + ch.encode()
    sig = reg["_kp"]["ed_sk"].sign(msg).signature
    r = c.post(
        "/v1/accounts/devices",
        json={
            "label": label,
            "mailbox_id": reg["mailbox_id"],
            "nonce": ch,
            "signature_b64": b64e(sig),
            "link_id": link_id,
            "fresh_start": fresh_start,
        },
        headers=auth(account_token),
    )
    assert r.status_code == status, r.text
    return r.json()


def test_device_link_requires_active_approval_and_is_consumed_once(monkeypatch):
    with client() as c:
        account = c.post("/v1/accounts", json={"email": "link@example.com", "password": "password1"}, headers=HDR).json()
        account_token = account["account_token"]
        other = c.post("/v1/accounts", json={"email": "other@example.com", "password": "password1"}, headers=HDR).json()
        body = register_body()
        kp = body.pop("_kp")
        box = c.post("/v1/mailboxes", json=body, headers=HDR)
        assert box.status_code == 201, box.text
        reg = {**body, **box.json(), "_kp": kp}
        device = sign_in_device(c, account_token, reg, "existing")
        key = b64e(bytes(range(32)))
        base = "/v1/accounts/device-links"
        made = c.post(base, json={"recipient_key": key}, headers=auth(account_token))
        assert made.status_code == 201, made.text
        link_id = made.json()["id"]
        path = f"{base}/{link_id}"
        assert c.get(path, headers=auth(other["account_token"])).status_code == 404
        assert c.get(path, headers=auth(account_token)).json() == {"transfer": None}
        sign_in_device(c, account_token, reg, "pending", link_id, status=409)
        transfer = {"transfer": "opaque ciphertext"}
        assert c.put(f"{path}/{key}", json=transfer, headers=auth(account_token)).status_code == 401
        headers = auth(device["token"])
        assert c.put(f"{path}/wrong-key", json=transfer, headers=headers).status_code == 409
        assert c.put(f"{path}/{key}", json=transfer, headers=headers).status_code == 204
        assert c.put(f"{path}/{key}", json=transfer, headers=headers).status_code == 409
        assert c.get(path, headers=auth(account_token)).json() == transfer
        linked = sign_in_device(c, account_token, reg, "new", link_id)
        assert linked["device_id"] != device["device_id"]
        numbers = "/v1/bleep-numbers"
        linked_headers = auth(linked["token"])
        assert c.get(f"{numbers}/me", headers=headers).json() == {"number": None, "enabled": False}
        assert c.get(f"{numbers}/me").status_code == 401

        def enable(device_headers: dict) -> dict:
            response = c.put(f"{numbers}/me", json={"enabled": True}, headers=device_headers)
            assert response.status_code == 200, response.text
            return response.json()

        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = pool.map(enable, (headers, linked_headers))
        assert first == second and first["enabled"] is True
        number = first["number"]
        assert number.isascii() and number.isdecimal() and len(number) == 12
        lookup = f"{numbers}/resolve"
        assert c.post(lookup, json={"number": number}, headers=linked_headers).json()["mailbox_id"] == reg["mailbox_id"]
        assert c.put(f"{numbers}/me", json={"enabled": False}, headers=linked_headers).json() == {
            "number": number, "enabled": False,
        }
        hidden = c.post(lookup, json={"number": number}, headers=headers)
        unknown = c.post(lookup, json={"number": "000000000000"}, headers=headers)
        assert hidden.status_code == unknown.status_code == 404
        assert hidden.json() == unknown.json()
        assert enable(headers) == first
        assert c.get(path, headers=auth(account_token)).status_code == 404
        sign_in_device(c, account_token, reg, "replay", link_id, status=409)

        def new_link() -> str:
            row = c.post(base, json={"recipient_key": key}, headers=auth(account_token))
            assert row.status_code == 201, row.text
            return f"{base}/{row.json()['id']}"

        cancelled = new_link()
        assert c.delete(cancelled, headers=auth(other["account_token"])).status_code == 204
        assert c.get(cancelled, headers=auth(account_token)).status_code == 200
        assert c.delete(cancelled, headers=auth(account_token)).status_code == 204
        assert c.put(f"{cancelled}/{key}", json=transfer, headers=headers).status_code == 409

        expired = new_link()
        from datetime import timedelta
        from app import accounts as account_routes

        future = account_routes.utcnow() + timedelta(minutes=6)
        with monkeypatch.context() as patch:
            patch.setattr(account_routes, "utcnow", lambda: future)
            assert c.get(expired, headers=auth(account_token)).status_code == 404
            assert c.put(f"{expired}/{key}", json=transfer, headers=headers).status_code == 409

        pending = new_link()
        revoke = c.post(f"/v1/accounts/devices/{device['device_id']}/revoke", headers=auth(linked["token"]))
        assert revoke.status_code == 200, revoke.text
        assert c.put(f"{pending}/{key}", json=transfer, headers=headers).status_code == 401


def test_fresh_start_keeps_login_and_replaces_only_the_confirmed_mailbox(monkeypatch):
    with client() as c:
        credentials = {"email": "fresh@example.com", "password": "password1"}
        account = c.post("/v1/accounts", json=credentials, headers=HDR).json()
        token = account["account_token"]

        def register() -> dict:
            body = register_body()
            kp = body.pop("_kp")
            result = c.post("/v1/mailboxes", json=body, headers=HDR)
            assert result.status_code == 201, result.text
            return {**body, **result.json(), "_kp": kp}

        old, new = register(), register()
        device = sign_in_device(c, token, old, "old")
        number_settings = "/v1/bleep-numbers/me"
        number = c.put(number_settings, json={"enabled": True}, headers=auth(device["token"])).json()["number"]
        assert c.put("/v1/handles", json={"handle": "fresh"}, headers=auth(device["token"])).status_code == 200
        backup_url = "/v1/accounts/vault-backup"
        backup = {"credential_id": "credential", "salt": "A" * 43, "nonce": "B" * 16, "ciphertext": "C" * 80}
        device_headers = auth(device["token"])
        assert c.put(backup_url, json=backup, headers=auth(token)).status_code == 401
        assert c.put(backup_url, json=backup, headers=device_headers).status_code == 204
        assert c.put(backup_url, json=backup, headers=device_headers).status_code == 409
        assert c.get(backup_url + "/status", headers=device_headers).json() == {"ready": True}
        assert c.get(backup_url, headers=auth(token)).json() == {
            "backup": {**backup, "mailbox_id": old["mailbox_id"]},
        }
        next_backup = {**backup, "credential_id": "recovery-key-v1", "nonce": "D" * 16}
        assert c.put(backup_url, json=next_backup, headers=device_headers).status_code == 403
        from app.config import settings

        monkeypatch.setattr(settings, "bleep_recovery_key_enabled", True)
        assert c.put(backup_url, json=next_backup, headers=device_headers).status_code == 409
        assert c.get(backup_url, headers=auth(token)).json()["backup"]["nonce"] == backup["nonce"]
        rotate = {**next_backup, "expected_nonce": backup["nonce"]}
        assert c.put(backup_url, json=rotate, headers=device_headers).status_code == 204
        assert c.put(backup_url, json=rotate, headers=device_headers).status_code == 409
        assert c.get(backup_url, headers=auth(token)).json()["backup"]["nonce"] == next_backup["nonce"]
        start = {"mailbox_id": old["mailbox_id"], "password": "password1", "confirmation": "START FRESH"}
        sign_in_device(c, token, new, "new", status=401, fresh_start={**start, "password": "wrong-password"})
        sign_in_device(c, token, new, "new", status=400, fresh_start={**start, "confirmation": "NO"})
        sign_in_device(c, token, new, "new", status=409)
        replacement = sign_in_device(c, token, new, "new", fresh_start=start)
        replacement_headers = auth(replacement["token"])
        assert c.post("/v1/bleep-numbers/resolve", json={"number": number}, headers=replacement_headers).status_code == 404
        assert c.get(number_settings, headers=replacement_headers).json() == {"number": None, "enabled": False}
        assert replacement["handle"] == "fresh"
        assert replacement["mailbox_id"] == new["mailbox_id"]
        assert c.get("/v1/accounts/devices", headers=auth(device["token"])).status_code == 401
        stale = register()
        sign_in_device(c, token, stale, "stale reset", status=409, fresh_start=start)
        login = c.post("/v1/accounts/login", json=credentials, headers=HDR).json()
        assert login["account_id"] == account["account_id"]
        assert login["mailbox_id"] == new["mailbox_id"]
        assert c.get(backup_url, headers=auth(token)).json() == {"backup": None}


def test_signup_login_and_legacy_mailbox():
    with client() as c:
        made = c.post("/v1/accounts", json={"email": "A@Example.com", "password": "password1"}, headers=HDR)
        assert made.status_code == 201, made.text
        again = c.post("/v1/accounts", json={"email": "a@example.com", "password": "password1"}, headers=HDR)
        assert again.status_code == 409
        missing = c.post("/v1/accounts/login", json={"email": "no@example.com", "password": "password1"}, headers=HDR)
        wrong = c.post("/v1/accounts/login", json={"email": "a@example.com", "password": "nope-nope"}, headers=HDR)
        assert missing.status_code == wrong.status_code == 401
        assert missing.json()["detail"] == wrong.json()["detail"]
        region = c.post(
            "/v1/accounts",
            json={"email": "b@example.com", "password": "password1"},
            headers={"X-Bleep-Region": "EU-STO"},
        )
        assert region.status_code == 421

        body = register_body()
        kp = body.pop("_kp")
        reg = c.post("/v1/mailboxes", json=body, headers=HDR)
        assert reg.status_code == 201, reg.text
        legacy = {**body, **reg.json(), "_kp": kp}
        drop = c.post(
            "/v1/mail",
            json={"dest_mailbox_id": legacy["mailbox_id"], "blob_b64": b64e(b"\x01" + b"\x22" * 80)},
            headers=auth(legacy["token"]),
        )
        assert drop.status_code == 202, drop.text


def test_device_history_directory_erase():
    with client() as c:
        account = c.post("/v1/accounts", json={"email": "ada@example.com", "password": "password1"}, headers=HDR).json()
        body = register_body()
        kp = body.pop("_kp")
        box = c.post("/v1/mailboxes", json=body, headers=HDR)
        assert box.status_code == 201, box.text
        reg = {**body, **box.json(), "_kp": kp}
        one = sign_in_device(c, account["account_token"], reg, "phone")
        bad = c.put(
            "/v1/handles",
            json={"handle": "ada"},
            headers=auth(reg["token"]),
        )
        assert bad.status_code == 401
        named = c.put("/v1/handles", json={"handle": "ada"}, headers=auth(one["token"]))
        assert named.status_code == 200, named.text
        for identifier in ("ada", "@ADA"):
            login = c.post(
                "/v1/accounts/login",
                json={"email": identifier, "password": "password1"},
                headers=HDR,
            )
            assert login.status_code == 200, login.text
            assert login.json()["mailbox_id"] == reg["mailbox_id"]
            assert login.json()["email"] == "ada@example.com"
        wrong = c.post("/v1/accounts/login", json={"email": "ada", "password": "wrong-password"}, headers=HDR)
        assert wrong.status_code == 401
        found = c.get("/v1/directory", params={"q": "ad"}, headers=auth(one["token"]))
        assert found.status_code == 200, found.text
        hit = found.json()[0]
        assert hit["handle"] == "ada"
        assert "email" not in hit
        email_q = c.get("/v1/directory", params={"q": "ada@example.com"}, headers=auth(one["token"]))
        assert email_q.json() == []

        blob = b64e(b"sealed-history")
        nonce = b64e(b"0123456789ab")
        put = c.put(
            "/v1/history",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": blob},
            headers=auth(one["token"]),
        )
        assert put.status_code == 200, put.text
        got = c.get("/v1/history", headers=auth(one["token"]))
        assert got.json()["generation"] == 1
        assert got.json()["blob_b64"] == blob
        stale = c.put(
            "/v1/history",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": blob},
            headers=auth(one["token"]),
        )
        assert stale.status_code == 409

        two = sign_in_device(c, account["account_token"], reg, "laptop")
        def write_next(device: dict) -> int:
            return c.put(
                "/v1/history",
                json={"generation": 2, "nonce_b64": nonce, "blob_b64": blob},
                headers=auth(device["token"]),
            ).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(write_next, (one, two))) == [200, 409]
        assert c.get("/v1/history", headers=auth(one["token"])).json()["generation"] == 2
        erased = c.post(f"/v1/accounts/devices/{two['device_id']}/erase", headers=auth(one["token"]))
        assert erased.status_code == 200, erased.text
        blocked = c.put(
            "/v1/history",
            json={"generation": 2, "nonce_b64": nonce, "blob_b64": blob},
            headers=auth(two["token"]),
        )
        assert blocked.status_code == 403
        assert blocked.json()["detail"] == "erase"

        recover = c.post("/v1/accounts/recover", json={"email": "ada@example.com"}, headers=HDR)
        assert recover.status_code == 200
        assert recover.json()["mail"] == "unconfigured"
        other = c.post("/v1/accounts/recover", json={"email": "missing@example.com"}, headers=HDR)
        assert other.json()["detail"] == recover.json()["detail"]


def test_self_erase_leaves_the_other_device():
    with client() as c:
        account = c.post("/v1/accounts", json={"email": "bea@example.com", "password": "password1"}, headers=HDR).json()
        body = register_body()
        kp = body.pop("_kp")
        box = c.post("/v1/mailboxes", json=body, headers=HDR)
        reg = {**body, **box.json(), "_kp": kp}
        phone = sign_in_device(c, account["account_token"], reg, "phone")
        laptop = sign_in_device(c, account["account_token"], reg, "laptop")
        nonce = b64e(b"0123456789ab")
        blob = b64e(b"shared")
        put = c.put(
            "/v1/history",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": blob},
            headers=auth(laptop["token"]),
        )
        assert put.status_code == 200, put.text
        gone = c.post(f"/v1/accounts/devices/{phone['device_id']}/erase", headers=auth(phone["token"]))
        assert gone.status_code == 200, gone.text
        still = c.get("/v1/history", headers=auth(laptop["token"]))
        assert still.status_code == 200, still.text
        assert still.json()["blob_b64"] == blob
        wiped = c.get("/v1/history", headers=auth(phone["token"]))
        assert wiped.status_code == 403
        assert wiped.json()["detail"] == "erase"
        named = c.put("/v1/handles", json={"handle": "bea"}, headers=auth(laptop["token"]))
        assert named.status_code == 200, named.text


def test_close_frees_the_email():
    with client() as c:
        made = c.post("/v1/accounts", json={"email": "cara@example.com", "password": "password1"}, headers=HDR)
        assert made.status_code == 201
        account = made.json()
        body = register_body()
        kp = body.pop("_kp")
        box = c.post("/v1/mailboxes", json=body, headers=HDR)
        reg = {**body, **box.json(), "_kp": kp}
        dev = sign_in_device(c, account["account_token"], reg, "phone")
        c.put("/v1/handles", json={"handle": "cara"}, headers=auth(dev["token"]))
        nonce = b64e(b"0123456789ab")
        c.put(
            "/v1/history",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": b64e(b"hist")},
            headers=auth(dev["token"]),
        )
        c.put(
            "/v1/history/files/file-one1",
            json={"nonce_b64": nonce, "blob_b64": b64e(b"bytes"), "mime": "image/jpeg", "name": "a.jpg"},
            headers=auth(dev["token"]),
        )
        c.put(
            "/v1/history/extras/chamber01",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": b64e(b"chamber")},
            headers=auth(dev["token"]),
        )
        bad = c.post("/v1/accounts/close", json={"password": "nope-nope"}, headers=auth(account["account_token"]))
        assert bad.status_code == 401
        assert bad.json()["detail"] == "Email or password is wrong."
        closed = c.post(
            "/v1/accounts/close",
            json={"password": "password1"},
            headers=auth(account["account_token"]),
        )
        assert closed.status_code == 200, closed.text
        dead = c.get("/v1/history", headers=auth(dev["token"]))
        assert dead.status_code == 401
        again = c.post("/v1/accounts", json={"email": "cara@example.com", "password": "password2"}, headers=HDR)
        assert again.status_code == 201, again.text


def test_files_extras_and_unpublish():
    with client() as c:
        account = c.post("/v1/accounts", json={"email": "dina@example.com", "password": "password1"}, headers=HDR).json()
        body = register_body()
        kp = body.pop("_kp")
        box = c.post("/v1/mailboxes", json=body, headers=HDR)
        reg = {**body, **box.json(), "_kp": kp}
        dev = sign_in_device(c, account["account_token"], reg, "phone")
        nonce = b64e(b"0123456789ab")
        hist = b64e(b"main-history-only")
        c.put(
            "/v1/history",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": hist},
            headers=auth(dev["token"]),
        )
        put = c.put(
            "/v1/history/files/photo-abc",
            json={"nonce_b64": nonce, "blob_b64": b64e(b"jpeg-bytes"), "mime": "image/jpeg", "name": "shot.jpg"},
            headers=auth(dev["token"]),
        )
        assert put.status_code == 200, put.text
        got = c.get("/v1/history/files/photo-abc", headers=auth(dev["token"]))
        assert got.status_code == 200, got.text
        assert got.json()["name"] == "shot.jpg"
        assert got.json()["blob_b64"] == b64e(b"jpeg-bytes")
        main = c.get("/v1/history", headers=auth(dev["token"]))
        assert b"jpeg-bytes" not in main.content
        extra = c.put(
            "/v1/history/extras/chamber01",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": b64e(b"chamber-secret")},
            headers=auth(dev["token"]),
        )
        assert extra.status_code == 200, extra.text
        listed = c.get("/v1/history/extras", headers=auth(dev["token"]))
        assert listed.json() == [{"id": "chamber01", "generation": 1}]
        fetched = c.get("/v1/history/extras/chamber01", headers=auth(dev["token"]))
        assert fetched.json()["blob_b64"] == b64e(b"chamber-secret")
        main = c.get("/v1/history", headers=auth(dev["token"]))
        assert b"chamber-secret" not in main.content
        stale = c.put(
            "/v1/history/extras/chamber01",
            json={"generation": 1, "nonce_b64": nonce, "blob_b64": b64e(b"nope")},
            headers=auth(dev["token"]),
        )
        assert stale.status_code == 409
        c.put("/v1/handles", json={"handle": "dina"}, headers=auth(dev["token"]))
        c.delete("/v1/handles", headers=auth(dev["token"]))
        found = c.get("/v1/directory", params={"q": "di"}, headers=auth(dev["token"]))
        assert found.json() == []


def test_confirm_gates_a_second_device(monkeypatch):
    from app import accounts as accounts_mod
    from app.config import settings

    sent: list[str] = []

    def fake_send(email: str, subject: str, link: str) -> None:
        sent.append(link)

    monkeypatch.setattr(settings, "smtp_host", "mail.example")
    monkeypatch.setattr(settings, "smtp_from", "bleep@example")
    monkeypatch.setattr(accounts_mod, "_send_link", fake_send)
    try:
        with client() as c:
            made = c.post("/v1/accounts", json={"email": "erin@example.com", "password": "password1"}, headers=HDR)
            assert made.status_code == 201, made.text
            body = made.json()
            assert body["email_confirmed"] is False
            assert body["mail"] == "sent"
            assert body["detail"] == "Check the inbox to confirm this address."
            assert "recovery" not in body["detail"].lower()
            assert sent and "confirm=" in sent[0]
            token = sent[0].split("confirm=", 1)[1]
            assert "password1" not in token
            reg_body = register_body()
            kp = reg_body.pop("_kp")
            box = c.post("/v1/mailboxes", json=reg_body, headers=HDR)
            reg = {**reg_body, **box.json(), "_kp": kp}
            blocked = c.post(
                "/v1/accounts/devices",
                json={
                    "label": "phone",
                    "mailbox_id": reg["mailbox_id"],
                    "nonce": "unused",
                    "signature_b64": "aa",
                },
                headers=auth(body["account_token"]),
            )
            assert blocked.status_code == 403
            assert blocked.json()["detail"] == "confirm email"
            done = c.post("/v1/accounts/confirm", json={"token": token}, headers=HDR)
            assert done.status_code == 200, done.text
            credentials = {"email": "erin@example.com", "password": "password1"}
            pending = c.post("/v1/accounts/login", json=credentials, headers=HDR).json()
            assert pending["setup_pending"] is True
            assert pending["mailbox_id"] is None
            again = c.post("/v1/accounts/confirm", json={"token": token}, headers=HDR)
            assert again.status_code == 400
            enrolled = sign_in_device(c, body["account_token"], reg, "phone")
            assert enrolled["device_id"]
            linked = c.post("/v1/accounts/login", json=credentials, headers=HDR).json()
            assert linked["setup_pending"] is False
            assert linked["mailbox_id"] == reg["mailbox_id"]
    finally:
        monkeypatch.setattr(settings, "smtp_host", "")
        monkeypatch.setattr(settings, "smtp_from", "")


def test_restore_otp_is_attempt_bound_and_consumed_only_on_enrollment(monkeypatch):
    sent = []
    with client() as c:
        account = c.post("/v1/accounts", json={"email": "restore@example.com", "password": "password1"}, headers=HDR).json()
        body = register_body()
        kp = body.pop("_kp")
        box = c.post("/v1/mailboxes", json=body, headers=HDR)
        assert box.status_code == 201
        reg = {**body, **box.json(), "_kp": kp}
        existing = sign_in_device(c, account["account_token"], reg, "existing")
        monkeypatch.setattr("app.accounts.settings.bleep_restore_otp_enabled", True)
        monkeypatch.setattr("app.accounts.smtp_configured", lambda: True)
        monkeypatch.setattr("app.accounts._deliver_email", sent.append)
        monkeypatch.setattr("app.accounts.secrets.randbelow", lambda _: 12345)
        login = {"email": "restore@example.com", "password": "password1"}
        first = c.post("/v1/accounts/login", json=login, headers=HDR).json()
        second = c.post("/v1/accounts/login", json=login, headers=HDR).json()["account_token"]
        assert first["restore_otp_required"]
        token = first["account_token"]
        key = b64e(bytes(range(32)))
        links = "/v1/accounts/device-links"
        code = "/v1/accounts/restore-code"
        verify = code + "/verify"
        backup = "/v1/accounts/vault-backup"
        assert c.post(links, json={"recipient_key": key}, headers=auth(token)).status_code == 403
        assert c.get(backup, headers=auth(token)).status_code == 403
        sign_in_device(c, token, reg, "bypass", status=403)
        assert c.post(code, headers=auth(token)).status_code == 204
        assert "012345" in sent[0].get_body(("plain",)).get_content()
        assert c.post(code, headers=auth(token)).status_code == 429
        assert c.post(verify, json={"code": "012345"}, headers=auth(second)).status_code == 400
        assert c.post(verify, json={"code": "000000"}, headers=auth(token)).status_code == 400
        verified = c.post(verify, json={"code": "012345"}, headers=auth(token))
        assert verified.status_code == 200, verified.text
        proof = verified.json()["account_token"]
        assert c.post(verify, json={"code": "012345"}, headers=auth(token)).status_code == 400
        assert c.get(backup, headers=auth(proof)).status_code == 200
        link = c.post(links, json={"recipient_key": key}, headers=auth(proof)).json()["id"]
        sign_in_device(c, proof, reg, "unapproved", link, status=409)
        assert c.put(f"{links}/{link}/{key}", json={"transfer": "opaque"}, headers=auth(existing["token"])).status_code == 204
        linked = sign_in_device(c, proof, reg, "restored", link)
        assert linked["mailbox_id"] == reg["mailbox_id"]
        assert linked["device_id"] != existing["device_id"]
        sign_in_device(c, proof, reg, "replay", status=403)
        assert c.get("/v1/history", headers=auth(existing["token"])).status_code == 200

        from datetime import timedelta
        from app.util import utcnow

        clock = utcnow() + timedelta(minutes=2)
        monkeypatch.setattr("app.accounts.utcnow", lambda: clock)
        assert c.post(code, headers=auth(second)).status_code == 204
        for _ in range(5):
            assert c.post(verify, json={"code": "000000"}, headers=auth(second)).status_code == 400
        assert c.post(verify, json={"code": "012345"}, headers=auth(second)).status_code == 400
        clock += timedelta(minutes=2)
        assert c.post(code, headers=auth(second)).status_code == 204
        clock += timedelta(minutes=11)
        assert c.post(verify, json={"code": "012345"}, headers=auth(second)).status_code == 400

        monkeypatch.setattr("app.accounts.settings.bleep_recovery_key_enabled", True)
        backup_payload = {"credential_id": "recovery-key-v1", "salt": b64e(bytes(32)),
                          "nonce": b64e(bytes(12)), "ciphertext": b64e(bytes(48))}
        assert c.put(backup, json=backup_payload, headers=auth(existing["token"])).status_code == 204
        assert c.post(code, headers=auth(second)).status_code == 204
        recovered = c.post(verify, json={"code": "012345"}, headers=auth(second))
        recovery_proof = recovered.json()["account_token"]
        recovered_backup = c.get(backup, headers=auth(recovery_proof)).json()["backup"]
        assert recovered_backup == {"mailbox_id": reg["mailbox_id"], **backup_payload}
        restored = sign_in_device(c, recovery_proof, reg, "restored from backup")
        assert restored["mailbox_id"] == reg["mailbox_id"]
        assert restored["device_id"] not in (existing["device_id"], linked["device_id"])


def test_signup_username_is_published_on_enrollment_and_removable():
    with client() as c:
        password = "password1"
        route = "/v1/accounts"
        requested = {"email": "chosen@example.com", "password": password, "username": "@Chosen_Name"}
        created = c.post(route, json=requested, headers=HDR)
        assert created.status_code == 201, created.text
        taken = c.post(route, json={**requested, "email": "duplicate@example.com"}, headers=HDR)
        assert taken.status_code == 409
        login = c.post(route + "/login", json={"email": "@chosen_name", "password": password}, headers=HDR)
        assert login.json()["setup_pending"]

        def enroll_account(token, name):
            body = register_body()
            kp = body.pop("_kp")
            box = c.post("/v1/mailboxes", json=body, headers=HDR)
            assert box.status_code == 201, box.text
            return sign_in_device(c, token, {**body, **box.json(), "_kp": kp}, name)

        legacy = c.post(route, json={"email": "legacy@example.com", "password": password}, headers=HDR).json()
        other = enroll_account(legacy["account_token"], "older client")
        assert other["handle"].startswith("bleep_")
        directory_headers = auth(other["token"])
        assert c.get("/v1/directory?q=chosen", headers=directory_headers).json() == []
        assert c.put("/v1/handles", json={"handle": "chosen_name"}, headers=auth(other["token"])).status_code == 409
        device = enroll_account(login.json()["account_token"], "chosen name")
        assert device["handle"] == "chosen_name"
        directory = c.get("/v1/directory?q=chosen", headers=directory_headers).json()
        assert [row["handle"] for row in directory] == ["chosen_name"]
        assert all("email" not in row for row in directory)
        assert c.delete("/v1/handles", headers=auth(device["token"])).status_code == 200
        assert c.get("/v1/directory?q=chosen", headers=directory_headers).json() == []
