# Security policy

## Reporting
Please report vulnerabilities privately to the maintainers through the repository's security advisory
feature ("Report a vulnerability"), not in public issues. Include reproduction steps and the affected
version (`ngensprite version`). We aim to acknowledge reports within 7 days.

## Threat model and defaults
- **Network exposure:** the engine binds `127.0.0.1` by default. Binding any other interface requires
  `--allow-remote`, plus TLS or an explicit `--insecure-no-tls` for deployments behind a TLS proxy.
- **Authentication:** every API and MCP request needs the per-installation token (32 random bytes,
  stored with mode 0600). The browser studio exchanges it once for an HttpOnly, SameSite=Strict
  cookie.
- **Browser attacks:** Host header validation (DNS rebinding), Origin checks on state-changing and
  cookie-authenticated requests (CSRF), a strict Content-Security-Policy, `X-Frame-Options: DENY`
  and `nosniff`.
- **Filesystem:** workspace-scoped paths, validated ids and project names, symlink rejection, and
  validated zip imports (no traversal, no links, allow-listed file types). The MCP server has no
  filesystem, shell, install or delete capabilities.
- **Supply chain:** model files are pinned to upstream commits and verified with SHA-256 before
  installation. Only data-only formats (safetensors / ONNX) are used, `trust_remote_code` is never
  enabled, and model architectures that need code are vendored and reviewed. Inference workers run
  with `HF_HUB_OFFLINE=1`. Python and npm dependencies are locked (`uv.lock`, `package-lock.json`),
  and npm install scripts are not run.
- **Resource limits:** request body size, image pixel count (decompression-bomb guard), maximum
  dimensions and variants, and queue length.
- **Privacy:** no telemetry. Network access happens only for downloads you request.

## Verification
`tests/test_api.py` and `tests/test_storage.py` cover unauthorized requests, Host and Origin
rejection, body limits, token file permissions, path traversal, symlinks, archive validation and
remote-bind policy. `tests/test_packages.py` covers integrity failures and corrupt downloads.
