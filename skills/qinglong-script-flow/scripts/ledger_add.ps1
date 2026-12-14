# ledger_add.ps1 - append one processed script record to the ledger JSON.
# Usage: powershell -ExecutionPolicy Bypass -File ledger_add.ps1 -File "E:\Tools\x.py" -Platform web -Verdict adopted -Task dtai -Note "0.2 CNY/day"
param(
    [Parameter(Mandatory=$true)][string]$File,
    [Parameter(Mandatory=$true)][ValidateSet('web','wxapp','app','unknown')][string]$Platform,
    [Parameter(Mandatory=$true)][ValidateSet('adopted','rejected')][string]$Verdict,
    [string]$Task   = '',
    [string]$Note   = '',
    [string]$Ledger = 'E:\Work\服务器\青龙脚本\_已处理.json'
)
$ErrorActionPreference = 'Stop'

$md5 = ''
if (Test-Path $File) { $md5 = (Get-FileHash -Path $File -Algorithm MD5).Hash }

$items = @()
if (Test-Path $Ledger) {
    try {
        $raw = Get-Content -Path $Ledger -Raw -Encoding UTF8
        if ($raw -and $raw.Trim()) { $items = @($raw | ConvertFrom-Json) }
    } catch { $items = @() }
}

$items += [pscustomobject]@{
    file     = $File
    md5      = $md5
    ts       = (Get-Date -Format 'yyyy-MM-dd HH:mm')
    platform = $Platform
    verdict  = $Verdict
    task     = $Task
    note     = $Note
}

$parts = @()
foreach ($i in $items) { $parts += ($i | ConvertTo-Json -Compress -Depth 4) }
$json = '[' + ($parts -join ",`r`n") + ']'
$dir = Split-Path -Parent $Ledger
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
Set-Content -Path $Ledger -Value $json -Encoding UTF8
Write-Output ("LEDGER-UPDATED: {0} ({1} entries)" -f $Ledger, $items.Count)