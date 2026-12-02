# Shared helpers for the local kit's desktop tools.
#
# Everything here is plain .NET / P/Invoke so the kit needs no Python service and
# no native npm module: the host half spawns Windows PowerShell (or pwsh) per
# call, hands it a base64 JSON request, and reads back a base64 JSON answer.
#
# Loaded (dot-sourced) by worker.ps1; never invoked directly.

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

if (-not ([System.Management.Automation.PSTypeName]'DshNative').Type) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class DshNative
{
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, IntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder s, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder s, int max);
    [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr SetActiveWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint key, byte alpha, uint flags);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
    [StructLayout(LayoutKind.Explicit)] public struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; [FieldOffset(8)] public HARDWAREINPUT hi; }

    // Factories keep PowerShell out of nested struct fields (which it copies).
    public static INPUT KeyVk(ushort vk, bool up)
    {
        INPUT i = new INPUT();
        i.type = 1;
        i.ki.wVk = vk;
        i.ki.dwFlags = up ? 2u : 0u;
        if (IsExtended(vk)) i.ki.dwFlags |= 1u;
        return i;
    }
    public static INPUT KeyScan(ushort scan, bool up)
    {
        INPUT i = new INPUT();
        i.type = 1;
        i.ki.wVk = 0;
        i.ki.wScan = scan;
        i.ki.dwFlags = up ? 6u : 4u;
        return i;
    }
    static bool IsExtended(ushort vk)
    {
        switch (vk)
        {
            case 0x2D: case 0x2E: case 0x24: case 0x23: case 0x21: case 0x22:
            case 0x26: case 0x28: case 0x25: case 0x27: case 0x90: case 0x2C:
            case 0x5D: case 0x5C: case 0x5B:
                return true;
            default:
                return false;
        }
    }

    public static void Move(int x, int y) { SetCursorPos(x, y); }
    public static void Wheel(int delta, int x, int y)
    {
        SetCursorPos(x, y);
        mouse_event(0x0800, 0, 0, delta, IntPtr.Zero);
    }
    public static void HWheel(int delta, int x, int y)
    {
        SetCursorPos(x, y);
        mouse_event(0x01000, 0, 0, delta, IntPtr.Zero);
    }
}
'@
}

[DshNative]::SetProcessDPIAware() | Out-Null

# --- mouse ---------------------------------------------------------------

$script:MouseDown = @{ left = 0x0002; right = 0x0008; middle = 0x0020 }
$script:MouseUp = @{ left = 0x0004; right = 0x0010; middle = 0x0040 }

function Click-At([int]$x, [int]$y, [string]$button = 'left', [int]$count = 1) {
    if (-not $script:MouseDown.ContainsKey($button)) { throw "unknown mouse button '$button'" }
    [DshNative]::SetCursorPos($x, $y) | Out-Null
    Start-Sleep -Milliseconds 20
    for ($i = 0; $i -lt $count; $i++) {
        [DshNative]::mouse_event($script:MouseDown[$button], 0, 0, 0, [IntPtr]::Zero)
        Start-Sleep -Milliseconds 20
        [DshNative]::mouse_event($script:MouseUp[$button], 0, 0, 0, [IntPtr]::Zero)
        if ($i -lt $count - 1) { Start-Sleep -Milliseconds 60 }
    }
}

function Mouse-Down-At([int]$x, [int]$y, [string]$button = 'left') {
    [DshNative]::SetCursorPos($x, $y) | Out-Null
    Start-Sleep -Milliseconds 20
    [DshNative]::mouse_event($script:MouseDown[$button], 0, 0, 0, [IntPtr]::Zero)
}

function Mouse-Up-At([int]$x, [int]$y, [string]$button = 'left') {
    [DshNative]::SetCursorPos($x, $y) | Out-Null
    Start-Sleep -Milliseconds 20
    [DshNative]::mouse_event($script:MouseUp[$button], 0, 0, 0, [IntPtr]::Zero)
}

# --- keyboard (SendInput, so Win key and non-ASCII work) -----------------

$script:Vk = @{
    'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'menu' = 0x12
    'win' = 0x5B; 'lwin' = 0x5B; 'rwin' = 0x5C
    'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B
    'space' = 0x20; 'backspace' = 0x08; 'bs' = 0x08; 'delete' = 0x2E; 'del' = 0x2E
    'insert' = 0x2D; 'ins' = 0x2D; 'home' = 0x24; 'end' = 0x23
    'pageup' = 0x21; 'pgup' = 0x21; 'pagedown' = 0x22; 'pgdn' = 0x22
    'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27
    'capslock' = 0x14; 'numlock' = 0x90; 'scrolllock' = 0x91
    'printscreen' = 0x2C; 'prtsc' = 0x2C; 'pause' = 0x13; 'apps' = 0x5D
    ';' = 0xBA; '=' = 0xBB; ',' = 0xBC; '-' = 0xBD; '.' = 0xBE; '/' = 0xBF
    '`' = 0xC0; '[' = 0xDB; '\' = 0xDC; ']' = 0xDD; "'" = 0xDE
}

# Keys whose KEYEVENTF_EXTENDEDKEY bit must be set or they arrive as the wrong key.
function Resolve-Vk([string]$token) {
    $t = $token.Trim().ToLowerInvariant()
    if ($t -eq '') { throw 'empty key token' }
    if ($script:Vk.ContainsKey($t)) { return [int]$script:Vk[$t] }
    if ($t -match '^f([1-9]|1[0-9]|2[0-4])$') { return 0x70 + ([int]$t.Substring(1) - 1) }
    if ($t.Length -eq 1) { return [int][char]$t.ToUpperInvariant() }
    throw "unknown key '$token'"
}

function Send-Inputs([System.Collections.Generic.List[DshNative+INPUT]]$inputs) {
    if ($inputs.Count -eq 0) { return }
    $size = [System.Runtime.InteropServices.Marshal]::SizeOf([type][DshNative+INPUT])
    $sent = [DshNative]::SendInput([uint32]$inputs.Count, $inputs.ToArray(), $size)
    if ($sent -ne $inputs.Count) { throw "SendInput delivered $sent of $($inputs.Count) events" }
}

# Type literal text as Unicode key events (works for CJK, unlike SendKeys).
function Send-Text([string]$text) {
    $batch = New-Object 'System.Collections.Generic.List[DshNative+INPUT]'
    foreach ($ch in $text.ToCharArray()) {
        $code = [int][char]$ch
        if ($code -eq 13) { continue }
        if ($code -eq 10) {
            $batch.Add([DshNative]::KeyVk([uint16]0x0D, $false))
            $batch.Add([DshNative]::KeyVk([uint16]0x0D, $true))
        } elseif ($code -eq 9) {
            $batch.Add([DshNative]::KeyVk([uint16]0x09, $false))
            $batch.Add([DshNative]::KeyVk([uint16]0x09, $true))
        } else {
            $batch.Add([DshNative]::KeyScan([uint16]$code, $false))
            $batch.Add([DshNative]::KeyScan([uint16]$code, $true))
        }
        if ($batch.Count -ge 96) {
            Send-Inputs $batch
            $batch.Clear()
            Start-Sleep -Milliseconds 10
        }
    }
    Send-Inputs $batch
}

# Press a chord such as "ctrl+shift+esc" or a single key such as "enter".
function Send-Chord([string]$keys) {
    $tokens = @($keys.Split('+') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
    if ($tokens.Count -eq 0) { throw 'no keys given' }
    $vks = @($tokens | ForEach-Object { Resolve-Vk $_ })
    $inputs = New-Object 'System.Collections.Generic.List[DshNative+INPUT]'
    foreach ($vk in $vks) { $inputs.Add([DshNative]::KeyVk([uint16]$vk, $false)) }
    for ($i = $vks.Count - 1; $i -ge 0; $i--) { $inputs.Add([DshNative]::KeyVk([uint16]$vks[$i], $true)) }
    Send-Inputs $inputs
}
# Raise a window to the foreground. SetForegroundWindow alone is refused for a
# process that does not own the foreground, so attach to the foreground thread
# first and fall back to a real click at the target point.
function Ensure-Foreground([int64]$hwnd, [int]$fallbackX = -1, [int]$fallbackY = -1) {
    if ($hwnd -eq 0) { return $true }
    $h = [IntPtr]$hwnd
    if ([DshNative]::IsIconic($h)) { [DshNative]::ShowWindow($h, 9) | Out-Null; Start-Sleep -Milliseconds 150 }
    if ([int64][DshNative]::GetForegroundWindow() -eq $hwnd) { return $true }

    [DshNative]::SetForegroundWindow($h) | Out-Null
    Start-Sleep -Milliseconds 120
    if ([int64][DshNative]::GetForegroundWindow() -eq $hwnd) { return $true }

    try {
        $fg = [DshNative]::GetForegroundWindow()
        $fgPid = 0
        $fgThread = [DshNative]::GetWindowThreadProcessId($fg, [ref]$fgPid)
        $me = [DshNative]::GetCurrentThreadId()
        [DshNative]::AttachThreadInput([uint32]$fgThread, [uint32]$me, $true) | Out-Null
        [DshNative]::BringWindowToTop($h) | Out-Null
        [DshNative]::SetForegroundWindow($h) | Out-Null
        [DshNative]::SetActiveWindow($h) | Out-Null
        [DshNative]::AttachThreadInput([uint32]$fgThread, [uint32]$me, $false) | Out-Null
    } catch { }
    Start-Sleep -Milliseconds 150
    if ([int64][DshNative]::GetForegroundWindow() -eq $hwnd) { return $true }

    if ($fallbackX -ge 0 -and $fallbackY -ge 0) {
        Click-At $fallbackX $fallbackY 'left' 1
        Start-Sleep -Milliseconds 220
        if ([int64][DshNative]::GetForegroundWindow() -eq $hwnd) { return $true }
    }
    return $false
}

# --- windows -------------------------------------------------------------

function Get-WindowTitle([IntPtr]$hwnd) {
    $sb = New-Object System.Text.StringBuilder 512
    [DshNative]::GetWindowTextW($hwnd, $sb, $sb.Capacity) | Out-Null
    return $sb.ToString()
}

function Get-WindowClass([IntPtr]$hwnd) {
    $sb = New-Object System.Text.StringBuilder 256
    [DshNative]::GetClassNameW($hwnd, $sb, $sb.Capacity) | Out-Null
    return $sb.ToString()
}

function Get-WindowRect([IntPtr]$hwnd) {
    $r = New-Object DshNative+RECT
    if (-not [DshNative]::GetWindowRect($hwnd, [ref]$r)) { return $null }
    return [pscustomobject]@{ left = $r.Left; top = $r.Top; width = $r.Right - $r.Left; height = $r.Bottom - $r.Top }
}

# Top-level windows in z-order, as the desktop root sees them.
function Get-TopWindows {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $foreground = [int64][DshNative]::GetForegroundWindow()
    $list = New-Object 'System.Collections.Generic.List[object]'
    $child = $walker.GetFirstChild($root)
    while ($null -ne $child) {
        try {
            $hwnd = [int64]$child.Current.NativeWindowHandle
            if ($hwnd -ne 0) {
                $pid_ = 0
                [DshNative]::GetWindowThreadProcessId([IntPtr]$hwnd, [ref]$pid_) | Out-Null
                $procName = ''
                try { $procName = (Get-Process -Id $pid_ -ErrorAction Stop).ProcessName } catch { }
                $rect = Get-WindowRect ([IntPtr]$hwnd)
                $list.Add([pscustomobject]@{
                    hwnd       = $hwnd
                    title      = (Get-WindowTitle ([IntPtr]$hwnd))
                    className  = (Get-WindowClass ([IntPtr]$hwnd))
                    pid        = [int]$pid_
                    process    = $procName
                    visible    = [bool][DshNative]::IsWindowVisible([IntPtr]$hwnd)
                    minimized  = [bool][DshNative]::IsIconic([IntPtr]$hwnd)
                    foreground = ($hwnd -eq $foreground)
                    rect       = $rect
                })
            }
        } catch { }
        $child = $walker.GetNextSibling($child)
    }
    return $list
}

# Resolve a window selector: hwnd number, exact title, or a title/class/process regex.
function Find-Window($selector) {
    $windows = Get-TopWindows
    if ($null -eq $selector -or "$selector" -eq '') {
        $fg = $windows | Where-Object { $_.foreground } | Select-Object -First 1
        if ($null -ne $fg) { return $fg }
        return ($windows | Where-Object { $_.visible -and $_.title -ne '' } | Select-Object -First 1)
    }
    if ($selector -is [int] -or "$selector" -match '^\d+$') {
        $want = [int64]$selector
        return ($windows | Where-Object { $_.hwnd -eq $want } | Select-Object -First 1)
    }
    $text = "$selector"
    $hit = $windows | Where-Object { $_.title -eq $text } | Select-Object -First 1
    if ($null -ne $hit) { return $hit }
    $rx = $null
    try { $rx = New-Object System.Text.RegularExpressions.Regex($text, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase) } catch { }
    if ($null -eq $rx) { return $null }
    return ($windows | Where-Object {
            ($_.title -match $rx) -or ($_.className -match $rx) -or ($_.process -match $rx)
        } | Select-Object -First 1)
}

function Get-WindowElement([int64]$hwnd) {
    return [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
}

# --- UI Automation tree --------------------------------------------------

function Get-ElementRole($element) {
    try { return $element.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '' } catch { return 'unknown' }
}

function Get-ElementRid($element) {
    try { return @($element.GetRuntimeId()) } catch { return @() }
}

function Read-ElementValue($element) {
    try {
        $pattern = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
            return $pattern.Current.Value
        }
    } catch { }
    try {
        $legacy = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern, [ref]$legacy)) {
            $v = $legacy.Current.Value
            if ($null -ne $v -and "$v" -ne '') { return $v }
        }
    } catch { }
    try {
        $textPattern = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$textPattern)) {
            $v = $textPattern.DocumentRange.GetText(-1)
            if ($null -ne $v -and "$v" -ne '') { return $v }
        }
    } catch { }
    return $null
}

# Depth-first walk with caps; each node carries its depth so the caller can indent.
function Get-ElementTree($rootElement, [int]$maxNodes, [int]$maxDepth, [bool]$includeOffscreen) {
    $nodes = New-Object 'System.Collections.Generic.List[object]'
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $stack = New-Object 'System.Collections.Generic.Stack[object]'
    $stack.Push([pscustomobject]@{ element = $rootElement; depth = 0 })
    $truncated = $false
    while ($stack.Count -gt 0) {
        if ($nodes.Count -ge $maxNodes) { $truncated = $true; break }
        $frame = $stack.Pop()
        $el = $frame.element
        $depth = $frame.depth
        try {
            $current = $el.Current
            $offscreen = [bool]$current.IsOffscreen
            if ($offscreen -and -not $includeOffscreen) { continue }
            $rect = $current.BoundingRectangle
            $name = "$($current.Name)"
            if ($name.Length -gt 160) { $name = $name.Substring(0, 160) + '...' }
            $value = Read-ElementValue $el
            if ($null -ne $value -and "$value".Length -gt 160) { $value = "$value".Substring(0, 160) + '...' }
            $nodes.Add([pscustomobject]@{
                depth      = $depth
                role       = (Get-ElementRole $el)
                name       = $name
                value      = $value
                automationId = "$($current.AutomationId)"
                hwnd       = [int64]$current.NativeWindowHandle
                enabled    = [bool]$current.IsEnabled
                offscreen  = $offscreen
                focused    = [bool]$current.HasKeyboardFocus
                rect       = [pscustomobject]@{ left = [int]$rect.X; top = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
                rid        = (Get-ElementRid $el)
            })
        } catch { continue }
        if ($depth -ge $maxDepth) { continue }
        $children = New-Object 'System.Collections.Generic.List[object]'
        $child = $walker.GetFirstChild($el)
        while ($null -ne $child) {
            $children.Add($child)
            $child = $walker.GetNextSibling($child)
        }
        for ($i = $children.Count - 1; $i -ge 0; $i--) {
            $stack.Push([pscustomobject]@{ element = $children[$i]; depth = $depth + 1 })
        }
    }
    return [pscustomobject]@{ nodes = $nodes; truncated = $truncated }
}

# Find a live element by the runtime id a previous snapshot handed out.
function Find-ElementByRid($rootElement, [int[]]$rid) {
    $want = ($rid -join ',')
    # Snapshot only hands out ids, so a search walks the live tree for a match.
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $stack = New-Object 'System.Collections.Generic.Stack[object]'
    $stack.Push($rootElement)
    $seen = 0
    while ($stack.Count -gt 0 -and $seen -lt 6000) {
        $el = $stack.Pop()
        $seen++
        try {
            if ((($el.GetRuntimeId()) -join ',') -eq $want) { return $el }
        } catch { }
        try {
            $child = $walker.GetFirstChild($el)
            while ($null -ne $child) { $stack.Push($child); $child = $walker.GetNextSibling($child) }
        } catch { }
    }
    return $null
}

# Every piece of readable text under an element, best effort (Scrape substitute).
function Get-ElementText($rootElement) {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $stack = New-Object 'System.Collections.Generic.Stack[object]'
    $stack.Push($rootElement)
    $lines = New-Object 'System.Collections.Generic.List[string]'
    $seen = 0
    while ($stack.Count -gt 0 -and $seen -lt 2000) {
        $el = $stack.Pop()
        $seen++
        $text = ''
        try {
            $value = Read-ElementValue $el
            $name = "$($el.Current.Name)"
            if ($null -ne $value -and "$value".Trim() -ne '') { $text = "$value" } else { $text = $name }
        } catch { }
        $text = $text.Trim()
        if ($text -ne '' -and -not $lines.Contains($text)) { $lines.Add($text) }
        try {
            $child = $walker.GetFirstChild($el)
            while ($null -ne $child) { $stack.Push($child); $child = $walker.GetNextSibling($child) }
        } catch { }
    }
    return [pscustomobject]@{ lines = $lines; truncated = ($seen -ge 2000) }
}