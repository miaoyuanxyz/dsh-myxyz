param(
    [ValidateSet('status', 'enable', 'disable')]
    [string]$Action = 'status',
    [string]$DataDir = ''
)

$ErrorActionPreference = 'Stop'
$runKeyPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$valueName = 'DSH MyXYZ GitHub Proxy'
if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
    $DataDir = Join-Path $dshHome 'myxyz\github-proxy'
}
$dataDir = $DataDir
$helperExe = Join-Path $dataDir 'bin\GitHubProxyDsh.exe'
$launcher = Join-Path $dataDir 'warm-launcher.vbs'
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
$command = '"' + $wscript + '" //B //Nologo "' + $launcher + '"'
$backupFile = Join-Path $dataDir 'autostart-backup.json'

function Get-Entry {
    try {
        $item = Get-ItemProperty -Path $runKeyPath -Name $valueName -ErrorAction Stop
        return [string]$item.$valueName
    } catch {
        return $null
    }
}

function Test-OwnEntry([string]$value) {
    if ([string]::IsNullOrWhiteSpace($value)) { return $false }
    if ($value -eq $command) { return $true }
    return ($value.IndexOf($launcher, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

function Get-WatchdogProcesses {
    return @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($launcher, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
}

function Show-Status {
    $entry = Get-Entry
    $enabled = -not [string]::IsNullOrWhiteSpace($entry)
    Write-Host ('autostart: ' + $(if ($enabled) { 'enabled' } else { 'disabled' }))
    if ($enabled) { Write-Host ('run_value: ' + $entry) }
    Write-Host ('expected_command: ' + $command)
    Write-Host ('wscript_exists: ' + (Test-Path -LiteralPath $wscript))
    Write-Host ('launcher_exists: ' + (Test-Path -LiteralPath $launcher))
    Write-Host ('helper_exists: ' + (Test-Path -LiteralPath $helperExe))
    $watchdogs = @(Get-WatchdogProcesses)
    if ($watchdogs.Count -gt 0) {
        Write-Host ('watchdog_running: pid=' + (($watchdogs | ForEach-Object { $_.ProcessId }) -join ','))
    } else {
        Write-Host 'watchdog_running: false'
    }
    $proc = Get-CimInstance Win32_Process -Filter "Name='GitHubProxyDsh.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($proc) {
        Write-Host ('helper_running: pid=' + $proc.ProcessId + ' started=' + $proc.CreationDate.ToString('o'))
    } else {
        Write-Host 'helper_running: false'
    }
    $flag = Join-Path $dataDir 'bin\runtime\dsh-state.flag'
    if (Test-Path -LiteralPath $flag) {
        $ready = Get-Content -LiteralPath $flag | Where-Object { $_ -match '^ready=' }
        if ($ready) { Write-Host ('helper_state: ' + ($ready -join '; ')) }
    }
}

if ($Action -eq 'status') {
    Show-Status
    exit 0
}

if ($Action -eq 'enable') {
    if (-not (Test-Path -LiteralPath $wscript)) { throw "wscript.exe not found: $wscript" }
    if (-not (Test-Path -LiteralPath $helperExe)) { throw "helper not found: $helperExe" }
    if (-not (Test-Path -LiteralPath $launcher)) { throw "hidden launcher not found: $launcher" }

    $existing = Get-Entry
    if ($existing -and -not (Test-OwnEntry $existing)) {
        throw "An unrelated '$valueName' Run entry already exists; refusing to overwrite it. Current value: $existing"
    }

    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
    $backup = [ordered]@{
        recordedAt = (Get-Date).ToUniversalTime().ToString('o')
        runKey = $runKeyPath
        valueName = $valueName
        previousExists = -not [string]::IsNullOrWhiteSpace($existing)
        previousValue = $existing
        command = $command
    }
    [IO.File]::WriteAllText($backupFile, ($backup | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))

    Set-ItemProperty -Path $runKeyPath -Name $valueName -Value $command -Type String
    $readBack = Get-Entry
    if ($readBack -ne $command) { throw 'Run entry did not read back as written.' }
    if ((@(Get-WatchdogProcesses)).Count -eq 0) {
        Start-Process -FilePath $wscript -ArgumentList @('//B', '//Nologo', $launcher) -WindowStyle Hidden
        Start-Sleep -Milliseconds 700
    }
    $watchdogs = @(Get-WatchdogProcesses)
    Write-Host 'autostart enabled for the current user.'
    Write-Host ('run_value: ' + $readBack)
    Write-Host ('backup: ' + $backupFile)
    Write-Host ('watchdog_running: ' + $(if ($watchdogs.Count -gt 0) { 'true' } else { 'false' }))
    Write-Host 'The hidden watchdog starts the helper at Windows login and restarts it if needed.'
    exit 0
}

if ($Action -eq 'disable') {
    $existing = Get-Entry
    if ($existing) {
        if (-not (Test-OwnEntry $existing)) {
            throw "The '$valueName' Run entry does not look like this tool's launcher; refusing to remove it. Current value: $existing"
        }
        Remove-ItemProperty -Path $runKeyPath -Name $valueName
    }
    $after = Get-Entry
    if ($after) { throw 'autostart entry is still present after removal.' }
    $watchdogs = @(Get-WatchdogProcesses)
    foreach ($watchdog in $watchdogs) {
        Stop-Process -Id $watchdog.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Write-Host 'autostart disabled for the current user.'
    Write-Host ('watchdog processes stopped: ' + $watchdogs.Count)
    Write-Host 'The currently running helper was left untouched; use stop.ps1 after disabling the plugin if you also want to stop it.'
    exit 0
}
