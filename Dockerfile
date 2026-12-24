# TeamBalance: one small container serves both the API and the web app (stdlib Python, no dependencies).
# The CSV data lives in /data, which must be a persistent volume (see docker-compose.yml).
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOST=0.0.0.0 \
    PORT=8000 \
    TEAMBALANCE_DATA_DIR=/data

WORKDIR /app

RUN useradd --system --uid 10001 --no-create-home --home-dir /app teambalance \
 && mkdir -p /data \
 && chown teambalance:teambalance /data

COPY server.py listparse.py ./
COPY static ./static
COPY tools ./tools
# the repo's CSVs are only a starting point: copied into an EMPTY /data on first start, never over existing data
COPY data ./seed
COPY docker/entrypoint.sh /usr/local/bin/teambalance-entrypoint
RUN rm -f seed/.lock && chmod 0755 /usr/local/bin/teambalance-entrypoint

USER teambalance
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2)" || exit 1

ENTRYPOINT ["teambalance-entrypoint"]
CMD ["python", "server.py"]
