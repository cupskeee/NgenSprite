# Self-hosting

Self-hosting runs the same native runtime as the Local Engine, on a machine you control.
NgenSprite operates no infrastructure that your installation depends on.

## Native

```sh
scripts/install.sh                     # or: uv tool install --from . "ngensprite[ml]"
ngensprite serve --host 0.0.0.0 --allow-remote \
  --tls-cert /etc/ngensprite/cert.pem --tls-key /etc/ngensprite/key.pem \
  --allowed-host studio.example.lan --self-hosted \
  --workspace /srv/ngensprite/workspace --models /srv/ngensprite/models
```

* Binding a non-loopback address requires `--allow-remote`, and either TLS (`--tls-cert/--tls-key`)
  or `--insecure-no-tls` when a TLS-terminating reverse proxy runs in front of the engine.
* Every Host name that clients use must be listed in `--allowed-host` (DNS-rebinding protection).
  Browser origins other than the engine itself must be listed in `NGENSPRITE_ALLOWED_ORIGINS`.
* Share the token printed by `ngensprite token` with authorised users. Rotate it with
  `ngensprite token --rotate`, then restart.
* All settings can also be set as `NGENSPRITE_*` environment variables (see `src/ngensprite/config.py`).

## Docker (CPU)

```sh
docker compose up -d --build
docker compose exec ngensprite ngensprite token
# open http://127.0.0.1:7860/#token=<token>
```

The container binds 0.0.0.0 internally with plain HTTP, and compose publishes it on the host's
**loopback** only. For LAN access, put a TLS reverse proxy (Caddy, nginx, Traefik) in front and add its
host name to `NGENSPRITE_ALLOWED_HOSTS`. Data lives in two volumes: `/data` (workspace, token,
jobs) and `/models` (shared model cache).

GPU images: build with `--build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu128` and run with
the NVIDIA container toolkit (`--gpus all`). The project has not validated the GPU container; see
HARDWARE.md for what was verified.

## Storage

Self-hosted storage uses the same defaults as the native install unless overridden: the workspace
with PNG + JSON sidecars plus a rebuildable SQLite index, and a separate model cache. Back up the
workspace with `ngensprite project backup` or `POST /api/v1/storage/backup`.

## Offline operation

After models are installed, the engine runs fully offline. Use `--offline` (or `NGENSPRITE_OFFLINE=1`)
to prevent any download attempt. Inference workers always run with `HF_HUB_OFFLINE=1`.
