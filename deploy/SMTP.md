# Outbound-only SMTP on EC2

Run Postfix on the same Linux VM as Bleep. The relay container submits over STARTTLS on the Docker bridge. Postfix delivers directly to recipient servers over TCP 25. Keep public inbound SMTP closed. No MX change is needed for this setup.

Before enabling signup email, confirm that the VM has a stable Elastic IP, request [AWS outbound TCP 25 access](https://repost.aws/knowledge-center/ec2-port-25-throttle), and set the IP's PTR to `mail.bleep.de5.net`. Confirm the hostname resolves back to that IP. Obtain a publicly trusted TLS certificate for that hostname and arrange automatic renewal with a Postfix reload. Use DNS validation if Caddy already owns ports 80 and 443.

On the Bleep VM, install Postfix and disable its default network `smtp inet` listener in `/etc/postfix/master.cf`. Add this service in `master.cf`. The source restriction applies to both the submission connection and relay authorization.

```text
172.28.10.1:587 inet n - n - - smtpd
  -o smtpd_tls_security_level=encrypt
  -o mynetworks=172.28.10.40/32
  -o smtpd_client_restrictions=permit_mynetworks,reject
  -o smtpd_relay_restrictions=permit_mynetworks,reject
```

Set these options in `/etc/postfix/main.cf`. Supply actual certificate paths and configure DKIM signing with an outbound milter such as OpenDKIM before sending customer mail.

```ini
myhostname = mail.bleep.de5.net
mydestination =
relayhost =
inet_protocols = ipv4
smtp_tls_security_level = may
smtpd_tls_cert_file = /path/to/fullchain.pem
smtpd_tls_key_file = /path/to/privkey.pem
```

Publish SPF authorizing the Elastic IP for `bleep.de5.net` (merge it into any existing SPF record), publish the DKIM public key from your signer, and start DMARC in monitoring mode if there is no existing policy. For bounce handling, use a monitored return address before expanding beyond a pilot.

Start the base/public Compose deployment first so the bridge gateway exists. Ensure Postfix starts after the Docker bridge is up on reboot. Run `sudo postfix check`, restart Postfix, and check `sudo ss -ltnp` for a listener on `172.28.10.1:587` only. Set the following values in the private `.env`.

```dotenv
BLEEP_SMTP_HOSTNAME=mail.bleep.de5.net
SMTP_FROM=no-reply@bleep.de5.net
SMTP_USER=
SMTP_PASS=
```

Apply the overlay from the repository root.

```sh
docker compose -f docker-compose.yml -f deploy/compose.public.yml -f deploy/compose.smtp.yml up -d --build relay
```

Confirm the relay is healthy. Check that another container on the bridge cannot submit mail. Sign up with an external test address, confirm the new account, and complete a password reset. Check message headers for aligned SPF, DKIM, and DMARC, and check the Postfix queue for deferred delivery. If the pilot fails, remove the SMTP overlay and clear `SMTP_HOST` and `SMTP_FROM` before recreating the relay. Inspect the queue before retrying so delayed test messages are accounted for.
