from app.config import settings
from tests.test_accounts import client
from tests.test_communities import device


def test_marketplace_search_pricing_and_ownership(monkeypatch):
    path = "/v1/marketplace/listings"
    listing = {"title": "Desk lamp", "description": "Working desk lamp", "category": "home", "price_cents": 12550}
    with client() as c:
        seller = device(c, "seller@example.test")
        reader = device(c, "buyer@example.test")
        assert c.get(path, headers=seller).status_code == 404
        monkeypatch.setattr(settings, "bleep_marketplace_enabled", True)
        assert c.get(path).status_code == 401
        assert c.post(path, json={**listing, "price_cents": "12550"}, headers=seller).status_code == 422
        created = c.post(path, json=listing, headers=seller)
        assert created.status_code == 201, created.text
        assert created.json()["currency"] == "ZAR"
        assert created.json()["mine"] is True
        found = c.get(path, params={"q": "LAMP", "category": "home"}, headers=reader).json()["items"]
        assert len(found) == 1 and found[0]["price_cents"] == 12550 and found[0]["mine"] is False
        assert "seller_account" not in found[0]
        item = f"{path}/{created.json()['id']}"
        assert c.delete(item, headers=reader).status_code == 404
        assert c.delete(item, headers=seller).status_code == 200
        assert c.get(path, headers=reader).json()["items"] == []
