# NgenSprite engine (self-hosting). CPU image by default; see docs/SELF_HOSTING.md for GPU.
# Stage 1: studio bundle
FROM node:22-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY web/ ./
RUN npm run build

# Stage 2: engine
FROM python:3.12-slim-bookworm
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
ARG EXTRAS=ml
ENV UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY pyproject.toml uv.lock README.md LICENSE NOTICE ./
COPY src/ src/
COPY --from=web /src/web/dist src/ngensprite/webui
RUN uv venv /opt/venv && VIRTUAL_ENV=/opt/venv uv pip install --no-cache \
      --index "$TORCH_INDEX" --index-strategy unsafe-best-match ".[${EXTRAS}]"
RUN useradd --create-home --uid 10001 ngensprite && mkdir -p /data /models && chown ngensprite /data /models
USER ngensprite
ENV PATH=/opt/venv/bin:$PATH \
    NGENSPRITE_DATA_DIR=/data NGENSPRITE_MODEL_CACHE_DIR=/models \
    NGENSPRITE_DEPLOYMENT=self-hosted NGENSPRITE_HOST=0.0.0.0 NGENSPRITE_ALLOW_REMOTE=1
VOLUME ["/data", "/models"]
EXPOSE 7860
HEALTHCHECK CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:7860/api/v1/health').status==200 else 1)"
# Plain HTTP inside the container: publish only on loopback, or terminate TLS in a reverse proxy.
CMD ["ngensprite", "serve", "--host", "0.0.0.0", "--allow-remote", "--insecure-no-tls", "--self-hosted"]
