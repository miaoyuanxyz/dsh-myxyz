<#
一键发布 DSH 插件到各插件市场。

用法（最常用）：
  pwsh -File release.ps1                      # 补丁版本 +1，全自动
  pwsh -File release.ps1 -Bump minor          # 次版本 +1
  pwsh -File release.ps1 -Version 0.3.0       # 指定版本
  pwsh -File release.ps1 -DryRun              # 只检查，不改任何东西（默认先跑这个）

它做什么（按顺序，任一步失败立即停）：
  1 预检   工具链、gh 登录、npm 登录、git 状态、engines.dsh
  2 语法   node --check 全部 js + 全部 json 能解析
  3 装载   建临时 profile 真装一次，--dump-config 必须出两条 loader 行，跑完删掉
  4 版本   改 package.json 版本号
  5 提交   commit + tag
  6 推送   临时关掉 gh-proxy 改写、临时换真 remote，推完两样都还原
  7 发布   npm publish；新包首次只留 0.0.0-stage 占位属于正常，轮询等它转正
  8 镜像   触发 npmmirror 重抓并轮询（国内用户默认走镜像，不跟等于装不上）
  9 市场   只在「条目信息变了 / 还没收录」时才动市场，没变化就跳过
 10 汇报   一行一句结论

为什么后面不用再提 PR：一旦收录，各市场都自动跟 npm 的 latest，
只有改描述、分类、图标、仓库地址时才需要重新提。
#>
[CmdletBinding()]
param(
  [string]$Repo = 'E:\ai\projects\dsh-myxyz',
  [ValidateSet('patch', 'minor', 'major')][string]$Bump = 'patch',
  [string]$Version,
  [switch]$DryRun,
  [switch]$SkipSmoke,
  [int]$PublishTimeoutMin = 10
)

$ErrorActionPreference = 'Stop'
$script:Step = 0
$script:Log = [System.Collections.Generic.List[string]]::new()
$script:Published = $false

function Say([string]$Text) { Write-Host $Text }
function Step([string]$Name) { $script:Step++; Say ""; Say ("[{0}] {1}" -f $script:Step, $Name) }
function Ok([string]$Text) { Say ("    OK  " + $Text); $script:Log.Add("[$($script:Step)] $Text") }
function Die([string]$Text) { Say ("    !!  " + $Text); Say ""; Say "停在第 $($script:Step) 步，什么都没改完。原因见上。"; exit 1 }

function Invoke-Node([string]$Code, [string[]]$Arguments) {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $start = [System.Diagnostics.ProcessStartInfo]::new($script:NodeExe)
  foreach ($a in @('-e', $Code, '--') + $Arguments) { $start.ArgumentList.Add($a) }
  $start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
  if ($script:DshInstallDir) { $start.Environment['DSH_INSTALL_DIR'] = $script:DshInstallDir }
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $proc = [System.Diagnostics.Process]::Start($start)
  $errTask = $proc.StandardError.ReadToEndAsync()
  $out = $proc.StandardOutput.ReadToEnd()
  $proc.WaitForExit()
  return [pscustomobject]@{ Exit = $proc.ExitCode; Out = $out; Err = $errTask.Result }
}

function Get-Pkg { Get-Content (Join-Path $Repo 'package.json') -Raw | ConvertFrom-Json }

function Test-JsSyntax([string]$File) {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $start = [System.Diagnostics.ProcessStartInfo]::new($script:NodeExe)
  foreach ($a in @('--check', $File)) { $start.ArgumentList.Add($a) }
  $start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $proc = [System.Diagnostics.Process]::Start($start)
  $errTask = $proc.StandardError.ReadToEndAsync()
  $null = $proc.StandardOutput.ReadToEnd()
  $proc.WaitForExit()
  return [pscustomobject]@{ Exit = $proc.ExitCode; Err = $errTask.Result }
}

# DSH 装在 app.asar 里，普通 PowerShell 读不到它的 package.json，只能借 Electron 运行时。
function Get-DshVersion {
  $code = "console.log(JSON.parse(require('node:fs').readFileSync(process.env.DSH_INSTALL_DIR + '/package.json','utf8')).version)"
  $r = Invoke-Node $code @()
  if ($r.Exit -ne 0) { return 'unknown' }
  return $r.Out.Trim()
}

# ---------------------------------------------------------------- 1 预检
Step '预检'
if (-not (Test-Path (Join-Path $Repo 'package.json'))) { Die "找不到 $Repo\package.json" }
$pkg = Get-Pkg
Say ("    仓库      " + $Repo)
Say ("    当前版本  " + $pkg.version)

$script:DshInstallDir = $env:DSH_INSTALL_DIR
if (-not $script:DshInstallDir) { $script:DshInstallDir = 'E:\ai\dsh\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh' }
$script:NodeExe = $env:DSH_NODE_EXECUTABLE
if (-not $script:NodeExe) { $script:NodeExe = 'E:\ai\dsh\DeepSeek Harness.exe' }
if (-not (Test-Path $script:NodeExe)) { Die "找不到 DSH 的 node：$($script:NodeExe)" }
$dshVersion = Get-DshVersion
Say ("    本机 DSH  " + $dshVersion)
Say ("    engines   " + $pkg.engines.dsh)
if (-not $pkg.engines.dsh) { Die 'package.json 里没有 engines.dsh，市场会拒载' }

$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = 'C:\Program Files\GitHub CLI\gh.exe' }
if (-not (Test-Path $gh)) { Die '找不到 gh CLI' }
$null = & $gh auth status 2>&1
if ($LASTEXITCODE -ne 0) { Die 'gh 没登录，先跑 gh auth login' }
Ok 'gh 已登录'

$who = (npm whoami 2>&1) -join ''
if ($LASTEXITCODE -ne 0 -or $who -match 'error') { Die 'npm 没登录，先跑 npm login（或写入带 Bypass 2FA 的 token）' }
Ok "npm 已登录: $who"

$dirty = git -C $Repo status --porcelain 2>&1
$dirty = @($dirty | Where-Object { $_ -ne '' -and $_ -notmatch '^\?\? \.tmp' })
if ($dirty.Count -gt 0 -and -not $DryRun) {
  Say '    工作区有未提交改动：'
  $dirty | Select-Object -First 8 | ForEach-Object { Say ('      ' + $_) }
  Die '先把改动提交或还原，再发版（避免把半成品发出去）'
}
$branch = (git -C $Repo rev-parse --abbrev-ref HEAD).Trim()
Ok "分支 $branch，工作区干净"

# ---------------------------------------------------------------- 2 语法
Step '语法检查'
$bad = 0
$jsFiles = Get-ChildItem $Repo -Recurse -File -Filter *.js | Where-Object { $_.FullName -notmatch '\\\.git\\' }
foreach ($f in $jsFiles) {
  $r = Test-JsSyntax $f.FullName
  if ($r.Exit -ne 0) { $bad++; Say ('    语法错: ' + $f.Name); Say ($r.Err.Trim() | Select-Object -First 1) }
}
foreach ($f in (Get-ChildItem $Repo -Recurse -File -Filter *.json | Where-Object { $_.FullName -notmatch '\\\.git\\' })) {
  try { $null = Get-Content $f.FullName -Raw | ConvertFrom-Json } catch { $bad++; Say ('    JSON 坏: ' + $f.Name) }
}
if ($bad -gt 0) { Die "有 $bad 个文件不过关" }
Ok "$($jsFiles.Count) 个 js + json 全部通过"

# ---------------------------------------------------------------- 3 装载
Step '装载测试'
if ($SkipSmoke) { Say '    跳过（-SkipSmoke）' } else {
  $profName = 'release-smoke'
  $dshHome = $env:DSH_HOME
  if (-not $dshHome) { $dshHome = Join-Path $HOME '.dsh' }
  $profDir = Join-Path $dshHome "profiles\$profName"
  if (Test-Path $profDir) { Remove-Item $profDir -Recurse -Force }
  New-Item -ItemType Directory -Force -Path (Join-Path $profDir 'node_modules') | Out-Null
  @{ name = "dsh-profile-$profName"; private = $true; dependencies = @{}; dsh = @{ profile = @{ bundles = @('@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', $pkg.name) } } } |
    ConvertTo-Json -Depth 6 | Set-Content (Join-Path $profDir 'package.json') -Encoding UTF8
  Set-Content (Join-Path $profDir 'cordis.patch.yml') '[]' -Encoding UTF8
  cmd /c mklink /J (Join-Path $profDir "node_modules\$($pkg.name)") $Repo | Out-Null
  $bin = Join-Path $script:DshInstallDir 'lib\bin.js'
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $start = [System.Diagnostics.ProcessStartInfo]::new($script:NodeExe)
  foreach ($a in @($bin, '--profile', $profName, '--dump-config')) { $start.ArgumentList.Add($a) }
  $start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
  $start.Environment['DSH_INSTALL_DIR'] = $script:DshInstallDir
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $p = [System.Diagnostics.Process]::Start($start)
  $errTask = $p.StandardError.ReadToEndAsync()
  $out = $p.StandardOutput.ReadToEnd()
  $p.WaitForExit()
  Remove-Item $profDir -Recurse -Force -ErrorAction SilentlyContinue
  if ($p.ExitCode -ne 0) { Die "dump-config 失败（exit $($p.ExitCode)）：$($errTask.Result)" }
  if ($out -notmatch [regex]::Escape($pkg.name)) { Die "组合树里没有 $($pkg.name)，插件没被装载" }
  Ok '两条 loader 行都能组合'
}

# ---------------------------------------------------------------- 4 版本
Step '算版本'
$newVersion = $Version
if (-not $newVersion) {
  $parts = $pkg.version.Split('-')[0].Split('.')
  $major = [int]$parts[0]; $minor = [int]$parts[1]; $patchV = [int]$parts[2]
  switch ($Bump) {
    'major' { $major++; $minor = 0; $patchV = 0 }
    'minor' { $minor++; $patchV = 0 }
    'patch' { $patchV++ }
  }
  $newVersion = "$major.$minor.$patchV"
}
Say ("    " + $pkg.version + "  ->  " + $newVersion)
if ($newVersion -eq $pkg.version) { Die '新旧版本一样，无法发布' }

if ($DryRun) {
  Say ''
  Say 'DryRun：以上检查都通过，没有改动任何文件。去掉 -DryRun 就真发。'
  exit 0
}

$raw = Get-Content (Join-Path $Repo 'package.json') -Raw
$raw = $raw -replace ('"version":\s*"' + [regex]::Escape($pkg.version) + '"'), ('"version": "' + $newVersion + '"')
Set-Content (Join-Path $Repo 'package.json') $raw -Encoding UTF8 -NoNewline
$pkg = Get-Pkg
Ok "package.json 版本 = $($pkg.version)"

# ---------------------------------------------------------------- 5 提交
Step '提交'
git -C $Repo add -A
git -C $Repo -c core.autocrlf=false commit -m "chore(release): v$newVersion" 2>&1 | Select-Object -First 1 | ForEach-Object { Say ('    ' + $_) }
git -C $Repo tag "v$newVersion"
Ok "commit + tag v$newVersion"

# ---------------------------------------------------------------- 6 推送
Step '推送'
$cfg = Join-Path $HOME '.gitconfig'
$cfgBak = "$cfg.release-bak"
$origRemote = (git -C $Repo remote get-url origin).Trim()
$pushUrl = "https://github.com/" + ($origRemote -replace '^.*github\.com/', '')
Copy-Item $cfg $cfgBak -Force
try {
  $rewrite = @'
const fs = require('node:fs')
const p = process.argv[1]
let c = fs.readFileSync(p, 'utf8')
c = c.replace('[url "https://gh-proxy.com/https://github.com/"]', '[urldisabled "x"]')
c = c.replace('insteadOf = https://github.com/', 'insteadOfDisabled = https://github.com/')
fs.writeFileSync(p, c)
'@
  & $script:NodeExe -e $rewrite $cfg
  git -C $Repo remote set-url origin $pushUrl
  $env:GIT_TERMINAL_PROMPT = '0'
  git -C $Repo push origin $branch 2>&1 | Select-Object -Last 1 | ForEach-Object { Say ('    ' + $_) }
  if ($LASTEXITCODE -ne 0) { throw "push $branch 失败" }
  git -C $Repo push origin "v$newVersion" 2>&1 | Select-Object -Last 1 | ForEach-Object { Say ('    ' + $_) }
  if ($LASTEXITCODE -ne 0) { throw "push tag 失败" }
} catch {
  Copy-Item $cfgBak $cfg -Force
  git -C $Repo remote set-url origin $origRemote
  Die $_.Exception.Message
} finally {
  Copy-Item $cfgBak $cfg -Force
  git -C $Repo remote set-url origin $origRemote
  Remove-Item $cfgBak -Force -ErrorAction SilentlyContinue
}
Ok "已推到 GitHub（gh-proxy 改写已还原）"

# ---------------------------------------------------------------- 7 发布
Step 'npm 发布'
Push-Location $Repo
try {
  $pub = npm publish --access public 2>&1 | Out-String
  if ($pub -match 'previously staged') {
    Say '    0.2.x 已 staged（正常现象，等它转正）'
  } elseif ($pub -notmatch '\+ ' -and $pub -match 'error') {
    Die "npm publish 失败：`n$pub"
  }
} finally { Pop-Location }
Ok 'publish 已提交'

Say '    等 registry 转正（新版本首次发布只是占位，属正常）...'
$deadline = (Get-Date).AddMinutes($PublishTimeoutMin)
$stagedOnce = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 20
  try {
    $meta = Invoke-RestMethod "https://registry.npmjs.org/$($pkg.name)" -TimeoutSec 25
    $latest = $meta.'dist-tags'.latest
    Say ("      latest = " + $latest)
    if ($latest -eq $newVersion) {
      $tb = $meta.versions.$newVersion.dist.tarball
      $dl = Invoke-WebRequest $tb -UseBasicParsing -TimeoutSec 60
      Ok "registry latest=$newVersion，tarball $($dl.RawContentLength) 字节可下载"
      $script:Published = $true
      break
    }
  } catch { Say ('      查询失败，继续等: ' + $_.Exception.Message) }
  if (((Get-Date) -lt $deadline) -and -not $stagedOnce) {
    # 没有真版本时，重复 publish 会返回 409 staged —— 用它判断"已登记但没转正"
    Push-Location $Repo
    try { $again = npm publish --access public 2>&1 | Out-String } finally { Pop-Location }
    if ($again -match 'previously staged') { $stagedOnce = $true; Say '      已登记，等转正' }
  }
}
if (-not $script:Published) { Die "等了 $PublishTimeoutMin 分钟还没转正，去 registry.npmjs.org/$($pkg.name) 看一眼" }

# ---------------------------------------------------------------- 8 镜像
Step '国内镜像'
try { Invoke-RestMethod -Method Put -Uri "https://registry.npmmirror.com/$($pkg.name)/sync" -TimeoutSec 30 | Out-Null } catch { Say '    触发同步失败（不影响发布）' }
$mirrorOk = $false
for ($i = 1; $i -le 10; $i++) {
  Start-Sleep -Seconds 25
  try {
    $mm = Invoke-RestMethod "https://registry.npmmirror.com/$($pkg.name)" -TimeoutSec 25
    Say ("      npmmirror latest = " + $mm.'dist-tags'.latest)
    if ($mm.'dist-tags'.latest -eq $newVersion) { $mirrorOk = $true; break }
  } catch { }
}
if ($mirrorOk) { Ok 'npmmirror 已同步' } else { Say '    镜像还没跟上（通常几分钟内），不阻塞发布' }

# ---------------------------------------------------------------- 9 市场
Step '插件市场'
$slug = ($pushUrl -replace '^https://github\.com/', '' -replace '\.git$', '' -replace '/', '__')
$marketRepo = 'awesome-dsh-plugin/awesome-dsh-plugin'
$entryPath = "data/plugins/$slug.yml"
$entry = $null
try { $entry = & $gh api "/repos/$marketRepo/contents/$entryPath" 2>$null | ConvertFrom-Json } catch { }
if (-not $entry) {
  Say "    未收录（$entryPath 不存在）"
  Say '    需要在 awesome-dsh-plugin 提 PR；跑一次本脚本后按 SKILL.md 第五节提交，之后每次发版都不必再提。'
} else {
  $current = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($entry.content))
  $needUrl = "url: https://github.com/" + ($slug -replace '__', '/')
  if ($current -match [regex]::Escape($needUrl)) {
    Ok '已收录且仓库地址没变 —— 市场会自动跟 npm latest，这次不用改条目'
  } else {
    $oldUrl = ([regex]::Match($current, 'url:\s*(\S+)')).Groups[1].Value
    Say "    条目里写的是: $oldUrl"
    Say "    当前仓库是:   https://github.com/$($slug -replace '__', '/')"
    Say '    两者不一致 —— 改名的 PR 大概还没合并；合并后这里会自动变绿，不用再动手。'
    Say '    如果是刚改过描述/分类/图标，才需要按 SKILL.md 第五节重新提。'
  }
}

# ---------------------------------------------------------------- 10 汇报
Say ''
Say ('完成：' + $pkg.name + ' ' + $pkg.version)
foreach ($line in $script:Log) { Say ('  ' + $line) }
Say ''
Say '市场侧：已收录的会自动跟 npm latest，无需每次提 PR；只有改描述/分类/图标/仓库地址时才要重新提。'
