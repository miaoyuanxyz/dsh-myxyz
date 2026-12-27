# Stop the DSH GitHub helper (Local\GitHubProxyDshStop) and this plugin's watchdog.
# While the plugin is enabled it will start the helper again. Disable the plugin first.
param(
    [string]$DataDir = ''
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
    $DataDir = Join-Path $dshHome 'myxyz\github-proxy'
}
$stateFile = Join-Path $DataDir 'bin\runtime\dsh-state.flag'
$launcher = Join-Path $DataDir 'warm-launcher.vbs'
$binDir = Join-Path $DataDir 'bin'
$eventName = 'Local\GitHubProxyDshStop'

$watchdogs = @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($launcher, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
foreach ($watchdog in $watchdogs) {
    Stop-Process -Id $watchdog.ProcessId -Force -ErrorAction SilentlyContinue
}
Write-Host ("Watchdog processes stopped: {0}" -f $watchdogs.Count)

try {
    $ev = [System.Threading.EventWaitHandle]::OpenExisting($eventName)
} catch {
    Write-Host 'No running DSH GitHub helper (stop event not found).'
    exit 0
}

try {
    $ev.Set() | Out-Null
} finally {
    $ev.Dispose()
}

for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 250
    if (-not (Test-Path -LiteralPath $stateFile)) { break }
}

if (Test-Path -LiteralPath $stateFile) {
    Write-Error "Helper state file still exists after 15 seconds: $stateFile"
    exit 1
}

$prefix = $binDir.TrimEnd('\') + '\'
$left = Get-CimInstance Win32_Process -Filter "Name='GitHubProxyDsh.exe' OR Name='warp-plus.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }
if ($left) {
    Write-Host 'Helper processes from this plugin are still running:'
    $left | Select-Object ProcessId, Name, ExecutablePath | Format-Table -AutoSize
    exit 1
}

Write-Host 'DSH GitHub helper stopped and its WARP child cleaned up.'
