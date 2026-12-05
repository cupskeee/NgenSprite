# NgenSprite native engine installer (Windows PowerShell).
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1           # with AI engines
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -NoML     # procedural only
param([switch]$NoML)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
  Write-Error "NgenSprite needs 'uv' (https://docs.astral.sh/uv/). Install it: powershell -c `"irm https://astral.sh/uv/install.ps1 | iex`""
}
if (-not (Test-Path "$Root\src\ngensprite\webui\index.html")) {
  if (Get-Command npm -ErrorAction SilentlyContinue) {
    Push-Location "$Root\web"; if (-not (Test-Path node_modules)) { npm ci --no-audit --no-fund }; npm run build; Pop-Location
    if (Test-Path "$Root\src\ngensprite\webui") { Remove-Item -Recurse -Force "$Root\src\ngensprite\webui" }
    Copy-Item -Recurse "$Root\web\dist" "$Root\src\ngensprite\webui"
  } else { Write-Warning "npm not found: the studio bundle is missing (API, CLI and MCP still work)." }
}
$Extras = if ($NoML) { '' } else { '[ml]' }
$Index = @()
if (-not $NoML -and -not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
  $Index = @('--index', 'https://download.pytorch.org/whl/cpu', '--index-strategy', 'unsafe-best-match')
} elseif (-not $NoML) {
  $Index = @('--index', 'https://download.pytorch.org/whl/cu128', '--index-strategy', 'unsafe-best-match')
}
uv tool install --force --python 3.12 @Index --from $Root "ngensprite$Extras"
Write-Host "`nInstalled. Start with:  ngensprite serve --open"
