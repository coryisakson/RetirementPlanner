# syntax=docker/dockerfile:1
# Build context: repository root (see compose.yaml and .github/workflows/image.yml).

# --- 1. Frontend build ---------------------------------------------------------
FROM node:24-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# --- 2. Python dependencies + app into a venv ----------------------------------
FROM python:3.12-slim AS py
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
WORKDIR /src
COPY pyproject.toml VERSION ./
COPY engine/ engine/
COPY api/ api/
RUN /opt/venv/bin/pip install .

# --- 3. Runtime ----------------------------------------------------------------
FROM python:3.12-slim AS runtime
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    STATIC_DIR=/app/web/dist \
    RULES_DIR=/app/rules \
    HISTORICAL_DIR=/app/data/historical \
    RP_VERSION_FILE=/app/version.txt \
    RP_ENVIRONMENT=docker
RUN groupadd --gid 1000 app \
    && useradd --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin app \
    && mkdir -p /data /app \
    && chown 1000:1000 /data
COPY --from=py /opt/venv /opt/venv
COPY --from=web /src/web/dist /app/web/dist
COPY VERSION /app/version.txt
COPY rules/ /app/rules/
COPY data/historical/ /app/data/historical/
COPY docker/entrypoint.sh /app/entrypoint.sh
RUN chmod 0755 /app/entrypoint.sh
WORKDIR /app
ARG RP_BUILD=dev
ARG RP_BUILD_DATE=""
ENV RP_BUILD=$RP_BUILD \
    RP_BUILD_DATE=$RP_BUILD_DATE
USER 1000:1000
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=4)"]
ENTRYPOINT ["/app/entrypoint.sh"]
