# Liate Windows PowerShell 1-Click Installer (https://liate.dev · Bun · Node.js · Deno)
# Maintained by escvinod (https://github.com/escvinod/liate) · Runtime for Object-Oriented Agents.

$ErrorActionPreference = "Stop"

Write-Host "============================================================" -ForegroundColor DarkGray
Write-Host "  Liate (liate.dev) — Runtime for Object-Oriented Agents." -ForegroundColor Cyan
Write-Host "  Build Once, Run Anywhere — C++23 + Rust · A Class is an Agent" -ForegroundColor DarkGray
Write-Host "============================================================" -ForegroundColor DarkGray

function Add-ToSessionPath([string]$Dir) {
    if ($Dir -and (Test-Path $Dir) -and -not (($env:PATH -split ';') -contains $Dir)) {
        $env:PATH = "$Dir;$env:PATH"
    }
}

$BunDir = if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE ".bun" }
$DenoDir = if ($env:DENO_INSTALL) { $env:DENO_INSTALL } else { Join-Path $env:USERPROFILE ".deno" }

if (Get-Command bun -ErrorAction SilentlyContinue) {
    Write-Host "[+] Found Bun runtime. Installing openliate globally..." -ForegroundColor Green
    $env:BUN_INSTALL = $BunDir
    bun add -g openliate
    if ($LASTEXITCODE -ne 0) { throw "bun add -g openliate failed with exit code $LASTEXITCODE" }
    Add-ToSessionPath (Join-Path $BunDir "bin")
} elseif (Get-Command npm -ErrorAction SilentlyContinue) {
    Write-Host "[+] Found Node.js runtime. Installing openliate globally..." -ForegroundColor Green
    npm install -g openliate
    if ($LASTEXITCODE -ne 0) { throw "npm install -g openliate failed with exit code $LASTEXITCODE" }
    $NpmPrefix = (& npm prefix -g 2>$null)
    if ($NpmPrefix) { Add-ToSessionPath $NpmPrefix.Trim() }
} elseif (Get-Command deno -ErrorAction SilentlyContinue) {
    Write-Host "[+] Found Deno runtime. Installing openliate globally..." -ForegroundColor Green
    deno install -g -A -f --root $DenoDir -n liate npm:openliate
    if ($LASTEXITCODE -ne 0) { throw "deno install failed with exit code $LASTEXITCODE" }
    Add-ToSessionPath (Join-Path $DenoDir "bin")
} else {
    Write-Host "[!] Neither Bun, Node.js, nor Deno detected. Installing Bun..." -ForegroundColor Yellow
    irm https://bun.sh/install.ps1 | iex
    $env:BUN_INSTALL = $BunDir
    Add-ToSessionPath (Join-Path $BunDir "bin")
    bun add -g openliate
    if ($LASTEXITCODE -ne 0) { throw "bun add -g openliate failed with exit code $LASTEXITCODE" }
}

Write-Host "`n[✓] Liate installed successfully!" -ForegroundColor Green
if (Get-Command liate -ErrorAction SilentlyContinue) {
    & liate --version
}
Write-Host "    Try: liate --help" -ForegroundColor White
Write-Host "    New: liate create my-agent" -ForegroundColor White
