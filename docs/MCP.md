# MCP integration

NgenSprite includes a Model Context Protocol server. LLM clients, coding agents and IDE assistants
can generate and process pixel art without the studio, and they share the same engine (queue,
loaded models, workspace) as the studio, API and CLI.

## Transports

| Transport | How | Notes |
|---|---|---|
| stdio | `ngensprite mcp` | Proxies to the running engine. If none is running, it starts one in the background (`--no-autostart` to disable). It never loads a model in the MCP process. |
| Streamable HTTP | `http://127.0.0.1:7860/mcp/` | Mounted in the engine. Requires `Authorization: Bearer <token>`. For remote use, see SELF_HOSTING.md (TLS + `--allow-remote`). |

Print a client template with `ngensprite mcp-config --client claude-code|claude-desktop|cursor|vscode|http`.

Claude Desktop / Cursor (`mcpServers`):
```json
{ "mcpServers": { "ngensprite": { "command": "/path/to/python", "args": ["-m", "ngensprite", "mcp"] } } }
```
Claude Code:
```sh
claude mcp add ngensprite -- ngensprite mcp
```
HTTP clients:
```json
{ "mcpServers": { "ngensprite": { "type": "http", "url": "http://127.0.0.1:7860/mcp/",
  "headers": { "Authorization": "Bearer <ngensprite token>" } } } }
```

## Tools

| Tool | Purpose |
|---|---|
| `get_capabilities` | Engines (installed, qualification, seconds/image), profiles, limits, asset types, modes, palette presets |
| `generate` | Text-to-pixel-art and reference-based generation. Returns `job_id` immediately; `wait_seconds` blocks and returns previews |
| `convert_image` | Convert, repair or `validate_only` an asset or base64 image |
| `get_job` | Status, progress, errors, fallbacks, asset ids, validation and image previews |
| `cancel_job` | Cancel a queued or running job |
| `find_assets` | Search the workspace by text, project or type, with optional previews |

Resources: `ngensprite://assets/{asset_id}` (native PNG) and `ngensprite://assets/{asset_id}/metadata`.

Every tool accepts structured, schema-validated arguments. `generate` and `convert_image` accept
`idempotency_key`, so an agent that retries does not create duplicate jobs.

## Boundaries

The MCP server can only reach workspace assets by id. It does not expose filesystem paths, shell
execution, package installation, engine removal or asset deletion. Prompts and images that an MCP
client sends to *its own* model provider follow that client's configuration, not NgenSprite's.

## Known issues

* **Windows: do not use MCP over Streamable HTTP.** In GitHub's Windows CI, a `generate` tool call
  over HTTP gets no response, and afterwards the engine stops answering any request until it is
  restarted. The same calls over **stdio work on Windows**, and HTTP works on macOS and Linux. Not yet
  diagnosed (no Windows machine available; it is not the security middleware, which was rewritten as
  pure ASGI to rule that out). On Windows, use the stdio transport (`ngensprite mcp`). The test is
  marked `xfail` on Windows and reports automatically once fixed.

## Verified clients

The official Python MCP SDK client (2.x) was tested over both transports, as automated tests plus
the manual run reported in BENCHMARKS.md / the final report. Other clients use the same standard
transports but were not run here.
