#!/usr/bin/env python3
"""
Lia Windows Desktop MCP Server (stdio JSON-RPC 2.0)

Open-source Skydive-style Windows screen, UI Automation, safety gate, and input bridge
built with Python stdlib + native Windows .NET UIAutomation / Win32 SendInput (zero pip deps).

Modes (via LIA_MODE env or tool arg):
  - dry-run (default): Inspects screen + UIA tree and validates exact action coordinates safely without clicking.
  - guide:             Draws a non-destructive visual highlight box around target coordinates on screen.
  - drive:             Executes mouse/keyboard actions via Win32 SendInput with safety gating & paced typing.
"""

from __future__ import annotations

import base64
import ctypes
from ctypes import wintypes
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from typing import Any


def _resolve_frames_dir() -> Path:
    candidates = [
        Path(os.environ["LIA_FRAMES_DIR"]) if os.environ.get("LIA_FRAMES_DIR") else None,
        Path(tempfile.gettempdir()) / "liate-lia-frames",
        Path(__file__).resolve().parent / ".frames",
    ]
    for cand in candidates:
        if cand is None:
            continue
        try:
            cand.mkdir(parents=True, exist_ok=True)
            return cand
        except OSError:
            continue
    return Path(tempfile.gettempdir())


FRAMES_DIR = _resolve_frames_dir()

RISK_TEXT_RE = re.compile(
    r"\b(delete|remove|erase|format|wipe|pay|purchase|checkout|transfer|send\s+money|wire|confirm\s+order|password|passcode|pin|secret|token|sudo|rm\s+-rf|del\s+/f|shutdown|restart)\b",
    re.IGNORECASE,
)
BLOCKED_HOTKEYS = {"alt+f4", "shift+delete", "ctrl+alt+delete", "win+r"}

# Win32 constants for SendInput
INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_ABSOLUTE = 0x8000
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

VK_MAP: dict[str, int] = {
    "ctrl": 0x11, "control": 0x11,
    "alt": 0x12, "menu": 0x12,
    "shift": 0x10,
    "win": 0x5B, "super": 0x5B, "cmd": 0x11,
    "enter": 0x0D, "return": 0x0D,
    "tab": 0x09,
    "esc": 0x1B, "escape": 0x1B,
    "space": 0x20,
    "backspace": 0x08, "back": 0x08,
    "delete": 0x2E, "del": 0x2E,
    "home": 0x24, "end": 0x23,
    "pageup": 0x21, "pagedown": 0x22,
    "up": 0x26, "down": 0x28, "left": 0x25, "right": 0x27,
    "plus": 0xBB, "equal": 0xBB, "=": 0xBB, "+": 0xBB,
    "minus": 0xBD, "-": 0xBD,
    "f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73,
    "f5": 0x74, "f6": 0x75, "f7": 0x76, "f8": 0x77,
    "f9": 0x78, "f10": 0x79, "f11": 0x7A, "f12": 0x7B,
}


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("union", _INPUT_UNION)]


def _set_dpi_aware() -> None:
    if os.name != "nt":
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def _effective_mode(override: str | None = None) -> str:
    mode = (override or os.environ.get("LIA_MODE") or "dry-run").strip().lower()
    if mode not in ("dry-run", "guide", "drive"):
        return "dry-run"
    return mode


def _run_powershell_json(script: str, timeout_s: int = 20) -> dict[str, Any]:
    if os.name != "nt":
        return {"ok": False, "error": "Windows UIA/capture is only supported on Windows (nt)."}
    script_path = FRAMES_DIR / "_lia_uia_probe.ps1"
    script_path.write_text(script, encoding="utf-8")
    res = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script_path)],
        capture_output=True,
        text=True,
        timeout=timeout_s,
    )
    if res.returncode != 0:
        return {"ok": False, "error": res.stderr.strip() or f"PowerShell exited {res.returncode}"}
    out = res.stdout.strip()
    if not out:
        return {"ok": False, "error": "Empty PowerShell response"}
    try:
        return json.loads(out)
    except Exception as exc:
        return {"ok": False, "error": f"Invalid JSON from UIA probe: {exc}", "raw": out[:400]}


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def _capture_screen_png(out_path: Path, max_width: int = 1280) -> tuple[int, int, int, int]:
    """Captures primary monitor via native Win32 GDI BitBlt -> RGBA PNG (zero PowerShell/pip deps)."""
    _set_dpi_aware()
    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32

    src_w = int(user32.GetSystemMetrics(0))
    src_h = int(user32.GetSystemMetrics(1))
    hdc_screen = user32.GetDC(0)
    hdc_mem = gdi32.CreateCompatibleDC(hdc_screen)
    hbmp = gdi32.CreateCompatibleBitmap(hdc_screen, src_w, src_h)
    old_obj = gdi32.SelectObject(hdc_mem, hbmp)

    try:
        SRCCOPY = 0x00CC0020
        CAPTUREBLT = 0x40000000
        gdi32.BitBlt(hdc_mem, 0, 0, src_w, src_h, hdc_screen, 0, 0, SRCCOPY | CAPTUREBLT)

        class BITMAPINFOHEADER(ctypes.Structure):
            _fields_ = [
                ("biSize", wintypes.DWORD),
                ("biWidth", wintypes.LONG),
                ("biHeight", wintypes.LONG),
                ("biPlanes", wintypes.WORD),
                ("biBitCount", wintypes.WORD),
                ("biCompression", wintypes.DWORD),
                ("biSizeImage", wintypes.DWORD),
                ("biXPelsPerMeter", wintypes.LONG),
                ("biYPelsPerMeter", wintypes.LONG),
                ("biClrUsed", wintypes.DWORD),
                ("biClrImportant", wintypes.DWORD),
            ]

        bmi = BITMAPINFOHEADER(
            biSize=ctypes.sizeof(BITMAPINFOHEADER),
            biWidth=src_w,
            biHeight=-src_h,  # top-down DIB
            biPlanes=1,
            biBitCount=32,
            biCompression=0,  # BI_RGB
        )
        buf = (ctypes.c_ubyte * (src_w * src_h * 4))()
        gdi32.GetDIBits(hdc_mem, hbmp, 0, src_h, ctypes.byref(buf), ctypes.byref(bmi), 0)
    finally:
        gdi32.SelectObject(hdc_mem, old_obj)
        gdi32.DeleteObject(hbmp)
        gdi32.DeleteDC(hdc_mem)
        user32.ReleaseDC(0, hdc_screen)

    raw_bytes = bytes(buf)
    scale = 2 if src_w > max_width else 1
    out_w = src_w // scale
    out_h = src_h // scale
    src_stride = src_w * 4

    rows: list[bytes] = []
    for y in range(out_h):
        sy = y * scale
        row_start = sy * src_stride
        row_slice = raw_bytes[row_start : row_start + src_stride]
        # Convert BGRA -> RGB (stepped by scale if downscaled)
        r = row_slice[2 :: 4 * scale][:out_w]
        g = row_slice[1 :: 4 * scale][:out_w]
        b = row_slice[0 :: 4 * scale][:out_w]
        rgb = bytearray(out_w * 3)
        rgb[0::3] = r
        rgb[1::3] = g
        rgb[2::3] = b
        rows.append(b"\x00" + bytes(rgb))

    ihdr = struct.pack(">IIBBBBB", out_w, out_h, 8, 2, 0, 0, 0)  # 8-bit RGB
    idat = zlib.compress(b"".join(rows), level=4)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")
    out_path.write_bytes(png_bytes)
    return src_w, src_h, out_w, out_h


def _analyze_frame_with_cloudflare(image_path: Path, focus_prompt: str | None) -> str | None:
    account_id = (os.environ.get("CLOUDFLARE_ACCOUNT_ID") or "").strip()
    api_token = (os.environ.get("CLOUDFLARE_API_TOKEN") or "").strip()
    if not account_id or not api_token or not image_path.exists():
        return None

    model = (os.environ.get("LIA_VISION_MODEL") or "@cf/google/gemma-4-26b-a4b-it").strip()
    if model.startswith("cloudflare/"):
        model = model[len("cloudflare/"):]

    b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
    mime = "image/png" if image_path.suffix.lower() == ".png" else "image/jpeg"
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/chat/completions"
    prompt = (
        focus_prompt
        or "Briefly describe what is visible on this Windows desktop screen, active window, and key interactive buttons/fields."
    )
    payload = {
        "model": model,
        "temperature": 0.1,
        "max_tokens": 350,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}},
                ],
            }
        ],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        choices = data.get("choices") or []
        if choices:
            msg = choices[0].get("message") or {}
            text = msg.get("content")
            if isinstance(text, str) and text.strip():
                return text.strip()
    except Exception as exc:
        return f"[Vision note unavailable: {exc}]"
    return None


def _get_foreground_info() -> tuple[int, int, str, str]:
    if os.name != "nt":
        return 0, 0, "", ""
    user32 = ctypes.windll.user32
    hwnd = int(user32.GetForegroundWindow() or 0)
    pid = wintypes.DWORD(0)
    if hwnd:
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
    title_buf = ctypes.create_unicode_buffer(512)
    if hwnd:
        user32.GetWindowTextW(wintypes.HWND(hwnd), title_buf, 512)
    proc_name = ""
    if pid.value:
        try:
            k32 = ctypes.windll.kernel32
            hproc = k32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
            if hproc:
                try:
                    pbuf = ctypes.create_unicode_buffer(512)
                    plen = wintypes.DWORD(512)
                    if k32.QueryFullProcessImageNameW(hproc, 0, pbuf, ctypes.byref(plen)):
                        proc_name = Path(pbuf.value).stem
                finally:
                    k32.CloseHandle(hproc)
        except Exception:
            pass
    return hwnd, int(pid.value), title_buf.value, proc_name


def inspect_screen(
    target_app: str | None = None,
    max_elements: int = 45,
    describe_visual: bool = True,
    focus_prompt: str | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    _set_dpi_aware()
    max_elements = max(5, min(120, int(max_elements)))
    out_path = FRAMES_DIR / "latest.png"
    target_filter = (target_app or os.environ.get("LIA_TARGET_APP") or "").strip().lower()
    fg_hwnd, fg_pid, fg_title, fg_proc = _get_foreground_info()
    src_w, src_h, target_w, target_h = _capture_screen_png(out_path)

    ps_script = f"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes

$fgHwnd = [IntPtr]{fg_hwnd}
$winTitle = '{fg_title.replace("'", "''")}'
$winPid = {fg_pid}
$winProc = '{fg_proc.replace("'", "''")}'

$root = [System.Windows.Automation.AutomationElement]::RootElement
$targetWin = $null
$targetFilter = '{target_filter.replace("'", "''")}'

$winCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window
)
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond)
$openWindows = New-Object System.Collections.ArrayList
foreach ($w in $wins) {{
  try {{
    $curW = $w.Current
    $t = ($curW.Name -replace '\\s+',' ').Trim()
    if (-not $curW.IsOffscreen -and $t) {{
      if ($openWindows.Count -lt 10) {{ [void]$openWindows.Add($t) }}
      if ($targetFilter) {{
        $pidVal = $curW.ProcessId
        $pname = (Get-Process -Id $pidVal -ErrorAction SilentlyContinue).ProcessName
        if (($pname -and $pname.ToLower().Contains($targetFilter)) -or $t.ToLower().Contains($targetFilter)) {{
          if (-not $targetWin) {{ $targetWin = $w }}
        }}
      }}
    }}
  }} catch {{}}
}}

if (-not $targetWin -and $fgHwnd -ne [IntPtr]::Zero) {{
  try {{ $targetWin = [System.Windows.Automation.AutomationElement]::FromHandle($fgHwnd) }} catch {{}}
}}

$elems = New-Object System.Collections.ArrayList

if ($targetWin) {{
  try {{ $winTitle = $targetWin.Current.Name }} catch {{}}
  try {{ $winPid = $targetWin.Current.ProcessId }} catch {{}}
  try {{ $winProc = (Get-Process -Id $winPid -ErrorAction SilentlyContinue).ProcessName }} catch {{}}

  $interactive = New-Object System.Collections.Generic.HashSet[string]
  @('Button','Edit','Document','MenuItem','TabItem','Hyperlink','ListItem','CheckBox','ComboBox','TreeItem','RadioButton') | ForEach-Object {{ [void]$interactive.Add($_) }}

  $all = $targetWin.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($el in $all) {{
    if ($elems.Count -ge {max_elements}) {{ break }}
    try {{
      $cur = $el.Current
      if ($cur.IsOffscreen -or -not $cur.IsEnabled) {{ continue }}
      if ($cur.IsPassword) {{ continue }}
      $ct = $cur.ControlType.ProgrammaticName -replace '^ControlType\\.',''
      if (-not $interactive.Contains($ct)) {{ continue }}
      $r = $cur.BoundingRectangle
      if ([double]::IsInfinity($r.Width) -or $r.Width -lt 4 -or $r.Height -lt 4) {{ continue }}
      $label = ($cur.Name -replace '\\s+',' ').Trim()
      if (-not $label -and $ct -ne 'Edit') {{ continue }}
      [void]$elems.Add([PSCustomObject]@{{
        id = ($elems.Count + 1)
        type = $ct
        name = if ($label.Length -gt 80) {{ $label.Substring(0,80) }} else {{ $label }}
        x = [int][Math]::Round($r.X + ($r.Width / 2.0))
        y = [int][Math]::Round($r.Y + ($r.Height / 2.0))
        w = [int][Math]::Round($r.Width)
        h = [int][Math]::Round($r.Height)
      }})
    }} catch {{}}
  }}
}}

[PSCustomObject]@{{
  ok = $true
  screenWidth = {src_w}
  screenHeight = {src_h}
  scaledWidth = {target_w}
  scaledHeight = {target_h}
  foregroundTitle = $winTitle
  foregroundProcess = $winProc
  foregroundPid = $winPid
  openWindows = $openWindows
  elementCount = $elems.Count
  elements = $elems
}} | ConvertTo-Json -Depth 5 -Compress
"""
    probe = _run_powershell_json(ps_script, timeout_s=20)
    capture_ms = round((time.perf_counter() - t0) * 1000, 1)
    if not probe.get("ok"):
        return probe

    probe["framePath"] = str(out_path)
    probe["frameBytes"] = out_path.stat().st_size if out_path.exists() else 0
    probe["captureMs"] = capture_ms
    probe["mode"] = _effective_mode()

    if describe_visual:
        vt0 = time.perf_counter()
        summary = _analyze_frame_with_cloudflare(out_path, focus_prompt)
        if summary:
            probe["visualSummary"] = summary
            probe["visionMs"] = round((time.perf_counter() - vt0) * 1000, 1)

    return probe


def _safety_check(action: str, x: int | None, y: int | None, text: str | None, hotkey: str | None, confirmed: bool) -> tuple[bool, str | None]:
    if hotkey and hotkey.strip().lower() in BLOCKED_HOTKEYS and not confirmed:
        return False, f"Safety Gate blocked sensitive hotkey '{hotkey}'. Re-run with confirmed=true if user explicitly approves."

    if text and RISK_TEXT_RE.search(text) and not confirmed:
        return False, "Safety Gate flagged sensitive or destructive text input (password/pay/delete/send). Ask user confirmation first."

    # Guard against clicking/typing inside a password control
    if os.name == "nt" and x is not None and y is not None:
        guard_ps = f"""
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$pt = New-Object System.Windows.Point({int(x)}, {int(y)})
$el = [System.Windows.Automation.AutomationElement]::FromPoint($pt)
$isPwd = $false
$name = ''
$ct = ''
if ($el) {{
  try {{ $isPwd = [bool]$el.Current.IsPassword }} catch {{}}
  try {{ $name = ($el.Current.Name -replace '\\s+',' ').Trim() }} catch {{}}
  try {{ $ct = $el.Current.ControlType.ProgrammaticName }} catch {{}}
}}
[PSCustomObject]@{{ ok = $true; isPassword = $isPwd; name = $name; controlType = $ct }} | ConvertTo-Json -Compress
"""
        res = _run_powershell_json(guard_ps, timeout_s=8)
        if res.get("isPassword"):
            return False, "Safety Gate strictly blocks acting on or reading password fields (IsPassword=true)."
        label = str(res.get("name") or "")
        if action in ("click", "double_click") and label and RISK_TEXT_RE.search(label) and not confirmed:
            return False, f"Safety Gate paused before clicking sensitive control '{label}'. Ask user to confirm."

    return True, None


def _draw_guide_highlight(x: int, y: int, w: int = 120, h: int = 44, duration_ms: int = 1400) -> dict[str, Any]:
    ps = f"""
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.ShowInTaskbar = $false
$form.TopMost = $true
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point({int(x - w // 2)}, {int(y - h // 2)})
$form.Size = New-Object System.Drawing.Size({int(w)}, {int(h)})
$form.BackColor = [System.Drawing.Color]::LimeGreen
$form.Opacity = 0.42
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = {max(250, min(5000, int(duration_ms)))}
$timer.Add_Tick({{ $timer.Stop(); $form.Close() }})
$form.Add_Shown({{ $timer.Start() }})
[System.Windows.Forms.Application]::Run($form)
[PSCustomObject]@{{ ok = $true }} | ConvertTo-Json -Compress
"""
    return _run_powershell_json(ps, timeout_s=8)


def _send_mouse(x: int, y: int, flags: int, data: int = 0) -> None:
    _set_dpi_aware()
    user32 = ctypes.windll.user32
    sw = max(1, user32.GetSystemMetrics(0) - 1)
    sh = max(1, user32.GetSystemMetrics(1) - 1)
    abs_x = int(x * 65535 / sw)
    abs_y = int(y * 65535 / sh)
    inp = INPUT(
        type=INPUT_MOUSE,
        union=_INPUT_UNION(
            mi=MOUSEINPUT(dx=abs_x, dy=abs_y, mouseData=data, dwFlags=MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | flags, time=0, dwExtraInfo=0)
        ),
    )
    user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))


def _send_unicode_text(text: str) -> None:
    user32 = ctypes.windll.user32
    for ch in text:
        code = ord(ch)
        down = INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=0)))
        up = INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)))
        arr = (INPUT * 2)(down, up)
        user32.SendInput(2, arr, ctypes.sizeof(INPUT))
        time.sleep(0.015)  # 15ms pacing prevents dropped/repeated chars in Win11 controls


def _vk_for_token(tok: str) -> int | None:
    t = tok.strip().lower()
    if t in VK_MAP:
        return VK_MAP[t]
    if len(t) == 1:
        if "a" <= t <= "z":
            return ord(t.upper())
        if "0" <= t <= "9":
            return ord(t)
    return None


def _send_hotkey(combo: str) -> bool:
    tokens = [t.strip() for t in combo.replace("-", "+").split("+") if t.strip()]
    vks = [_vk_for_token(t) for t in tokens]
    if not vks or any(v is None for v in vks):
        return False
    user32 = ctypes.windll.user32
    downs = [INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=v, wScan=0, dwFlags=0, time=0, dwExtraInfo=0))) for v in vks if v]
    ups = [INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=v, wScan=0, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=0))) for v in reversed(vks) if v]
    for inp in downs + ups:
        user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
        time.sleep(0.01)
    return True


def desktop_action(
    action: str,
    x: int | None = None,
    y: int | None = None,
    text: str | None = None,
    hotkey: str | None = None,
    scroll_delta: int = -360,
    mode: str | None = None,
    confirmed: bool = False,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    active_mode = _effective_mode(mode)
    action = action.strip().lower()

    allowed, reason = _safety_check(action, x, y, text, hotkey, confirmed)
    if not allowed:
        return {"ok": False, "blocked": True, "mode": active_mode, "reason": reason}

    if active_mode == "dry-run":
        return {
            "ok": True,
            "mode": "dry-run",
            "executed": False,
            "planned": {"action": action, "x": x, "y": y, "text": text, "hotkey": hotkey, "scroll_delta": scroll_delta},
            "note": "Dry-run verified target & safety gate without sending OS input. Set LIA_MODE=drive or mode='drive' to execute live.",
            "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
        }

    if active_mode == "guide":
        if x is not None and y is not None:
            _draw_guide_highlight(int(x), int(y))
        return {
            "ok": True,
            "mode": "guide",
            "executed": False,
            "highlighted": {"x": x, "y": y} if x is not None and y is not None else None,
            "note": "Guide mode highlighted the target area cleanly without posting mouse/keyboard input.",
            "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
        }

    if os.name != "nt":
        return {"ok": False, "error": "Drive input execution is only supported on Windows (nt)."}

    if action == "click":
        if x is None or y is None:
            return {"ok": False, "error": "click requires x and y coordinates."}
        _send_mouse(int(x), int(y), MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP)
    elif action == "double_click":
        if x is None or y is None:
            return {"ok": False, "error": "double_click requires x and y coordinates."}
        _send_mouse(int(x), int(y), MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP)
        time.sleep(0.06)
        _send_mouse(int(x), int(y), MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP)
    elif action == "right_click":
        if x is None or y is None:
            return {"ok": False, "error": "right_click requires x and y coordinates."}
        _send_mouse(int(x), int(y), MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_RIGHTUP)
    elif action == "move":
        if x is None or y is None:
            return {"ok": False, "error": "move requires x and y coordinates."}
        _send_mouse(int(x), int(y), 0)
    elif action == "scroll":
        _set_dpi_aware()
        user32 = ctypes.windll.user32
        sx = int(x) if x is not None else user32.GetSystemMetrics(0) // 2
        sy = int(y) if y is not None else user32.GetSystemMetrics(1) // 2
        _send_mouse(sx, sy, MOUSEEVENTF_WHEEL, data=int(scroll_delta))
    elif action == "type":
        if not text:
            return {"ok": False, "error": "type requires non-empty text."}
        if len(text) > 1000:
            return {"ok": False, "error": "Safety limit: split typed text into <= 1000-char chunks."}
        if x is not None and y is not None:
            _send_mouse(int(x), int(y), MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP)
            time.sleep(0.08)
        _send_unicode_text(text)
    elif action in ("press", "hotkey"):
        combo = hotkey or text or ""
        if not combo or not _send_hotkey(combo):
            return {"ok": False, "error": f"Unsupported or empty hotkey '{combo}'."}
    else:
        return {"ok": False, "error": f"Unsupported action '{action}'."}

    return {
        "ok": True,
        "mode": "drive",
        "executed": True,
        "action": action,
        "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
    }


ALLOWED_APPS: dict[str, list[str]] = {
    "notepad": ["notepad.exe"],
    "calc": ["calc.exe"],
    "calculator": ["calc.exe"],
    "mspaint": ["mspaint.exe"],
    "paint": ["mspaint.exe"],
    "explorer": ["explorer.exe"],
}


def open_app(app_name: str, mode: str | None = None) -> dict[str, Any]:
    t0 = time.perf_counter()
    active_mode = _effective_mode(mode)
    key = app_name.strip().lower()
    if key.endswith(".exe"):
        key = key[:-4]
    cmd = ALLOWED_APPS.get(key)
    if not cmd:
        return {
            "ok": False,
            "blocked": True,
            "mode": active_mode,
            "reason": f"App '{app_name}' is not in Lia's safe app allowlist ({', '.join(sorted(ALLOWED_APPS))}).",
        }
    if active_mode == "dry-run" or active_mode == "guide":
        return {
            "ok": True,
            "mode": active_mode,
            "executed": False,
            "planned": {"action": "open_app", "app": key, "command": cmd},
            "note": "Dry-run/guide verified safe allowlisted app without launching. Set LIA_MODE=drive or mode='drive' to launch.",
            "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
        }
    if os.name != "nt":
        return {"ok": False, "error": "open_app is only supported on Windows."}
    proc = subprocess.Popen(cmd)
    time.sleep(0.8)
    return {
        "ok": True,
        "mode": "drive",
        "executed": True,
        "app": key,
        "pid": proc.pid,
        "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
    }


def instant_command(utterance: str, mode: str | None = None) -> dict[str, Any]:
    cmd = utterance.strip().lower()
    mapping: list[tuple[str, dict[str, Any]]] = [
        (r"^scroll\s+down", {"action": "scroll", "scroll_delta": -480}),
        (r"^scroll\s+up", {"action": "scroll", "scroll_delta": 480}),
        (r"^(next\s+tab|switch\s+tab)$", {"action": "hotkey", "hotkey": "ctrl+tab"}),
        (r"^(prev(?:ious)?\s+tab|back\s+tab)$", {"action": "hotkey", "hotkey": "ctrl+shift+tab"}),
        (r"^new\s+tab$", {"action": "hotkey", "hotkey": "ctrl+t"}),
        (r"^close\s+tab$", {"action": "hotkey", "hotkey": "ctrl+w"}),
        (r"^zoom\s+in$", {"action": "hotkey", "hotkey": "ctrl+plus"}),
        (r"^zoom\s+out$", {"action": "hotkey", "hotkey": "ctrl+minus"}),
        (r"^refresh|reload$", {"action": "hotkey", "hotkey": "f5"}),
        (r"^copy$", {"action": "hotkey", "hotkey": "ctrl+c"}),
        (r"^paste$", {"action": "hotkey", "hotkey": "ctrl+v"}),
        (r"^undo$", {"action": "hotkey", "hotkey": "ctrl+z"}),
        (r"^switch\s+window$", {"action": "hotkey", "hotkey": "alt+tab"}),
    ]
    m_open = re.match(r"^open\s+(notepad|calc|calculator|mspaint|paint|explorer)$", cmd)
    if m_open:
        res = open_app(m_open.group(1), mode=mode)
        res["fastPath"] = True
        return res
    for pat, spec in mapping:
        if re.match(pat, cmd):
            res = desktop_action(mode=mode, **spec)
            res["fastPath"] = True
            return res
    return {"ok": False, "fastPath": False, "note": "Not an instant grammar command; inspect_screen and plan with vision model."}


TOOLS = [
    {
        "name": "open_app",
        "description": "Launch a safe allowlisted Windows desktop app (notepad, calc, mspaint, explorer) subject to Lia's mode (dry-run or drive).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "app_name": {"type": "string", "description": "App name e.g. 'notepad', 'calc', 'explorer'"},
                "mode": {"type": "string", "enum": ["dry-run", "guide", "drive"], "description": "Execution mode (defaults to LIA_MODE or dry-run)"},
            },
            "required": ["app_name"],
        },
    },
    {
        "name": "inspect_screen",
        "description": "Capture Windows desktop screen + UI Automation clickable elements with (x, y) coordinates and optional Cloudflare Vision summary (never reads password fields).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target_app": {"type": "string", "description": "Optional app/window name filter (e.g. 'chrome', 'notepad')"},
                "max_elements": {"type": "integer", "description": "Max interactive UI elements to return (default 45)"},
                "describe_visual": {"type": "boolean", "description": "Run Cloudflare Vision summary on captured screenshot (default true when keys present)"},
                "focus_prompt": {"type": "string", "description": "Specific visual question about the screen"},
            },
        },
    },
    {
        "name": "instant_command",
        "description": "Zero-LLM ~1ms fast-path for common Windows navigation commands (scroll down/up, next tab, new tab, close tab, zoom in/out, refresh, copy, paste, undo).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "utterance": {"type": "string", "description": "Short command text e.g. 'scroll down' or 'new tab'"},
                "mode": {"type": "string", "enum": ["dry-run", "guide", "drive"], "description": "Execution mode (defaults to LIA_MODE or dry-run)"},
            },
            "required": ["utterance"],
        },
    },
    {
        "name": "desktop_action",
        "description": "Plan, highlight (guide), or execute a mouse/keyboard action on Windows through Lia's safety gate (dry-run by default).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["click", "double_click", "right_click", "move", "type", "press", "hotkey", "scroll"]},
                "x": {"type": "integer", "description": "Physical screen X coordinate"},
                "y": {"type": "integer", "description": "Physical screen Y coordinate"},
                "text": {"type": "string", "description": "Text to type (<= 1000 chars)"},
                "hotkey": {"type": "string", "description": "Key or combo e.g. 'ctrl+l', 'enter', 'alt+tab'"},
                "scroll_delta": {"type": "integer", "description": "Mouse wheel delta (negative scrolls down, positive up)"},
                "mode": {"type": "string", "enum": ["dry-run", "guide", "drive"], "description": "dry-run (safe default), guide (highlight), or drive (execute)"},
                "confirmed": {"type": "boolean", "description": "Explicit user confirmation for sensitive/destructive actions"},
            },
            "required": ["action"],
        },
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
                "serverInfo": {"name": "lia_windows", "version": "0.1.0"},
            },
        }
    if method == "notifications/initialized":
        return None
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        if name == "open_app":
            out = open_app(str(args.get("app_name", "")), mode=args.get("mode"))
        elif name == "inspect_screen":
            out = inspect_screen(
                target_app=args.get("target_app"),
                max_elements=int(args.get("max_elements", 45)),
                describe_visual=bool(args.get("describe_visual", True)),
                focus_prompt=args.get("focus_prompt"),
            )
        elif name == "instant_command":
            out = instant_command(str(args.get("utterance", "")), mode=args.get("mode"))
        elif name == "desktop_action":
            out = desktop_action(
                action=str(args.get("action", "")),
                x=args.get("x"),
                y=args.get("y"),
                text=args.get("text"),
                hotkey=args.get("hotkey"),
                scroll_delta=int(args.get("scroll_delta", -360)),
                mode=args.get("mode"),
                confirmed=bool(args.get("confirmed", False)),
            )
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
        probe = inspect_screen(describe_visual=False, max_elements=15)
        dry = desktop_action("click", x=100, y=100, mode="dry-run")
        fast = instant_command("scroll down", mode="dry-run")
        print(json.dumps({"inspect": probe, "dry_run": dry, "instant": fast}, indent=2))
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
