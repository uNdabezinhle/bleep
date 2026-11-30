FROM python:3.12-slim

WORKDIR /app

RUN useradd --create-home --uid 10001 bleep \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt asyncpg==0.30.0

COPY app ./app

USER bleep
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

EXPOSE 8000
# Trust only FORWARDED_ALLOW_IPS (compose sets the web and caddy container addresses).
# The default refuses forwarded headers, so a published relay port cannot spoof client IPs.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips \"${FORWARDED_ALLOW_IPS:-127.0.0.1}\""]
