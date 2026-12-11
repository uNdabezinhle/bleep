FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
COPY worker.py /srv/worker.py
CMD ["python", "-u", "/srv/worker.py"]
