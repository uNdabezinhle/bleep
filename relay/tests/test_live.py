from app.config import settings
from tests.helpers import b64e, register_body
from tests.test_accounts import HDR, auth, client, sign_in_device


def test_live_pilot_broadcast_chat_and_private_replay(monkeypatch):
    def account(c, name):
        registered = c.post("/v1/accounts", headers=HDR, json={
            "email": f"{name}@example.test", "password": "password1", "username": name,
        }).json()
        body = register_body()
        keys = body.pop("_kp")
        box = c.post("/v1/mailboxes", json=body, headers=HDR)
        device = sign_in_device(c, registered["account_token"], {**body, **box.json(), "_kp": keys}, name)
        return registered, auth(device["token"])

    with client() as c:
        assert c.get("/v1/live/status", headers=HDR).json() == {"enabled": False}
        creator, owner = account(c, "streamer")
        _, viewer = account(c, "viewer")
        monkeypatch.setattr(settings, "bleep_live_enabled", True)
        monkeypatch.setattr(settings, "bleep_live_creators", creator["account_id"])
        monkeypatch.setattr(settings, "bleep_live_origin", "https://media.example.test")
        monkeypatch.setattr(settings, "bleep_live_rtmps", "rtmps://media.example.test:1936")
        monkeypatch.setattr(settings, "bleep_live_worker_secret", "test-worker-secret".ljust(32, "x"))
        worker = {"Authorization": "Bearer " + settings.bleep_live_worker_secret}
        body = {"title": "Live from Bleep", "category": "talk", "source": "android", "record": True}
        assert c.post("/v1/live/broadcasts", headers=viewer, json=body).status_code == 403
        created = c.post("/v1/live/broadcasts", headers=owner, json=body)
        assert created.status_code == 201, created.text
        assert c.post("/v1/live/broadcasts", headers=owner, json=body).status_code == 409
        stream = created.json()
        id = stream["id"]
        path = f"/v1/live/broadcasts/{id}"
        jobs = f"/v1/live/worker/jobs/{id}"
        ingest = "/v1/live/worker/authorize"
        def publish(key, connection):
            return c.post(ingest, headers=worker, json={
                "action": "publish", "path": f"ingest/{id}", "protocol": "rtmp", "id": connection,
                "query": "key=" + key.split("=", 1)[1],
            })

        assert c.get(path, headers=HDR).status_code == 404
        assert c.post(jobs, json={"event": "ready"}).status_code == 403
        rotated = c.post(path + "/rotate", headers=owner).json()
        assert publish(stream["key"], "old").status_code == 403
        assert publish(rotated["key"], "publisher").status_code == 200
        assert publish(rotated["key"], "different").status_code == 403
        assert c.post(jobs, headers=worker, json={"event": "ready"}).json()["state"] == "live"
        assert c.get(path, headers=HDR).json()["playback"].endswith("/index.m3u8")
        assert c.put(path + "/pause", headers=viewer, json={"paused": True}).status_code == 404
        assert c.put(path + "/pause", headers=owner, json={"paused": True}).json() == {"paused": True}
        paused = c.get(path, headers=HDR).json()
        assert paused["paused"] and paused["state"] == "live" and paused["playback"].endswith("/index.m3u8")
        assert c.put(path + "/follow", headers=viewer).json()["following"]
        assert c.get("/v1/live/broadcasts?view=following", headers=viewer).json()["items"][0]["id"] == id
        assert c.post(path + "/chat", headers=HDR, json={"text": "hi"}).status_code == 401
        sent = c.post(path + "/chat", headers=viewer, json={"text": "🎉"}).json()["id"]
        with c.websocket_connect(path + "/chat") as socket:
            assert socket.receive_json()["items"] == [{"id": sent, "handle": "viewer", "text": "🎉"}]
        assert c.put(path + "/pause", headers=owner, json={"paused": False}).json() == {"paused": False}
        assert not c.get(path, headers=HDR).json()["paused"]
        assert c.post(path + f"/chat/{sent}/moderate", headers=viewer, json={"action": "ban"}).status_code == 404
        assert c.post(path + f"/chat/{sent}/moderate", headers=owner, json={"action": "ban"}).status_code == 200
        assert c.post(path + "/chat", headers=viewer, json={"text": "again"}).status_code == 403
        assert c.post(path + "/report", headers=viewer, json={"chat_id": sent, "reason": "Please review"}).status_code == 201
        assert c.post(path + "/end", headers=owner).json()["ended"]
        assert c.post(jobs, headers=worker, json={"event": "replay", "size": 1024}).json()["replay"] == "ready"
        gate = f"/v1/live/worker/playback/{id}/"
        assert c.get(gate + "public", headers=worker).status_code == 403
        preview_token = c.get(path, headers=owner).json()["playback"].split("/")[-2]
        assert c.get(gate + preview_token, headers=worker).status_code == 200
        assert c.put(path + "/replay", headers=owner).json()["replay"] == "published"
        assert c.get(gate + "public", headers=worker).status_code == 200
        assert c.delete(path + "/replay", headers=owner).json()["replay"] == "deleted"
        assert c.get(gate + "public", headers=worker).status_code == 403
