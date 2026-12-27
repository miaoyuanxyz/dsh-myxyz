param(
    [ValidateSet('status', 'enable', 'disable', 'sync')]
    [string]$Action = 'status',
    [string]$DataDir = ''
)

$ErrorActionPreference = 'Stop'
$internetKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
    $DataDir = Join-Path $dshHome 'myxyz\github-proxy'
}
$dataDir = $DataDir
$configFile = Join-Path $dataDir 'browser-pac.json'
$backupFile = Join-Path $dataDir 'browser-pac-backup.json'
$stateFile = Join-Path $dataDir 'state.json'
function Read-Json([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    try { return (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json) } catch { return $null }
}

function Write-Json([string]$path, $value) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
    [IO.File]::WriteAllText($path, ($value | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
}

function Get-RegValue([string]$name) {
    $item = Get-ItemProperty -Path $internetKey -ErrorAction SilentlyContinue
    if ($null -eq $item) { return $null }
    $prop = $item.PSObject.Properties[$name]
    if ($null -eq $prop) { return $null }
    return [string]$prop.Value
}

function Set-AutoConfig([string]$value) {
    if ([string]::IsNullOrEmpty($value)) {
        Remove-ItemProperty -Path $internetKey -Name AutoConfigURL -ErrorAction SilentlyContinue
    } else {
        New-ItemProperty -Path $internetKey -Name AutoConfigURL -Value $value -PropertyType String -Force | Out-Null
    }
}

function Test-OurPac([string]$value, [string]$desired) {
    if ([string]::IsNullOrWhiteSpace($value)) { return $false }
    if ($value -eq $desired) { return $true }
    $config = Read-Json $configFile
    return ($null -ne $config -and $config.enabled -and ([string]$config.pacUrl) -eq $value)
}

function Invoke-ProxyRefresh {
    if (-not ('GitHubProxy.WinInetNative' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace GitHubProxy {
    public static class WinInetNative {
        [DllImport("wininet.dll", SetLastError = true)]
        public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
    }
}
"@
    }
    [GitHubProxy.WinInetNative]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null
    [GitHubProxy.WinInetNative]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null
}

function Get-HelperState {
    $state = Read-Json $stateFile
    if ($null -eq $state -or [string]::IsNullOrWhiteSpace([string]$state.proxyUrl)) {
        throw 'helper address is not available in state.json; start the local GitHub helper first.'
    }
    $proxyUrl = ([string]$state.proxyUrl).TrimEnd('/')
    if ($proxyUrl -notmatch '^http://127\.0\.0\.1:\d+$') {
        throw "unexpected helper address: $proxyUrl"
    }
    return $state
}

function Get-DesiredPac {
    $state = Get-HelperState
    return ([string]$state.proxyUrl).TrimEnd('/') + '/github-control.pac'
}

function Test-PacEndpoint([string]$pacUrl) {
    $lines = & curl.exe -sS --noproxy '*' -m 5 $pacUrl 2>$null
    if ($LASTEXITCODE -ne 0) { return $false }
    $body = $lines -join "`n"
    return ($body -match 'FindProxyForURL' -and $body -match 'PROXY 127\.0\.0\.1:\d+; DIRECT')
}

function Ensure-Backup([string]$desired) {
    if (Test-Path -LiteralPath $backupFile) { return }
    $currentAuto = Get-RegValue 'AutoConfigURL'
    if ($currentAuto -and (Test-OurPac $currentAuto $desired)) {
        # If a previous backup disappeared, the pre-existing state was direct.
        $currentAuto = ''
    }
    $backup = [ordered]@{
        recordedAt = (Get-Date).ToUniversalTime().ToString('o')
        autoConfigUrl = $currentAuto
        proxyEnable = Get-RegValue 'ProxyEnable'
        proxyServer = Get-RegValue 'ProxyServer'
        autoDetect = Get-RegValue 'AutoDetect'
    }
    Write-Json $backupFile $backup
}

function Update-Config([bool]$enabled, [string]$pacUrl) {
    $config = [ordered]@{
        enabled = $enabled
        pacUrl = $pacUrl
        updatedAt = (Get-Date).ToUniversalTime().ToString('o')
    }
    Write-Json $configFile $config
}

function Sync-Pac {
    $config = Read-Json $configFile
    if ($null -eq $config -or -not $config.enabled) { return 'disabled' }
    $desired = Get-DesiredPac
    if (-not (Test-PacEndpoint $desired)) { throw "helper PAC endpoint is not responding: $desired" }
    $current = Get-RegValue 'AutoConfigURL'
    if ($current -eq $desired) {
        Ensure-Backup $desired
        Update-Config $true $desired
        return 'already-current'
    }
    if ($current -and -not (Test-OurPac $current $desired)) {
        throw "system AutoConfigURL is already used by another PAC; refusing to overwrite: $current"
    }
    Ensure-Backup $desired
    Set-AutoConfig $desired
    Invoke-ProxyRefresh
    Update-Config $true $desired
    return 'updated'
}

if ($Action -eq 'status') {
    $config = Read-Json $configFile
    $backup = Read-Json $backupFile
    $systemPac = Get-RegValue 'AutoConfigURL'
    $helper = Get-Content -LiteralPath $stateFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
    $pacUrl = if ($helper -and $helper.proxyUrl) { ([string]$helper.proxyUrl).TrimEnd('/') + '/github-control.pac' } else { $null }
    Write-Host ('browser_pac_config: ' + $(if ($config -and $config.enabled) { 'enabled' } else { 'disabled' }))
    Write-Host ('system_AutoConfigURL: ' + $(if ($systemPac) { $systemPac } else { '<absent>' }))
    if ($config -and $config.pacUrl) { Write-Host ('configured_pac: ' + $config.pacUrl) }
    Write-Host ('helper_proxy: ' + $(if ($helper -and $helper.proxyUrl) { $helper.proxyUrl } else { '<unknown>' }))
    if ($pacUrl) { Write-Host ('helper_pac_reachable: ' + (Test-PacEndpoint $pacUrl)) }
    if (Test-Path -LiteralPath $backupFile) {
        Write-Host ('original_AutoConfigURL: ' + $(if ($backup.autoConfigUrl) { $backup.autoConfigUrl } else { '<absent>' }))
        Write-Host ('backup_file: ' + $backupFile)
    } else {
        Write-Host 'original_AutoConfigURL: <not backed up yet>'
    }
    exit 0
}

if ($Action -eq 'enable') {
    $desired = Get-DesiredPac
    $current = Get-RegValue 'AutoConfigURL'
    if ($current -and -not (Test-OurPac $current $desired)) {
        throw "system AutoConfigURL is already used by another PAC; refusing to overwrite: $current"
    }
    if (-not (Test-PacEndpoint $desired)) { throw "helper PAC endpoint is not responding: $desired" }
    Ensure-Backup $desired
    Update-Config $true $desired
    $result = Sync-Pac
    Write-Host ('browser PAC enabled: ' + $desired + ' (' + $result + ')')
    Write-Host ('backup: ' + $backupFile)
    Write-Host 'Only GitHub domains will use the helper; all other URLs return DIRECT.'
    exit 0
}

if ($Action -eq 'disable') {
    $current = Get-RegValue 'AutoConfigURL'
    $config = Read-Json $configFile
    $owned = $false
    if ($config -and $config.enabled -and $config.pacUrl -and $current -eq ([string]$config.pacUrl)) { $owned = $true }
    $restored = $false
    if ($owned) {
        $backup = Read-Json $backupFile
        $original = $null
        if ($backup) { $original = [string]$backup.autoConfigUrl }
        Set-AutoConfig $original
        Invoke-ProxyRefresh
        $restored = $true
    } elseif ($current) {
        Write-Host ('system AutoConfigURL is not ours; left untouched: ' + $current)
    }
    Update-Config $false ''
    if ($restored) { Write-Host 'browser PAC disabled and the previous AutoConfigURL restored.' }
    else { Write-Host 'browser PAC disabled (no owned system PAC was present).' }
    exit 0
}

if ($Action -eq 'sync') {
    $result = Sync-Pac
    Write-Host ('browser PAC sync: ' + $result)
    exit 0
}
