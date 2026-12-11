"""Disposable peer for the opt-in web/Android restore integration tests."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch


def main(directory: str):
    path = Path(directory, "restore.sqlite3").as_posix()
    os.environ.update(
        DATABASE_URL="sqlite+aiosqlite:///" + path,
        BLEEP_ENV="dev",
        SMTP_HOST="",
        BLEEP_RESTORE_OTP_ENABLED="true",
        BLEEP_RECOVERY_KEY_ENABLED="true",
    )
    import uvicorn
    from fastapi.testclient import TestClient

    from app import accounts
    from app.main import app

    with TestClient(app) as client:
        for name in ("android-pair", "android-key", "web-pair", "web-key"):
            response = client.post(
                "/v1/accounts",
                headers={"X-Bleep-Region": "ZA-JHB"},
                json={"email": f"{name}@example.test", "password": "LocalRestoreOnly-721"},
            )
            response.raise_for_status()
            assert response.json()["email_confirmed"]

    with (
        patch.object(accounts, "smtp_configured", return_value=True),
        patch.object(accounts, "_deliver_email"),
        patch.object(accounts.secrets, "randbelow", return_value=12345),
    ):
        uvicorn.run(app, host="127.0.0.1", port=18753)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="bleep-restore-db-") as directory:
        main(directory)
