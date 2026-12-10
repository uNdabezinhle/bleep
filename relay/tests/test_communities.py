from tests.helpers import register_body
from tests.test_accounts import HDR, auth, client, sign_in_device

from app.config import settings


def device(client, email):
    account = client.post("/v1/accounts", json={"email": email, "password": "password1"}, headers=HDR).json()
    body = register_body()
    keys = body.pop("_kp")
    result = client.post("/v1/mailboxes", json=body, headers=HDR)
    assert result.status_code == 201
    reg = {**body, **result.json(), "_kp": keys}
    return auth(sign_in_device(client, account["account_token"], reg, "test")["token"])


def test_community_visibility_membership_discussion_and_media(monkeypatch):
    base = "/v1/communities"
    with client() as c:
        owner = device(c, "community-owner@example.test")
        reader = device(c, "community-reader@example.test")
        assert c.get(base, headers=owner).status_code == 404
        monkeypatch.setattr(settings, "bleep_communities_enabled", True)
        assert c.get(base).status_code == 401
        created = c.post(base, json={"name": "Local Football", "description": "Match discussion"}, headers=owner)
        assert created.status_code == 201, created.text
        room = f"{base}/{created.json()['id']}"
        assert c.get(base, params={"q": "FOOT"}, headers=reader).json()["items"][0]["joined"] is False
        post = c.post(f"{room}/posts", json={"text": "Kickoff soon"}, headers=owner)
        assert post.status_code == 201, post.text
        path = f"{room}/posts/{post.json()['id']}"
        assert c.get(path, headers=reader).json()["post"]["text"] == "Kickoff soon"
        assert c.post(f"{path}/comments", json={"text": "Hello"}, headers=reader).status_code == 403
        assert c.put(f"{room}/membership", headers=reader).status_code == 200
        comment = c.post(f"{path}/comments", json={"text": "Hello"}, headers=reader)
        assert comment.status_code == 201
        assert c.get(path, headers=owner).json()["items"][0]["text"] == "Hello"
        assert c.put(f"{path}/report", json={"reason": "Needs review"}, headers=reader).status_code == 200
        assert c.put(f"{path}/media", content=b"<html>", headers={**owner, "Content-Type": "image/png"}).status_code == 415
        png_signature = b"\x89PNG\r\n\x1a\n"
        assert c.put(f"{path}/media", content=png_signature, headers={**owner, "Content-Type": "image/png"}).status_code == 200
        assert c.get(f"{path}/media").status_code == 401
        media = c.get(f"{path}/media", headers=reader)
        assert media.content == png_signature and media.headers["x-content-type-options"] == "nosniff"
        assert c.delete(f"{room}/membership", headers=reader).status_code == 200
        assert c.post(f"{room}/posts", json={"text": "After leaving"}, headers=reader).status_code == 403
        assert c.delete(path, headers=reader).status_code == 403
        assert c.delete(room, headers=owner).status_code == 200
        assert c.get(path, headers=reader).status_code == 404
