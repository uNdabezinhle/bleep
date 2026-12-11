"""Normalize MediaMTX inputs and manage private live/replay media."""

import json
import logging
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path("/media")
RELAY = os.environ["BLEEP_RELAY"].rstrip("/") + "/v1/live/worker"
SECRET = os.environ["BLEEP_LIVE_WORKER_SECRET"]
MEDIA = "http://ingest:9997/v3"
BROADCAST_ID = re.compile(r"[0-9a-f]{32}")
MAX_REPLAY = 2 * 1024**3
assert RELAY.startswith("https://") and len(SECRET) >= 32
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")


def request(url, body=None, *, authenticated=True):
    headers = {"Content-Type": "application/json"}
    if authenticated:
        headers["Authorization"] = f"Bearer {SECRET}"
    data = json.dumps(body).encode() if body is not None else None
    with urlopen(Request(url, data, headers), timeout=7) as response:
        raw = response.read()
        return json.loads(raw) if raw else {}


class Gateway(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path != "/authorize":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 8192:
                raise ValueError()
            body = json.loads(self.rfile.read(length))
            request(RELAY + "/authorize", body)
        except (ValueError, HTTPError, URLError, TimeoutError):
            self.send_error(403)
            return
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if not re.fullmatch(r"/playback/[0-9a-f]{32}/(?:live|public|[0-9a-f]{64})", self.path):
            self.send_error(404)
            return
        try:
            request(RELAY + self.path)
        except (HTTPError, URLError, TimeoutError):
            self.send_error(403)
            return
        self.send_response(204)
        self.end_headers()


def media_jobs():
    return request(RELAY + "/jobs")["items"]


def report(id, event, size=0):
    return request(f"{RELAY}/jobs/{id}", {"event": event, "size": size})


def kick(source):
    if not source:
        return
    # MediaMTX maintains separate lists for WHIP sessions and RTMP connections.
    name = {"webRTCSession": "webrtcsessions", "rtmpConn": "rtmpconns"}.get(source.get("type"))
    id = source.get("id", "")
    if name and re.fullmatch(r"[0-9a-f-]{36}", id):
        try:
            request(f"{MEDIA}/{name}/kick/{id}", {}, authenticated=False)
        except HTTPError as error:
            if error.code != 404:
                raise


def encoder(id, record):
    directory = ROOT / id
    live = directory / "live"
    shutil.rmtree(live, ignore_errors=True)
    live.mkdir(parents=True, exist_ok=True)
    output = "[f=hls:hls_time=1:hls_list_size=6:hls_flags=delete_segments+independent_segments+temp_file:"              f"hls_segment_filename={live}/segment-%08d.ts]{live}/index.m3u8"
    if record:
        output += f"|[onfail=ignore:f=mp4:movflags=frag_keyframe+empty_moov]{directory}/recording.mp4"
    return subprocess.Popen([
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-rtsp_transport", "tcp",
        "-timeout", "12000000", "-i", f"rtsp://ingest:8554/ingest/{id}",
        "-map", "0:v:0", "-map", "0:a:0?", "-vf",
        "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:(ow-iw)/2:(oh-ih)/2",
        "-r", "30", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0",
        "-c:v", "libx264", "-profile:v", "main", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        "-b:v", "2000k", "-maxrate", "2200k", "-bufsize", "4400k", "-threads", "2",
        "-c:a", "aac", "-b:a", "96k", "-ar", "48000", "-flags", "+global_header", "-f", "tee", output,
    ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)


def stop(process):
    if process.poll() is None:
        process.send_signal(signal.SIGINT)
        try:
            process.wait(timeout=6)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def finalize(id):
    folder = ROOT / id
    staging = folder / "recording.mp4"
    file = folder / "replay.mp4"
    if staging.is_file() and staging.stat().st_size <= MAX_REPLAY:
        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                "packet=pts", "-read_intervals", "%+#1", "-of", "csv=p=0", str(staging)],
                               capture_output=True, timeout=10)
        if probe.returncode == 0 and probe.stdout.strip():
            staging.replace(file)
        else:
            logging.warning("Replay validation failed for %s (%d bytes, probe status %d)", id, staging.stat().st_size, probe.returncode)
    if file.is_file():
        result = report(id, "replay", file.stat().st_size)
        if result["replay"] not in ("ready", "published"):
            file.unlink(missing_ok=True)
    else:
        logging.warning("No playable recording for %s", id)
        report(id, "failed")


def run():
    processes = {}
    stopping = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopping.set())
    signal.signal(signal.SIGINT, lambda *_: stopping.set())
    threading.Thread(target=ThreadingHTTPServer(("0.0.0.0", 8080), Gateway).serve_forever, daemon=True).start()
    try:
        while not stopping.is_set():
            try:
                jobs = {item["id"]: item for item in media_jobs() if BROADCAST_ID.fullmatch(item["id"])}
                paths = request(MEDIA + "/paths/list?itemsPerPage=100", authenticated=False)["items"] or []
                sources = {path["name"].removeprefix("ingest/"): path.get("source") for path in paths if path.get("ready")}
                for id, source in sources.items():
                    job = jobs.get(id)
                    if not job or job["state"] not in ("starting", "live") or not job["publisher_id"]:
                        kick(source)
                for id, process in list(processes.items()):
                    job = jobs.get(id)
                    oversized = ROOT / id / "recording.mp4"
                    if (not job or job["state"] not in ("starting", "live") or id not in sources or
                            process.poll() is not None or (oversized.is_file() and oversized.stat().st_size > MAX_REPLAY)):
                        stop(process)
                        processes.pop(id)
                        if job and job["state"] in ("starting", "live"):
                            report(id, "ended")
                        kick(sources.pop(id, None))
                        if job and job["state"] == "ended":
                            shutil.rmtree(ROOT / id / "live", ignore_errors=True)
                for id, job in jobs.items():
                    if job["state"] in ("starting", "live") and id in sources and job["publisher_id"]:
                        if id not in processes:
                            if shutil.disk_usage(ROOT).free < MAX_REPLAY * 2:
                                report(id, "ended")
                                kick(sources[id])
                                continue
                            processes[id] = encoder(id, job["record"])
                        playlist = ROOT / id / "live/index.m3u8"
                        if playlist.is_file() and time.time() - playlist.stat().st_mtime < 8:
                            report(id, "ready")
                    elif job["replay"] == "processing" and id not in processes:
                        finalize(id)
                for folder in ROOT.iterdir():
                    job = jobs.get(folder.name)
                    if BROADCAST_ID.fullmatch(folder.name) and not job and folder.name not in processes:
                        shutil.rmtree(folder)
            except (OSError, ValueError, KeyError, TimeoutError, subprocess.SubprocessError) as error:
                logging.warning("Media reconciliation failed (%s)", type(error).__name__)
            stopping.wait(2)
    finally:
        for process in processes.values():
            stop(process)


if __name__ == "__main__":
    run()
