#!/usr/bin/env python3
"""
Finger Agent Windows Hello Biometric MCP Server (stdio JSON-RPC 2.0)

Uses only official, sanctioned Windows Hello WinRT APIs
(Windows.Security.Credentials.UI.UserConsentVerifier) via Windows PowerShell 5.1.
Never accesses raw fingerprint templates, bypasses OS security, or mocks verification.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

# Ephemeral per-process HMAC key for local biometric session receipts (never persisted)
_SESSION_HMAC_KEY = secrets.token_bytes(32)


def _resolve_scratch_dir() -> Path:
    cand = Path(tempfile.gettempdir()) / "liate-finger-agent"
    try:
        cand.mkdir(parents=True, exist_ok=True)
        return cand
    except OSError:
        return Path(tempfile.gettempdir())


SCRATCH_DIR = _resolve_scratch_dir()


def _run_winps_json(script_name: str, script_body: str, timeout_s: int = 90) -> dict[str, Any]:
    if os.name != "nt":
        return {"ok": False, "error": "Windows Hello biometric verification is only supported on Windows (nt)."}
    ps_path = SCRATCH_DIR / script_name
    ps_path.write_text(script_body, encoding="utf-8")
    try:
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps_path)],
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "status": "TimedOut", "error": f"Windows Hello prompt timed out after {timeout_s}s."}

    if res.returncode != 0:
        return {"ok": False, "error": res.stderr.strip() or f"powershell.exe exited {res.returncode}"}
    out = res.stdout.strip()
    if not out:
        return {"ok": False, "error": "Empty response from Windows Hello probe."}
    last_line = out.splitlines()[-1].strip()
    try:
        return json.loads(last_line)
    except Exception as exc:
        return {"ok": False, "error": f"Invalid JSON output: {exc}", "raw": out[:300]}


def get_device_identity() -> dict[str, Any]:
    user = os.environ.get("USERNAME") or ""
    domain = os.environ.get("USERDOMAIN") or ""
    host = os.environ.get("COMPUTERNAME") or ""
    sid = ""
    whoami_user = ""
    if os.name == "nt":
        try:
            r = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"], capture_output=True, text=True, timeout=5)
            if r.returncode == 0 and r.stdout.strip():
                parts = [p.strip().strip('"') for p in r.stdout.strip().split(",")]
                if len(parts) >= 2:
                    whoami_user, sid = parts[0], parts[1]
        except Exception:
            pass
    return {
        "ok": True,
        "username": user,
        "domain": domain,
        "computerName": host,
        "account": whoami_user or (f"{domain}\\{user}" if domain else user),
        "sid": sid,
    }


def check_fingerprint_sensor() -> dict[str, Any]:
    t0 = time.perf_counter()
    ps = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
})[0]
$op = [Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()
$task = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke($null, @($op))
$task.Wait()
$avail = [string]$task.Result

$devs = @()
try {
  $pnp = Get-PnpDevice -Class Biometric -ErrorAction SilentlyContinue
  foreach ($d in $pnp) {
    $devs += [PSCustomObject]@{
      status = [string]$d.Status
      name = [string]$d.FriendlyName
      instanceId = [string]$d.InstanceId
    }
  }
} catch {}

[PSCustomObject]@{
  ok = $true
  availability = $avail
  helloAvailable = ($avail -eq 'Available')
  biometricDevices = $devs
} | ConvertTo-Json -Depth 4 -Compress
"""
    res = _run_winps_json("_liate_hello_check.ps1", ps, timeout_s=20)
    res["identity"] = get_device_identity()
    res["latencyMs"] = round((time.perf_counter() - t0) * 1000, 1)
    return res


def verify_fingerprint(reason: str = "Verify your identity with Windows Hello fingerprint for Liate") -> dict[str, Any]:
    t0 = time.perf_counter()
    safe_reason = " ".join(str(reason).strip().split())[:160] or "Verify your identity with Liate"
    # Escape PowerShell single quotes cleanly
    ps_reason = safe_reason.replace("'", "''")

    ps = f"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
}})[0]

$availOp = [Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()
$availTask = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke($null, @($availOp))
$availTask.Wait()
$avail = [string]$availTask.Result

if ($avail -ne 'Available') {{
  [PSCustomObject]@{{
    ok = $false
    verified = $false
    availability = $avail
    status = $avail
    reason = 'Windows Hello biometric consent is not currently available.'
  }} | ConvertTo-Json -Compress
  exit 0
}}

$verifyOp = [Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('{ps_reason}')
$verifyTask = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerificationResult]).Invoke($null, @($verifyOp))
$verifyTask.Wait()
$result = [string]$verifyTask.Result

[PSCustomObject]@{{
  ok = ($result -eq 'Verified')
  verified = ($result -eq 'Verified')
  availability = $avail
  status = $result
}} | ConvertTo-Json -Compress
"""
    res = _run_winps_json("_liate_hello_verify.ps1", ps, timeout_s=90)
    ident = get_device_identity()
    res["identity"] = ident
    res["latencyMs"] = round((time.perf_counter() - t0) * 1000, 1)

    if res.get("verified") is True:
        issued_at = int(time.time())
        msg = f"{ident.get('sid') or ident.get('account')}:{issued_at}:Verified".encode("utf-8")
        sig = hmac.new(_SESSION_HMAC_KEY, msg, hashlib.sha256).hexdigest()
        res["receipt"] = {
            "account": ident.get("account"),
            "sid": ident.get("sid"),
            "issuedAt": issued_at,
            "method": "WindowsHello.UserConsentVerifier",
            "hmacSha256": sig,
        }
    return res


TOOLS = [
    {
        "name": "check_fingerprint_sensor",
        "description": "Check whether Windows Hello biometric / fingerprint authentication is available on this laptop and inspect the signed-in Windows identity.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "verify_fingerprint",
        "description": "Prompt the real Windows Hello biometric / fingerprint dialog on the user's laptop and return OS verification result ('Verified', 'Canceled', etc.) plus identity receipt.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "reason": {
                    "type": "string",
                    "description": "Human-readable reason displayed in the native Windows Hello prompt",
                }
            },
        },
    },
    {
        "name": "get_device_identity",
        "description": "Return the signed-in Windows account name, domain, computer hostname, and Windows user SID.",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def handle_request(req: dict[str, Any]) -> dict[str, Any] | None:
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "finger_sensor", "version": "0.1.0"},
            },
        }
    if method == "notifications/initialized":
        return None
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        if name == "check_fingerprint_sensor":
            out = check_fingerprint_sensor()
        elif name == "verify_fingerprint":
            out = verify_fingerprint(str(args.get("reason") or "Verify your fingerprint identity with Liate"))
        elif name == "get_device_identity":
            out = get_device_identity()
        else:
            return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Unknown tool: {name}"}}
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {"content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False)}]},
        }
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == "--self-test":
        print(json.dumps({"sensor": check_fingerprint_sensor(), "identity": get_device_identity()}, indent=2))
        return
    if len(sys.argv) > 1 and sys.argv[1] == "--verify-test":
        print(json.dumps(verify_fingerprint("Verify fingerprint for Liate finger-agent"), indent=2))
        return

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
            resp = handle_request(req)
            if resp is not None:
                sys.stdout.write(json.dumps(resp) + "\n")
                sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(
                json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32603, "message": str(exc)}}) + "\n"
            )
            sys.stdout.flush()


if __name__ == "__main__":
    main()
