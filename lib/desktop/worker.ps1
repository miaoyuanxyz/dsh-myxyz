# Desktop action worker for the local kit.
#
# Usage:
#   powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass \
#       -File worker.ps1 -Action <name> -Request <base64 json>
#
# The answer is written to stdout as base64(utf8 json) so the parent never has to
# reason about the console code page. Exits 0 for a successful round trip even
# when the action itself failed; the JSON carries { ok: false, error }.

param(
    [Parameter(Mandatory = $true)][string]$Action,
    [string]$Request = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$reqObj = @{}
if ($Request -ne '') {
    $json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Request))
    $parsed = $json | ConvertFrom-Json
    foreach ($p in $parsed.PSObject.Properties) { $reqObj[$p.Name] = $p.Value }
    $req = $parsed
} else {
    $req = [pscustomobject]@{}
}

function Get-Prop([string]$name, $default = $null) {
    if ($reqObj.ContainsKey($name) -and $null -ne $reqObj[$name]) { return $reqObj[$name] }
    return $default
}

# Resolve a click/type/scroll target: a snapshot ref, a raw point, or a rect.
function Resolve-Target {
    $rid = Get-Prop 'rid'
    $hwndArg = Get-Prop 'hwnd' 0
    $x = Get-Prop 'x' $null
    $y = Get-Prop 'y' $null
    $rect = Get-Prop 'rect' $null

    if ($null -ne $rid -and @($rid).Count -gt 0) {
        $element = $null
        if ([int64]$hwndArg -ne 0) {
            $windowElement = Get-WindowElement ([int64]$hwndArg)
            if ($null -ne $windowElement) { $element = Find-ElementByRid $windowElement ([int[]]@($rid)) }
        }
        if ($null -eq $element) {
            $element = Find-ElementByRid ([System.Windows.Automation.AutomationElement]::RootElement) ([int[]]@($rid))
        }
        if ($null -eq $element) {
            if ($null -ne $rect) {
                return [pscustomobject]@{ element = $null; x = [int]($rect.left + [math]::Floor($rect.width / 2)); y = [int]($rect.top + [math]::Floor($rect.height / 2)); stale = $true }
            }
            throw 'element no longer exists; take a fresh desktop_snapshot'
        }
        $point = $null
        try { $point = $element.GetClickablePoint() } catch { }
        if ($null -ne $point) { return [pscustomobject]@{ element = $element; x = [int]$point.X; y = [int]$point.Y; stale = $false } }
        $r = $element.Current.BoundingRectangle
        return [pscustomobject]@{ element = $element; x = [int]($r.X + $r.Width / 2); y = [int]($r.Y + $r.Height / 2); stale = $false }
    }

    if ($null -ne $x -and $null -ne $y) {
        return [pscustomobject]@{ element = $null; x = [int]$x; y = [int]$y; stale = $false }
    }

    if ($null -ne $rect) {
        return [pscustomobject]@{ element = $null; x = [int]($rect.left + [math]::Floor($rect.width / 2)); y = [int]($rect.top + [math]::Floor($rect.height / 2)); stale = $false }
    }

    throw 'give either rid (from desktop_snapshot) or x/y coordinates'
}


function Do-Windows {
    $list = @(Get-TopWindows)
    return [pscustomobject]@{ windows = $list; count = $list.Count }
}

function Do-Snapshot {
    $selector = Get-Prop 'selector' $null
    $maxNodes = [int](Get-Prop 'maxNodes' 250)
    $maxDepth = [int](Get-Prop 'maxDepth' 8)
    $includeOffscreen = [bool](Get-Prop 'includeOffscreen' $false)
    $wantText = [bool](Get-Prop 'text' $false)

    $window = $null
    if ($null -ne $selector -and "$selector" -ne '') {
        $window = Find-Window $selector
        if ($null -eq $window) { throw "no window matches '$selector'" }
        $root = Get-WindowElement ([int64]$window.hwnd)
        if ($null -eq $root) { throw "window '$($window.title)' has no automation element" }
        if ([DshNative]::IsIconic([IntPtr]$window.hwnd)) {
            return [pscustomobject]@{ window = $window; nodes = @(); truncated = $false; minimized = $true; text = $null }
        }
    } else {
        $root = [System.Windows.Automation.AutomationElement]::RootElement
    }

    $tree = Get-ElementTree $root $maxNodes $maxDepth $includeOffscreen
    $textLines = $null
    if ($wantText) { $textLines = (Get-ElementText $root).lines }
    return [pscustomobject]@{
        window    = $window
        nodes     = $tree.nodes
        truncated = [bool]$tree.truncated
        minimized = $false
        text      = $textLines
    }
}

function Do-Screenshot {
    $path = [string](Get-Prop 'path' '')
    if ($path -eq '') { throw 'path is required' }
    $mode = [string](Get-Prop 'mode' 'screen')
    $region = Get-Prop 'region' $null
    $selector = Get-Prop 'selector' $null

    $left = 0; $top = 0; $width = 0; $height = 0
    $target = $null
    if ($mode -eq 'window') {
        $target = Find-Window $selector
        if ($null -eq $target) { throw "no window matches '$selector'" }
        if ([DshNative]::IsIconic([IntPtr]$target.hwnd)) { throw "window '$($target.title)' is minimized" }
        $r = Get-WindowRect ([IntPtr]$target.hwnd)
        if ($null -eq $r) { throw 'could not read the window rectangle' }
        $left = $r.left; $top = $r.top; $width = $r.width; $height = $r.height
    } elseif ($mode -eq 'region') {
        if ($null -eq $region -or @($region).Count -ne 4) { throw 'region needs [left,top,right,bottom]' }
        $left = [int]$region[0]; $top = [int]$region[1]
        $width = [int]$region[2] - $left; $height = [int]$region[3] - $top
    } else {
        $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $left = $vs.X; $top = $vs.Y; $width = $vs.Width; $height = $vs.Height
    }
    if ($width -le 0 -or $height -le 0) { throw "degenerate capture area ${width}x${height}" }

    $dir = Split-Path -Parent $path
    if ($dir -ne '' -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $bitmap = New-Object System.Drawing.Bitmap($width, $height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($left, $top, 0, 0, $bitmap.Size)
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bitmap.Dispose()

    $monitors = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
            [pscustomobject]@{ device = $_.DeviceName; primary = $_.Primary; bounds = @($_.Bounds.X, $_.Bounds.Y, $_.Bounds.Width, $_.Bounds.Height) }
        })
    return [pscustomobject]@{
        path     = $path
        mode     = $mode
        rect     = @($left, $top, $width, $height)
        window   = $target
        monitors = $monitors
        cursor   = [pscustomobject]@{ x = [System.Windows.Forms.Cursor]::Position.X; y = [System.Windows.Forms.Cursor]::Position.Y }
    }
}

function Do-Click {
    $target = Resolve-Target
    $button = [string](Get-Prop 'button' 'left')
    $count = [int](Get-Prop 'count' 1)
    if ($count -lt 1) { $count = 1 }
    $hwndArg = [int64](Get-Prop 'hwnd' 0)
    if ($hwndArg -eq 0 -and $null -ne $target.element) {
        try { $hwndArg = [int64]$target.element.Current.NativeWindowHandle } catch { }
    }
    $raised = $true
    if ($hwndArg -ne 0) { $raised = Ensure-Foreground $hwndArg $target.x $target.y }
    Click-At $target.x $target.y $button $count
    return [pscustomobject]@{ clicked = $true; x = $target.x; y = $target.y; button = $button; count = $count; raised = $raised; stale = [bool]$target.stale }
}

function Do-Type {
    $text = [string](Get-Prop 'text' '')
    if ($text -eq '') { throw 'text is required' }
    $mode = [string](Get-Prop 'mode' 'type')
    $submit = [bool](Get-Prop 'submit' $false)
    $hwndArg = [int64](Get-Prop 'hwnd' 0)
    $hasTarget = ($null -ne (Get-Prop 'rid' $null)) -or (($null -ne (Get-Prop 'x' $null)) -and ($null -ne (Get-Prop 'y' $null)))
    $target = $null
    if ($hasTarget) { $target = Resolve-Target }

    $focusHwnd = $hwndArg
    if ($focusHwnd -eq 0 -and $null -ne $target -and $null -ne $target.element) {
        try { $focusHwnd = [int64]$target.element.Current.NativeWindowHandle } catch { }
    }
    if ($focusHwnd -ne 0) {
        $fx = -1; $fy = -1
        if ($null -ne $target) { $fx = $target.x; $fy = $target.y }
        if (-not (Ensure-Foreground $focusHwnd $fx $fy)) {
            throw 'cannot bring the target window to the foreground, so typing would land elsewhere; click the window first'
        }
    }

    if ($null -ne $target) {
        # A real click puts the caret where the caller pointed and settles focus.
        Click-At $target.x $target.y 'left' 1
        Start-Sleep -Milliseconds 120
    }

    if ($mode -eq 'paste') {
        $previous = $null
        try { $previous = Get-Clipboard -Raw -ErrorAction SilentlyContinue } catch { }
        Set-Clipboard -Value $text
        Start-Sleep -Milliseconds 80
        Send-Chord 'ctrl+v'
        Start-Sleep -Milliseconds 250
        if ($null -ne $previous) {
            try { Set-Clipboard -Value $previous } catch { }
        }
    } else {
        Send-Text $text
    }
    if ($submit) {
        Start-Sleep -Milliseconds 120
        Send-Chord 'enter'
    }
    return [pscustomobject]@{ typed = $text.Length; mode = $mode; submitted = $submit }
}

function Do-Key {
    $keys = [string](Get-Prop 'keys' '')
    if ($keys -eq '') { throw 'keys is required' }
    Send-Chord $keys
    return [pscustomobject]@{ keys = $keys }
}

function Do-Scroll {
    $direction = [string](Get-Prop 'direction' 'down')
    $amount = [int](Get-Prop 'amount' 3)
    if ($amount -le 0) { $amount = 1 }
    $target = Resolve-Target
    $delta = 120 * $amount
    switch ($direction.ToLowerInvariant()) {
        'down'  { [DshNative]::Wheel(-$delta, $target.x, $target.y) }
        'up'    { [DshNative]::Wheel($delta, $target.x, $target.y) }
        'right' { [DshNative]::HWheel($delta, $target.x, $target.y) }
        'left'  { [DshNative]::HWheel(-$delta, $target.x, $target.y) }
        default { throw "unknown scroll direction '$direction'" }
    }
    return [pscustomobject]@{ scrolled = $direction; amount = $amount; x = $target.x; y = $target.y }
}

function Do-Drag {
    $fromRaw = Get-Prop 'from' $null
    $toRaw = Get-Prop 'to' $null
    if ($null -eq $fromRaw -or $null -eq $toRaw) { throw 'from and to are required' }
    $button = [string](Get-Prop 'button' 'left')

    function Point-Of($raw) {
        if ($null -ne $raw.rid -and @($raw.rid).Count -gt 0) {
            $hwnd = [int64]$raw.hwnd
            $windowElement = Get-WindowElement $hwnd
            $el = Find-ElementByRid $windowElement ([int[]]@($raw.rid))
            if ($null -eq $el) { throw 'drag element no longer exists; take a fresh desktop_snapshot' }
            try { $p = $el.GetClickablePoint(); return @([int]$p.X, [int]$p.Y) } catch { }
            $r = $el.Current.BoundingRectangle
            return @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
        }
        return @([int]$raw.x, [int]$raw.y)
    }

    $from = Point-Of $fromRaw
    $to = Point-Of $toRaw
    Mouse-Down-At $from[0] $from[1] $button
    $steps = 12
    for ($i = 1; $i -le $steps; $i++) {
        $nx = [int]($from[0] + ($to[0] - $from[0]) * $i / $steps)
        $ny = [int]($from[1] + ($to[1] - $from[1]) * $i / $steps)
        [DshNative]::SetCursorPos($nx, $ny) | Out-Null
        Start-Sleep -Milliseconds 25
    }
    Start-Sleep -Milliseconds 60
    Mouse-Up-At $to[0] $to[1] $button
    return [pscustomobject]@{ from = $from; to = $to; button = $button }
}

function Do-Wait {
    $kind = [string](Get-Prop 'kind' 'window')
    $timeout = [int](Get-Prop 'timeoutMs' 10000)
    $interval = [int](Get-Prop 'intervalMs' 400)
    if ($timeout -lt 0) { $timeout = 0 }
    $watch = [System.Diagnostics.Stopwatch]::StartNew()

    if ($kind -eq 'sleep') {
        Start-Sleep -Milliseconds $timeout
        return [pscustomobject]@{ kind = 'sleep'; elapsedMs = $watch.ElapsedMilliseconds; found = $true }
    }

    $pattern = [string](Get-Prop 'pattern' '')
    if ($pattern -eq '') { throw "pattern is required for wait kind '$kind'" }
    $selector = Get-Prop 'selector' $null
    $rx = New-Object System.Text.RegularExpressions.Regex($pattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)

    while ($true) {
        if ($kind -eq 'window') {
            $window = Find-Window $pattern
            if ($null -ne $window -and ($window.title -match $rx -or $window.className -match $rx -or $window.process -match $rx)) {
                return [pscustomobject]@{ kind = 'window'; found = $true; elapsedMs = $watch.ElapsedMilliseconds; window = $window }
            }
        } elseif ($kind -eq 'text') {
            $target = $null
            if ($null -ne $selector -and "$selector" -ne '') {
                $target = Find-Window $selector
                if ($null -eq $target) {
                    if ($watch.ElapsedMilliseconds -ge $timeout) { break }
                    Start-Sleep -Milliseconds $interval
                    continue
                }
            } else {
                $target = Find-Window $null
            }
            if ($null -ne $target) {
                $root = Get-WindowElement ([int64]$target.hwnd)
                if ($null -ne $root) {
                    $body = ((Get-ElementText $root).lines) -join "`n"
                    if ($body -match $rx) {
                        return [pscustomobject]@{ kind = 'text'; found = $true; elapsedMs = $watch.ElapsedMilliseconds; window = $target; match = $matches[0] }
                    }
                }
            }
        } else {
            throw "unknown wait kind '$kind'"
        }
        if ($watch.ElapsedMilliseconds -ge $timeout) {
            return [pscustomobject]@{ kind = $kind; found = $false; elapsedMs = $watch.ElapsedMilliseconds }
        }
        Start-Sleep -Milliseconds $interval
    }
}

try {
    switch ($Action) {
        'windows'    { $result = Do-Windows }
        'snapshot'   { $result = Do-Snapshot }
        'screenshot' { $result = Do-Screenshot }
        'click'      { $result = Do-Click }
        'type'       { $result = Do-Type }
        'key'        { $result = Do-Key }
        'scroll'     { $result = Do-Scroll }
        'drag'       { $result = Do-Drag }
        'wait'       { $result = Do-Wait }
        default      { throw "unknown action '$Action'" }
    }
    $payload = [pscustomobject]@{ ok = $true; action = $Action; data = $result }
} catch {
    $payload = [pscustomobject]@{
        ok     = $false
        action = $Action
        error  = $_.Exception.Message
        type   = $_.Exception.GetType().Name
        line   = $_.InvocationInfo.ScriptLineNumber
    }
}

$json = $payload | ConvertTo-Json -Depth 12 -Compress
[Console]::Out.Write([System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)))
[Console]::Out.Flush()