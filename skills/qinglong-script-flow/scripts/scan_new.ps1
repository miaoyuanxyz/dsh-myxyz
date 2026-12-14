# scan_new.ps1 - list scripts under E:\Tools that are not recorded in the ledger yet.
# Usage: powershell -ExecutionPolicy Bypass -File scan_new.ps1 [-Tools E:\Tools] [-Ledger path]
param(
    [string]$Tools  = 'E:\Tools',
    [string]$Ledger = 'E:\Work\服务器\青龙脚本\_已处理.json'
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path $Tools)) { Write-Output "TOOLS-DIR-MISSING: $Tools"; exit 2 }

$seen = @{}
if (Test-Path $Ledger) {
    try {
        $raw = Get-Content -Path $Ledger -Raw -Encoding UTF8
        if ($raw -and $raw.Trim()) {
            $data = $raw | ConvertFrom-Json
            foreach ($e in @($data)) {
                if ($e -and $e.md5) { $seen[[string]$e.md5] = [string]$e.file }
            }
        }
    } catch {
        Write-Output "WARN: ledger parse failed: $($_.Exception.Message)"
    }
}

$files = Get-ChildItem -Path $Tools -Recurse -File -Include *.py,*.js -ErrorAction SilentlyContinue |
         Sort-Object LastWriteTime -Descending

$new = @()
foreach ($f in $files) {
    $md5 = (Get-FileHash -Path $f.FullName -Algorithm MD5).Hash
    if (-not $seen.ContainsKey($md5)) {
        $new += [pscustomobject]@{
            File     = $f.FullName
            Size     = $f.Length
            Modified = $f.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss')
            MD5      = $md5
        }
    }
}

if ($new.Count -eq 0) { Write-Output 'NO-NEW-SCRIPT'; exit 0 }
$new | Format-Table -AutoSize | Out-String -Width 220
exit 0