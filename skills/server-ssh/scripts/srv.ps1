#Requires -Version 5.1
<#
.SYNOPSIS
    远程服务器（SSH 别名 yuan / 192.168.3.23）操作封装。

.DESCRIPTION
    把"看状态 / 执行命令 / 读文件 / 写文件 / 传文件"做成一条命令行，
    不需要任何 DSH 插件。底层就是系统 OpenSSH 客户端 + ~/.ssh/config 里的 Host。

    status  看主机、负载、内存、磁盘、关键服务            （只读）
    exec    执行任意 shell 命令，返回 stdout/stderr        （会改服务器）
    read    读文件末尾若干行，可按子串过滤                  （只读）
    put     用本地文件覆盖远端文件，自动留 .bak-时间戳      （会改服务器）
    get     从服务器下载文件到本机
    push    从本机上传文件到服务器
    ping    只测连通性

.EXAMPLE
    srv.ps1 status
    srv.ps1 exec "systemctl is-active nginx"
    srv.ps1 read /www/wwwlogs/www.miaoyuan.xyz.log -Lines 50
    srv.ps1 read /www/wwwlogs/www.miaoyuan.xyz.error.log -Grep 502
    srv.ps1 put /tmp/foo.conf -FromFile .\foo.conf -Mode 644
    srv.ps1 get /www/wwwlogs/www.miaoyuan.xyz.log -To .\site.log
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('status', 'exec', 'read', 'put', 'get', 'push', 'ping')]
    [string]$Action,

    [Parameter(Position = 1)]
    [string]$Target,

    [string[]]$Services = @('nginx', 'bt', 'mysqld', 'cron'),
    [int]$TimeoutMs = 60000,
    [int]$Lines = 100,
    [string]$Grep,
    [string]$FromFile,
    [string]$To,
    [string]$Mode,
    [string]$HostName = 'yuan',
    [int]$MaxChars = 20000
)

$ErrorActionPreference = 'Stop'
$script:Utf8 = New-Object System.Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $script:Utf8 } catch { }
$OutputEncoding = $script:Utf8

$script:SshOptions = @(
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=10'
)

function Get-ShellQuoted {
    param([string]$Value)
    "'" + ($Value -replace "'", "'\''") + "'"
}

# Windows 命令行参数转义（CRT 规则）：只在需要时加引号，并处理引号前的反斜杠。
function ConvertTo-Arg {
    param([string]$Value)
    if ($Value -eq '') { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }

    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    $bs = 0
    foreach ($ch in $Value.ToCharArray()) {
        if ($ch -eq '\') {
            $bs++
            continue
        }
        if ($ch -eq '"') {
            [void]$sb.Append('\' * ($bs * 2 + 1))
            [void]$sb.Append('"')
            $bs = 0
            continue
        }
        if ($bs -gt 0) { [void]$sb.Append('\' * $bs); $bs = 0 }
        [void]$sb.Append($ch)
    }
    if ($bs -gt 0) { [void]$sb.Append('\' * ($bs * 2)) }
    [void]$sb.Append('"')
    return $sb.ToString()
}

function New-SshArguments {
    param([string[]]$Extra)
    $all = @($script:SshOptions) + $Extra
    return (($all | ForEach-Object { ConvertTo-Arg $_ }) -join ' ')
}

function Invoke-Remote {
    param(
        [string]$Command,
        [int]$Timeout = 60000,
        [string]$StdinText = $null
    )

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'ssh'
    $psi.Arguments = New-SshArguments @($HostName, $Command)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    $psi.StandardOutputEncoding = $script:Utf8
    $psi.StandardErrorEncoding = $script:Utf8
    $psi.CreateNoWindow = $true

    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()

    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()

    try {
        $stdin = $p.StandardInput.BaseStream
        if ($null -ne $StdinText -and $StdinText.Length -gt 0) {
            $bytes = $script:Utf8.GetBytes($StdinText)
            $stdin.Write($bytes, 0, $bytes.Length)
            $stdin.Flush()
        }
        $stdin.Close()
    } catch { }

    $finished = $p.WaitForExit($Timeout)
    if (-not $finished) {
        try { $p.Kill() } catch { }
        try { [void]$p.WaitForExit(5000) } catch { }
        return [pscustomobject]@{
            TimedOut = $true
            ExitCode = 124
            Stdout   = ''
            Stderr   = "命令超时（${Timeout}ms）。耗时操作请把 -TimeoutMs 调大，或让远端命令自己加 timeout。"
        }
    }

    [void]$p.WaitForExit()
    return [pscustomobject]@{
        TimedOut = $false
        ExitCode = $p.ExitCode
        Stdout   = $outTask.Result
        Stderr   = $errTask.Result
    }
}

function Get-Clamped {
    param([string]$Text, [int]$Limit = 20000)
    if ($null -eq $Text) { $Text = '' }
    if ($Text.Length -le $Limit) { return @{ Text = $Text; Truncated = $false } }
    $head = [int][math]::Floor($Limit * 0.6)
    $tail = $Limit - $head
    $marker = "`n`n... [已截断，原文 $($Text.Length) 字符，省略 $($Text.Length - $Limit) 字符；需要完整内容请先用 grep/tail 过滤] ...`n`n"
    return @{ Text = $Text.Substring(0, $head) + $marker + $Text.Substring($Text.Length - $tail); Truncated = $true }
}

function Write-Result {
    param($Result, [switch]$TreatNoMatch)

    $out = Get-Clamped -Text $Result.Stdout -Limit $MaxChars
    $err = Get-Clamped -Text $Result.Stderr -Limit $MaxChars

    if ($Result.ExitCode -eq 1 -and -not $Result.Stdout -and -not $Result.Stderr -and $TreatNoMatch) {
        Write-Output '(没有匹配的行)'
        exit 0
    }

    if ($Result.Stdout) { Write-Output $out.Text.TrimEnd() }
    if ($Result.Stderr) {
        if ($Result.Stdout) { [Console]::Error.WriteLine('') }
        [Console]::Error.WriteLine('[stderr]')
        [Console]::Error.WriteLine($err.Text.TrimEnd())
    }
    if (-not $Result.Stdout -and -not $Result.Stderr) { Write-Output '(命令执行完成，无输出)' }
    if ($Result.ExitCode -ne 0) {
        [Console]::Error.WriteLine("[exit code: $($Result.ExitCode)]")
        exit $Result.ExitCode
    }
    exit 0
}

function Invoke-Scp {
    param([string]$Source, [string]$Destination)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'scp'
    $psi.Arguments = New-SshArguments @($Source, $Destination)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardError = $true
    $psi.StandardErrorEncoding = $script:Utf8
    $psi.CreateNoWindow = $true
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()
    $err = $p.StandardError.ReadToEnd()
    $p.WaitForExit()
    return [pscustomobject]@{ ExitCode = $p.ExitCode; Stderr = $err }
}

switch ($Action) {

    'ping' {
        $r = Invoke-Remote -Command 'hostname; uptime' -Timeout 15000
        Write-Result $r
    }

    'status' {
        $svc = ($Services | ForEach-Object {
                $q = Get-ShellQuoted $_
                "printf '%-12s ' $q; systemctl is-active $q 2>/dev/null || true"
            }) -join '; '

        $remoteScript = @(
            'echo "== 主机 =="'
            'hostname; uptime'
            'echo'
            'echo "== 内存 =="'
            'free -h | head -3'
            'echo'
            'echo "== 磁盘 =="'
            'df -hT -x tmpfs -x devtmpfs -x overlay | head -12'
            'echo'
            'echo "== 服务 =="'
            $svc
        ) -join '; '

        $r = Invoke-Remote -Command $remoteScript -Timeout $TimeoutMs
        Write-Result $r
    }

    'exec' {
        if ([string]::IsNullOrWhiteSpace($Target)) {
            [Console]::Error.WriteLine('exec 需要一个命令：srv.ps1 exec "systemctl status nginx"')
            exit 2
        }
        $r = Invoke-Remote -Command $Target -Timeout $TimeoutMs
        Write-Result $r
    }

    'read' {
        if ([string]::IsNullOrWhiteSpace($Target)) {
            [Console]::Error.WriteLine('read 需要一个远端绝对路径')
            exit 2
        }
        if (-not $Target.StartsWith('/')) {
            [Console]::Error.WriteLine('read 的路径必须是绝对路径（以 / 开头）')
            exit 2
        }

        $n = [math]::Max(1, [math]::Min(2000, $Lines))
        $q = Get-ShellQuoted $Target
        $cmd = "test -f $q || { echo __DSH_NOT_A_FILE__ >&2; exit 2; }; tail -n $n $q"
        if (-not [string]::IsNullOrEmpty($Grep)) {
            $cmd = "test -f $q || { echo __DSH_NOT_A_FILE__ >&2; exit 2; }; tail -n $n $q | grep -F -- $(Get-ShellQuoted $Grep)"
        }

        $r = Invoke-Remote -Command $cmd -Timeout $TimeoutMs
        if ($r.Stderr -match '__DSH_NOT_A_FILE__') {
            [Console]::Error.WriteLine("路径不是文件（可能是目录或不存在）：$Target")
            exit 2
        }
        Write-Result $r -TreatNoMatch
    }

    'put' {
        if ([string]::IsNullOrWhiteSpace($Target) -or -not $Target.StartsWith('/')) {
            [Console]::Error.WriteLine('put 需要一个远端绝对路径：srv.ps1 put /tmp/foo.conf -FromFile .\foo.conf')
            exit 2
        }
        if ([string]::IsNullOrWhiteSpace($FromFile)) {
            [Console]::Error.WriteLine('put 需要 -FromFile 指定本地文件')
            exit 2
        }
        if (-not (Test-Path -LiteralPath $FromFile -PathType Leaf)) {
            [Console]::Error.WriteLine("本地文件不存在：$FromFile")
            exit 2
        }

        $content = Get-Content -LiteralPath $FromFile -Raw -Encoding UTF8
        if ($null -eq $content) { $content = '' }
        if ($content.Length -gt 0 -and -not $content.EndsWith("`n")) { $content += "`n" }

        $q = Get-ShellQuoted $Target
        $chmod = if ($Mode -match '^[0-7]{3,4}$') { "chmod $Mode $q" } else { 'true' }
        $remoteScript = @(
            'set -e'
            "if [ -f $q ]; then cp -a $q $q.bak-`$(date +%Y%m%d-%H%M%S); fi"
            "cat > $q"
            $chmod
            "wc -c < $q"
        ) -join "`n"

        $r = Invoke-Remote -Command $remoteScript -Timeout $TimeoutMs -StdinText $content
        if ($r.ExitCode -ne 0) { Write-Result $r }

        $bytes = ($r.Stdout -split "`n" | Where-Object { $_ -match '^\d+$' } | Select-Object -First 1)
        Write-Output "已写入 $Target（$bytes 字节）"
        $ls = Invoke-Remote -Command "ls -1t $q.bak-* 2>/dev/null | head -1" -Timeout 15000
        if ($ls.Stdout.Trim()) { Write-Output "原文件已备份为 $($ls.Stdout.Trim())" }
        exit 0
    }

    'get' {
        if ([string]::IsNullOrWhiteSpace($Target) -or -not $Target.StartsWith('/')) {
            [Console]::Error.WriteLine('get 需要一个远端绝对路径')
            exit 2
        }
        $local = if ([string]::IsNullOrWhiteSpace($To)) { Split-Path -Leaf $Target } else { $To }
        $r = Invoke-Scp -Source "${HostName}:$Target" -Destination $local
        if ($r.ExitCode -ne 0) {
            [Console]::Error.WriteLine("下载失败：$($r.Stderr)")
            exit $r.ExitCode
        }
        Write-Output "已下载到 $((Resolve-Path -LiteralPath $local).Path)"
        exit 0
    }

    'push' {
        if ([string]::IsNullOrWhiteSpace($FromFile) -or -not (Test-Path -LiteralPath $FromFile -PathType Leaf)) {
            [Console]::Error.WriteLine('push 需要 -FromFile 指定本地文件')
            exit 2
        }
        if ([string]::IsNullOrWhiteSpace($Target) -or -not $Target.StartsWith('/')) {
            [Console]::Error.WriteLine('push 需要一个远端绝对路径')
            exit 2
        }
        $localPath = (Resolve-Path -LiteralPath $FromFile).Path
        $r = Invoke-Scp -Source $localPath -Destination "${HostName}:$Target"
        if ($r.ExitCode -ne 0) {
            [Console]::Error.WriteLine("上传失败：$($r.Stderr)")
            exit $r.ExitCode
        }
        Write-Output "已上传到 ${HostName}:$Target"
        exit 0
    }
}
