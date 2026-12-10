from tests.test_relay import HDR, client, register


def test_channel_is_plaintext_and_presence_is_not_an_oracle():
    with client() as c:
        a = register(c)
        b = register(c)
        auth = {**HDR, "Authorization": f"Bearer {a['token']}"}
        made = c.post("/v1/channels", json={"name": "Joburg"}, headers=auth)
        assert made.status_code == 201, made.text
        cid = made.json()["id"]
        assert made.json()["plaintext"] is True
        posted = c.post(f"/v1/channels/{cid}/posts", json={"text": "hello room", "name": "Ada"}, headers=auth)
        assert posted.status_code == 201, posted.text
        other = {**HDR, "Authorization": f"Bearer {b['token']}"}
        search = c.get("/v1/channels", params={"q": "BURG"}, headers=other)
        assert search.json()["items"] == [{"id": cid, "name": "Joburg"}]
        assert c.get("/v1/channels", params={"q": "%"}, headers=other).json()["items"] == []
        got = c.get(f"/v1/channels/{cid}/posts", headers=other)
        assert got.status_code == 200
        assert got.json()["posts"][0]["text"] == "hello room"
        c.get("/v1/mail", headers=auth)
        seen = c.get(f"/v1/presence?mailbox_id={a['mailbox_id']}", headers=other)
        assert seen.status_code == 200, seen.text
        assert seen.json() == {"items": []}
        anon = c.get(f"/v1/presence?mailbox_id={a['mailbox_id']}", headers=HDR)
        assert anon.status_code == 401
