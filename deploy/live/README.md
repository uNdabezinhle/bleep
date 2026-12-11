# BleepLive media host

BleepLive uses a dedicated Docker host for MediaMTX, FFmpeg, and the HTTPS
media edge. The Bleep relay handles authorization, discovery, chat, reports,
and recording state. It does not carry video or store recordings.

## Pilot configuration

1. Give the media host a public DNS name and place a trusted certificate in
   `LIVE_TLS_DIR` as `fullchain.pem` and `privkey.pem`. Include the exact
   RTMPS hostname as a DNS subject alternative name for Android publishing.
   Restart the media edge and ingest services after certificate renewal. Expose HTTPS on TCP
   443, RTMPS on TCP 1936, and browser media on UDP 8189. Keep the RTSP,
   MediaMTX control API, and worker ports on the project Docker network.
2. On the relay set `BLEEP_LIVE_ORIGIN` to the media HTTPS origin and
   `BLEEP_LIVE_RTMPS` to its RTMPS origin including port 1936. Set
   `BLEEP_LIVE_CREATORS` and `BLEEP_LIVE_MODERATORS` to comma-separated
   **account IDs**. A creator also needs a published handle. Use the same
   high-entropy `BLEEP_LIVE_WORKER_SECRET` on the relay and media host.
3. On the media host set `LIVE_HOST` to the public media hostname and
   `BLEEP_RELAY` to the relay HTTPS origin. Run
   `docker compose -f compose.yml up -d --build` from this directory.
   Keep the media volume on a dedicated disk. The worker stops accepting
   new encoders if its volume has less than 4 GiB free.
4. Enable `BLEEP_LIVE_ENABLED` in staging first. Test a desktop browser,
   Android, and OBS. For OBS, use the Server and Stream key shown by the
   studio with H.264 video, AAC audio, and a two-second keyframe interval.
   Check camera/microphone permissions and UDP reachability on real networks.
   For a restrictive network, test the browser with Bleep's configured TURN.
5. Measure three concurrent broadcasts and 50 viewers per broadcast before
   widening the pilot. Capture playback delay, dropped frames, worker CPU,
   relay request rate, egress, and media disk usage. Keep the feature off
   in production until review.

The media worker normalizes input to 720p H.264/AAC and serves one-second
HLS segments. It processes opted-in recordings into private MP4 replays.
Private replays expire after seven days. The per-creator replay limit is
2 GiB. Playback requests are checked against current publication state.
Pilot broadcasts are capped at four hours, a starting session expires
after five minutes, and the worker reconciles disconnected streams.

Keep the worker secret out of command output and access logs. The RTMPS
stream key is a per-broadcast bearer credential. Use the creator studio to
rotate it while waiting for OBS, or end the broadcast to revoke it.

[MediaMTX](https://mediamtx.org/docs/kickoff/introduction) ·
[RootEncoder](https://github.com/pedroSG94/RootEncoder)
