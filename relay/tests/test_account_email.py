import pytest

from app.account_email import CONFIRM_ADDRESS, RESET_PASSWORD, build_account_email


@pytest.mark.parametrize(
    ("template", "query", "action", "sign_off", "signature"),
    [
        (CONFIRM_ADDRESS, "confirm", "Confirm email address", "Yours truly,", "The Bleep Team"),
        (RESET_PASSWORD, "reset", "Choose a new password", "Sincerely yours,", "Bleep Support"),
    ],
)
def test_account_email_contains_plain_text_and_html(template, query, action, sign_off, signature):
    link = f"https://bleep.example/register?{query}=test&source=email"
    message = build_account_email("no-reply@bleep.example", "reader@example.com", template, link)

    assert message["Subject"] == template.subject
    assert message["From"].addresses[0].addr_spec == "no-reply@bleep.example"
    assert message["To"] == "reader@example.com"
    assert message.get_content_type() == "multipart/alternative"
    plain = message.get_body(preferencelist=("plain",)).get_content()
    html = message.get_body(preferencelist=("html",)).get_content()
    assert link in plain
    assert f'href="{link.replace("&", "&amp;")}"' in html
    for body in (plain, html):
        assert action in body
        assert "expires in 30 minutes" in body
        assert "ignore this email" in body
        assert sign_off in body
        assert signature in body
