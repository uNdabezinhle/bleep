# Bleep protocol bind (Personal v1)

Recorded for BLEEP-TM-001 §12 and BLEEP-SDLC-002: the library and construction
used by this tree. This is not a paid audit. Store text must not say “secure”
or “audited” until that review exists.

## Library

| Layer | Construction | Library |
| --- | --- | --- |
| Identity sign | Ed25519 | client: `@noble/curves` · relay: PyNaCl |
| DH | X25519 | `@noble/curves` |
| AEAD | ChaCha20-Poly1305 | `@noble/ciphers` |
| KDF | HKDF-SHA-256 | `@noble/hashes` |
| 1:1 session | X3DH + Double Ratchet (Signal lineage) | this repo `client/src/protocol` |
| PQ hybrid | ML-KEM-768 (FIPS 203) mixed by HKDF(X3DH \|\| KEM), info `bleep-pqxdh-v1` | `@noble/post-quantum` and Bouncy Castle 1.81. Outer envelope stays X25519. A peer with no ML-KEM key stays on X3DH. |
| Group v1 | signed membership on clients; pairwise sealed fan-out | residual T7 group leak |
| Store wrap | PIN → PBKDF2-SHA-256 → AES-256-GCM | Web Crypto |
| Account password | Argon2id verifier | relay: `argon2-cffi` |
| History blob | ChaCha20-Poly1305 under HKDF(device seed) | same AEAD as envelopes |
| Relay bodies | none | relays never see inner plaintext |

## Identity

A Bleep ID is an Ed25519 + X25519 pair made on the device. An account login is
an email and a password. The password opens the account. It does not open
messages. Login does not use a phone number or OTP.

The eight-character display ID is shown in uppercase. Lookup remains
case-insensitive, and the wire value is unchanged.

An optional Bleep number is a 12-digit in-app calling address for a mailbox.
Authenticated clients read or update their sharing preference at
`/v1/bleep-numbers/me` with GET or PUT (the PUT body is `{"enabled":true}`
or `{"enabled":false}`). POST `/v1/bleep-numbers/resolve` takes
`{"number":"123456789012"}` and returns the same signed identity fields
as ID lookup for an active, opted-in mailbox. An unavailable number returns
404 regardless of whether it is unknown, inactive, or hidden. Number
lookups are exact and rate-limited. A Bleep number cannot call a telephone.

A dialler voice offer adds `bleepNumber` to the sealed call payload. A
recipient with dialler support checks that it matches their enabled number
before ringing. Replies use the existing call signalling format.

For an account, the mailbox id and both private keys come from a 16-byte
device seed made on first setup. The client does not show that seed, and there
is no recovery code to type on another device. The relay never receives it.

- Ed25519 seed = HKDF-SHA-256(seed, salt=`bleep-ed`, info=`ed25519`, 32)
- X25519 seed = HKDF-SHA-256(seed, salt=`bleep-x`, info=`x25519`, 32)
- mailbox id = hex(HKDF-SHA-256(seed, salt=`bleep-box`, info=`mailbox`, 16))

A device-only mailbox (no account) still uses a random mailbox id and random
keys. The mailbox routing ID is not the identity public key. Remote unlink
marks the mailbox dead and the client registers a new routing ID (T13).

`GET /v1/mail` returns up to 50 sealed envelopes, oldest first. A current
client sends `X-Bleep-Retain: 1`, and that fetch does not delete the rows.
A fetch without the header still deletes the rows it returned, so an older
app keeps working. When the page is full the response carries
`X-Bleep-Next-Cursor`. The next request passes that value as `cursor`.
The cursor is the creation time and id of the last row, so a client can
walk past envelopes it must leave for another device.
`POST /v1/mail/ack` deletes ids for that mailbox only. A client acks an
envelope after the signature checks and the ratchet opens. It also acks an
envelope whose outer layer this mailbox cannot open, and an inner payload
that is not a signed message: every device of this mailbox shares the
X25519 identity, so that blob can never become mail. If the ratchet does
not open, the envelope stays until a device that can open it acks it, or
until the TTL sweep. There is still no sender column. An envelope is at
most 1 MiB. The mailbox quota stays 64 MiB. A sealed file the client puts
inside an envelope stays under 512 KB before encoding.

A 1:1 call is a sealed payload `kind=call`. `phase` is `offer`, `answer`,
`ice`, `hangup`, or `missed`. The SDP and the ICE candidate are inside that
payload. The relay cannot read them. TURN is that box on port 3478.
A signed-in phone asks `GET /v1/turn` for the user and password. The
website still receives those from its build. TURN does not receive a name. A group, a chamber, and a public channel have no
call. The call runs while that Bleep process is open.
A missed call is a thread row whose text is `Missed call`.

## Account, devices, history, directory

The relay stores the normalized email, an Argon2id verifier, one mailbox id,
and devices (id, label, SHA-256 credential hash, hour-band, revoked,
erase_requested). It does not store a private key or a
plaintext vault.

Mailbox tokens: a legacy box is `{mailbox}.{exp}.{mac}`. An account-linked box
is `{mailbox}.{device}.{exp}.{mac}` and the token route requires a live device
credential. Erase sets `erase_requested` and revokes that credential. The wipe
runs the next time that device contacts the relay. A device that never comes
back keeps its local files. An erased device cannot upload history.

History is one sealed blob per account (ciphertext, 12-byte nonce, generation,
size). The key is HKDF-SHA-256(seed, salt=`bleep-hist`, info=`bleep-history-v1`,
32). There is no thread table and no sender column. Current blobs use
`kind=shared-v1`. Shared fields are peers, threads, messages (text and
attachment ids, not raw bytes), and requests. A direct thread id is `dm:`
plus the two mailbox ids in sorted order. A group thread id is `g:` plus
the group id. Both clients show that thread. Chamber threads stay out of
this blob. `sessions` holds one ratchet dump per peer, the same fields a
client already stores (`dhsSk`, `dhsPk`, `dhr`, `rk`, `cks`, `ckr`, `ns`,
`nr`, `pn`, `skipped`). A history pull keeps that dump beside the live
session and does not load it. A send pulls first. If the dump is there, that
send continues the same session and does not start another X3DH. The
advanced dump is pushed immediately. A second stale generation stops the
send. Each client also keeps a pocket the other must round-trip unchanged:
`web` holds that client's settings, `android` holds the Android prekey
snapshot. Older `web` and `android` blobs still decrypt. Private keys, the
device seed, and device credentials stay out of the blob. Leaving a group
is a sealed `ctrl` op `leave-group` to the current members. The relay still
cannot read the group.

Attachment bytes are separate rows at `PUT/GET /v1/history/files/{id}`
(nonce, ciphertext, size, mime, name), same history key, same size cap as an
envelope. A Chamber is not in the main blob. While unlocked, the client uploads
one sealed extra at `PUT /v1/history/extras/{id}`. That key is
HKDF(PIN, salt=chamber id, info=`bleep-chamber-v1`). Opening Bleep does not open the Chamber.

`POST /v1/accounts/devices/{id}/erase` marks that device. It does not unlink
the mailbox. `POST /v1/accounts/close` checks the password, deletes the
account, devices, reset and confirm tokens, history blob, file rows, and extra
blobs, and marks the mailbox unlinked so the email can be reused. The password
is not stored as a reason and is not logged.

When SMTP is set, signup still creates the account and mails a single-use
confirm link (hashed, 30 minutes). A device cannot be added until that link is
opened. The link does not contain a device key. When SMTP is not set,
signup still works and the response says the address was not confirmed because
reset mail is not configured.

Signup accepts a `username` and reserves it until the first mailbox is
enrolled. The relay then publishes it as the mailbox handle. Older clients
that omit the field get a random Bleep handle. Existing accounts retain
their current published or unpublished state. Users can change their handle
or remove it from the directory. A removed handle also stops working for
sign-in. Email sign-in remains available.

`GET /v1/directory?q=` is a prefix of a published handle, at least 2 characters,
authenticated with a mailbox token, 20 hits, rate-limited. `_` and `%` in the
query are literal. Hits return the handle, the Ed25519 and X25519 identity
keys, the registration signature, and the ML-KEM public key with its
signature when both were stored. They never return email. Queries are not
stored. Exact `@handle` and short-id resolve return the same identity
fields. Search by email or display name is not a route.

A client that adds someone by handle, short id, or directory verifies the
registration signature (`BLEEP-REG-v1|<mailbox id>|<x25519 public>`) under
the Ed25519 key before it keeps the X25519 key. It rejects the row when the
signature is missing or wrong. Before X3DH it checks that the prekey bundle
is for that same identity, that the signed prekey verifies
(`BLEEP-SPK-v1|` plus the 4-byte key id plus the public key), and that an
ML-KEM key verifies (`BLEEP-MLKEM-v1|` plus the public key). A bad signature
aborts the session. A mailbox registered before those signatures were stored
can still be added from a Bleep code, because that code already carries both
identity keys, and the signed prekey on the bundle is still checked. A
handle lookup of that older mailbox fails until it registers again.

The first sealed message may include `ikem` and `ikem_sig`, the sender's
ML-KEM public key and the same ML-KEM signature. The receiver keeps the key
only when that signature verifies. One-time prekey private keys are deleted
on the client after the first message that uses them opens. The relay pops
an one-time prekey with a single `DELETE … RETURNING`.

Password reset stores a single-use token hash for 30 minutes and replaces the
verifier only. The mail does not contain a device key. A known email and
an unknown email get the same sentence. Until SMTP is set, the response says
reset mail is not configured.

Bleep code (also the QR payload):

```
BLEEP1:<region>:<mailbox_id>:<ed25519_b64url>:<x25519_b64url>
```

Safety number (`BLEEP-SAFETY-v2`): 60 decimal digits, 12 groups of 5. Each
side is `ed25519 (32) || x25519 (32) || flag || ml-kem-768 public`. The flag
is `0x01` when that side has a 1184-byte ML-KEM key and `0x00` otherwise.
The two encodings are sorted as unsigned bytes. The digest is
SHA-512(`BLEEP-SAFETY-v2|` || first || second). Each group is five digest
bytes, big-endian, mod 100000, padded to five digits. Web and Android use
this construction. A client includes ML-KEM for both parties when it has
verified both keys, and for neither party until then, so the two phones
show the same number. A number from an older build, which hashed only the
Ed25519 keys, will not match. A key-change is a blocking warning, not a
toast (T5). The shared vector is `testdata/safety-v2.json`.

## Sealed mailbox

Relays store `{dest_mailbox_id, blob, created_at, expires_at, size}`. There is
**no sender column**. Default TTL is 36 hours, cap 36 hours (hours, not
months). The blob is:

```
version (1 byte) || eph_x25519_pub (32) || nonce (12) || chacha20poly1305(inner)
```

Outer key = HKDF(DH(eph, dest_identity_x25519), info=`bleep-outer-v1`). Only
the destination identity private key opens it. Inner JSON names the sender,
carries the ratchet header, and is Ed25519-signed.

Authenticated drop is required (mailbox token) so unsigned mail cannot fill a
box (T24/T25). The authenticated mailbox ID is used for quota and then
discarded — it is not written next to the destination (T7).

Wake-up (WebSocket and Web Push) payload is `{"v":1,"wake":true}` only (T10). A push subscription stores the browser endpoint. The notice does not include the message or the sender. Android listening is an opt-in foreground loop on the phone. It stops when the process is killed. A phone ring for a call is a blank "Bleep" notice on that device after the sealed offer opens. Quiet hours, a send-later queue, and a star stay on the device. A group poll and each vote are sealed messages. The relay has no schedule, no tally, and no star column.

## Holdings the relay may produce

See `GET /v1/ops/holdings/{mailbox_id}` (ops token) and BLEEP-SDLC-008. Typical
yield: mailbox created band, last connect hour-band, whether a handle was
published, envelope count still inside TTL, the account email when the mailbox
is linked, the sealed history size, and counts of sealed file rows and extra
blobs. Never plaintext, never the device seed, never a recipient×sender edge
list, never Guardian hits, never a Chamber flag. Reading history still takes
a device that already has the key. Reading a Chamber extra
takes the Chamber PIN.

## Region

Default and only v1 pin: `ZA-JHB`. Clients send `X-Bleep-Region`. A mismatch
returns `421` and the client fails closed (T21). Silent roam is a bug.

## Chamber and Guardian

A public channel post is plaintext on the relay. Any live mailbox can read it. The relay does not answer last-seen or online. `GET /v1/presence` requires a live device and is rate-limited, and its body is an empty list. Mail fetch still records an hour-band in `last_connect_band`. It does not publish a precise timestamp. Live location is a sealed 1:1 message the sender starts and can stop. It is not a background tracker. The Android client sets FLAG_SECURE, which blocks the system screenshot and screen recording. A photograph of the screen still works. The browser cannot stop a screenshot. `/v1/wake` checks the device the same way an HTTP route does, and closes the socket when that device is revoked or erased.

Chamber and Guardian are client modes. A Chamber is a fresh keypair + mailbox
+ store + lock + burn deadline. The relay stores an extra ciphertext under an
id the client chose and does not mark mailboxes as Chambers. Guardian runs on
the composer buffer before `seal()` and on inbound plaintext after decrypt. It
never phones home.
## Device linking

### Status and scheduled calls

Status posts, revisions, and deletion markers travel only as sealed
control messages to accepted contacts. A revision is scoped to the original
sender and status ID, and keeps the original expiry. A deletion wins over
an edit and is kept until expiry to suppress out-of-order updates. Older
clients can still display an original status until it expires.

One-to-one BleepMeet invitations use a sealed `bleep-meeting` control
message with a stable ID, host and guest mailbox IDs, title, description,
UTC timestamps in milliseconds, a time-zone ID, call type, revision, and
cancellation marker. Only the host may update or cancel the event. The
shared encrypted history carries the calendar between approved devices.
Joining a scheduled event opens the existing one-to-one call flow.
RSVPs use a separate sealed `bleep-meeting-rsvp` control message with
the meeting ID, invitation revision, and response (accepted, tentative, or
declined, with a timestamp). Older clients ignore tentative RSVP controls.
In shared history, tentative responses use optional `tentativeAt` on the
meeting so older clients can still open the event.
Only the guest can reply. The host ignores replies for cancelled meetings
and earlier revisions. Rescheduling clears the reply.
While Bleep is open and unlocked, the client displays a generic reminder
within 15 minutes of a meeting's start. Opening or dismissing a reminder saves a receipt per event revision in
that device's encrypted vault. Other reminders wait until the current one
is handled or no longer applies. This does not
schedule operating-system notifications while Bleep is closed or locked.

Bleep Plans uses the same meeting invitation. The host's encrypted local
vault saves the original message ID by meeting ID. The link is not sent or
included in shared history. Only text added to the description is shared.
A check-in uses a sealed `bleep-check-in` control with the meeting participants,
deadline in `start`, `end` one millisecond later, and `checkIn: true`.
Only the host can send an update, cancel, or add `arrivedAt`. The guest uses
the revision-bound RSVP to acknowledge the request and separately acknowledge
arrival. The guest can decline the request or withdraw their confirmation
before receiving an arrival. A client that knows the guest declined
suppresses missed-deadline reminders and rejects later arrival updates for
that check-in. A send records relay acceptance. Acknowledgement is explicit. A
failed send can be retried. The guest's unlocked app displays the missed
deadline based on the latest received state. No server timer, background
notification, or location is used.

Guardian Pause analyses incoming one-to-one text on the device and adds no
relay fields.

Channel search uses the optional `q` query parameter on `/v1/channels`.
Following a channel is saved in the current device's encrypted vault.
The relay does not keep a follower list.

For a live interoperability check, start a fresh disposable relay bound to
`127.0.0.1` with SQLite in memory and SMTP disabled. In two terminals set
`BLEEP_ANDROID_INTEROP_RELAY` to the same loopback HTTP URL. Run
`npm test -- --run src/meetings/delivery.live.test.ts` from `client/` and
`gradlew testDebugUnitTest --rerun --tests '*MeetingInteropTest'` from
`android/` concurrently. The tests create throwaway identities and exchange
sealed messages. Restart the disposable relay before repeating the check
because the interoperability identities are deterministic test fixtures.

The Marketplace listings pilot (`BLEEP_MARKETPLACE_ENABLED`) uses
`/v1/marketplace/listings`. Listed prices are integer ZAR cents.
Authenticated accounts can browse and publish physical-goods listings;
only the seller's account can close a listing. It has no checkout.
Bleep Grid and Bleep Match currently run locally and add no relay or
payment protocol.

The recovery-key pilot (`BLEEP_RECOVERY_KEY_ENABLED`) lets an enrolled web
device provision a backup after verifying its local PIN. A random 32-byte
key stays with the user. The relay stores the existing vault backup envelope
with `credential_id=recovery-key-v1`; it never receives the recovery key.
After account sign-in, web and Android can decrypt the envelope locally,
verify the recovered mailbox identity, and enroll with a distinct device
credential. Shared history continues to use its separate sealed endpoint.
Only one backup method is stored per account. Chamber history is separate
and remains locked by its own key and expiry.
To replace a backup, the web client verifies the candidate locally and
sends the currently observed version in `expected_nonce`. A stale version
returns 409 and leaves the stored backup intact.

### Email verification for mailbox restore

When `BLEEP_RESTORE_OTP_ENABLED` is enabled, sign-in for an existing mailbox
returns `restore_otp_required`. The new client can request a code with
`POST /v1/accounts/restore-code` and submit it with
`POST /v1/accounts/restore-code/verify`. The relay sends a six-digit code
to the verified account email. The code is valid for ten minutes, with a
60-second resend cooldown and five attempts per challenge. Each resend
replaces the previous challenge.

Verification returns a short-lived account token augmented with an
enrollment proof. Use it for pairing, backup download, and enrollment.
The server binds the proof to the sign-in attempt and current mailbox,
and consumes it in the enrollment transaction. Existing device tokens
continue to work. The OTP cannot decrypt a backup or supply the mailbox
signature. Web and Android can provision the same recovery-key format
when `BLEEP_RECOVERY_KEY_ENABLED` is enabled.

The relay creates `restore_challenges` on startup. Keep the OTP flag off
until both clients support it. Use configured SMTP and test pairing and
recovery in staging before enabling it in production.

For the cross-client test, run `python -m tests.restore_relay` from
`relay/`. It starts a disposable loopback relay on port 18753 with
mock email and four throwaway accounts. Set `BLEEP_RESTORE_TEST_RELAY`
to `http://127.0.0.1:18753` and `BLEEP_RESTORE_TEST_DIR` to the same
new empty temporary directory for both test processes. Run
`npm test -- src/protocol/restore.live.test.ts` from `client/` and
`gradlew testDebugUnitTest --tests '*RestoreInteropTest'` from `android/`
concurrently.

### Communities pilot

`BLEEP_COMMUNITIES_ENABLED` enables the separate account-scoped
`/v1/communities` API. Signed-in enrolled devices can preview and search
communities. Membership is required to publish or comment. Post URLs
identify the community and post, and readers must sign in. Posts, comments,
and uploaded media are readable by the relay and are not in mailbox backups.
Pilot attachments support PNG, JPEG, WebP and MP4 up to 4 MiB each, with
a 64 MiB storage cap per community. Channels remain independent.
Community owners can remove content or close their community. Reports are
available to relay operators at `/v1/communities/ops/reports` with the
existing ops credential.

After account sign-in, a new device can request a five-minute link for its existing mailbox. Its QR contains the request ID, mailbox ID, and a freshly generated X25519 public key. An active device on that account must explicitly approve the request after verifying its local vault PIN.

The approving device sends a signed, ChaCha20-Poly1305 encrypted transfer containing the identity seed, display name, and available mailbox prekeys. The key derives from ephemeral X25519 and HKDF-SHA256. The request ID, mailbox, recipient and sender keys, and nonce are authenticated using the UTF-8 string `BLEEP-LINK1:<id>:<mailbox>:<recipient-key>:<sender-key>:<nonce>`. The Ed25519 signature covers that string followed by a colon and the base64url ciphertext. The transfer consists of the sender key, nonce, ciphertext, and signature, encoded as unpadded base64url and joined with dots.

The new device verifies the transfer against the relay-provided mailbox signing key and checks that the decrypted seed derives the same signing key and mailbox. Enrollment consumes the approved request and issues a separate device credential. The new device retrieves available shared history through the existing sealed history API. The pairing transfer does not contain Chamber data or device credentials.

## BleepLive

`/v1/live` provides public broadcast discovery, watch metadata, and a live
chat WebSocket. Signed-in devices can follow channels, post or report chat
messages, and report broadcasts. Allowlisted accounts with published handles
can provision broadcasts. Creator and operator moderation checks are
account-scoped. Media ingest and worker callbacks are authenticated
separately from mailbox credentials.

The creator can update a web or Android broadcast with
`PUT /v1/live/broadcasts/{id}/pause` and a JSON boolean `paused`. Watch
metadata includes `paused` while the broadcast remains live, so chat and
playback retain the same broadcast ID. The broadcasting client replaces the
camera feed and silences the microphone during the pause.

Live video, published replays, and broadcast chat are public content. The
dedicated media host handles video and replay files. The relay only stores
the control state, chat, follows, and reports for this feature.

See [BleepLive media host](../deploy/live/README.md) for the pilot deployment.
