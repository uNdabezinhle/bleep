"""Templates for transactional account emails."""

from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import formataddr
from html import escape


@dataclass(frozen=True)
class AccountEmail:
    subject: str
    heading: str
    intro: str
    action: str
    next_step: str
    unexpected: str
    sign_off: str
    signature: str


CONFIRM_ADDRESS = AccountEmail(
    subject="Confirm your email address for Bleep",
    heading="Welcome to Bleep",
    intro="Thanks for signing up. Confirm that this email address belongs to you to finish setting up your Bleep account.",
    action="Confirm email address",
    next_step="After you confirm your address, return to Bleep to continue setting up your account.",
    unexpected="If you didn’t sign up for Bleep, you can ignore this email.",
    sign_off="Yours truly,",
    signature="The Bleep Team",
)

RESET_PASSWORD = AccountEmail(
    subject="Reset your Bleep password",
    heading="Reset your password",
    intro="We received a request to reset the password for your Bleep account. Use the link below to choose a new password.",
    action="Choose a new password",
    next_step="Once you save your new password, use it the next time you sign in to Bleep.",
    unexpected="If you didn’t request this reset, ignore this email. Your password will stay the same.",
    sign_off="Sincerely yours,",
    signature="Bleep Support",
)


def build_account_email(sender: str, recipient: str, template: AccountEmail, link: str) -> EmailMessage:
    expiry = "This link expires in 30 minutes."
    fallback = "If the button doesn’t work, copy and paste this link into your browser:"
    msg = EmailMessage()
    msg["From"] = formataddr((template.signature, sender))
    msg["To"] = recipient
    msg["Subject"] = template.subject
    msg.set_content(
        f"{template.heading}\n\nHi there,\n\n{template.intro}\n\n"
        f"{template.action}:\n{link}\n\n{expiry}\n\n{template.next_step}\n\n"
        f"{template.unexpected}\n\n{template.sign_off}\n{template.signature}\n"
    )
    url = escape(link, quote=True)
    msg.add_alternative(
        f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#edf2f7;color:#18263a;font-family:Arial,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#edf2f7">
    <tr><td align="center" style="padding:28px 12px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background:#fff">
        <tr><td style="background:#14263e;color:#fff;padding:20px 28px;font-size:22px;font-weight:bold">Bleep</td></tr>
        <tr><td style="padding:28px;font-size:16px;line-height:1.6">
          <h1 style="margin:0 0 16px;font-size:28px;line-height:1.2">{escape(template.heading)}</h1>
          <p>Hi there,</p>
          <p>{escape(template.intro)}</p>
          <table role="presentation" cellspacing="0" cellpadding="0" style="margin:22px 0">
            <tr><td style="background:#174eaf;border-radius:6px">
              <a href="{url}" style="display:inline-block;padding:12px 20px;color:#fff;font-weight:bold;text-decoration:none">{escape(template.action)}</a>
            </td></tr>
          </table>
          <p><strong>{expiry}</strong> {escape(template.next_step)}</p>
          <p style="color:#42536a;font-size:14px">{fallback}<br>
            <a href="{url}" style="color:#174eaf;overflow-wrap:anywhere;word-break:break-all">{url}</a>
          </p>
          <p style="margin:24px 0;padding-top:16px;border-top:1px solid #dce4ef">{escape(template.unexpected)}</p>
          <p style="margin-bottom:0">{escape(template.sign_off)}<br><strong>{escape(template.signature)}</strong></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>""",
        subtype="html",
    )
    return msg


def build_restore_email(sender: str, recipient: str, code: str) -> EmailMessage:
    msg = EmailMessage()
    msg["From"] = formataddr(("Bleep Support", sender))
    msg["To"] = recipient
    msg["Subject"] = "Your Bleep device verification code"
    intro = "Enter this code in Bleep to continue restoring your mailbox on a new device."
    expiry = "The code expires in 10 minutes. If you did not request it, you can ignore this email."
    msg.set_content(f"Hi there,\n\n{intro}\n\n{code}\n\n{expiry}\n\nSincerely yours,\nBleep Support\n")
    msg.add_alternative(
        f'<section style="font-family:Arial,sans-serif;color:#18263a;padding:24px">'
        f'<h1>Bleep device verification</h1><p>{intro}</p>'
        f'<p style="font-size:30px;font-weight:bold;letter-spacing:6px">{escape(code)}</p>'
        f'<p>{expiry}</p><p>Sincerely yours,<br>Bleep Support</p></section>',
        subtype="html",
    )
    return msg
