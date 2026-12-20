---
name: dsh-plugin-release
description: 发布/更新一个 DSH 插件到各插件市场。用户说「发版」「更新插件到市场」「跑一遍发布流程」「提 PR 到插件市场」时使用。覆盖：版本与 engines.dsh 校验 → 实测 → commit/tag/push（含 gh-proxy 改写与凭据处理）→ 向 awesome-dsh-plugin 提 PR → 向 dsh-plugin.org / dshopen.org 提申请 → dsh.so / dsh-plugin.com 的状态确认 → 回报清单。
---

# DSH 插件发版到市场

本流程固化自 2026-12-14 `dsh-myxyz` 0.2.0 的完整发布。每一步都有实测依据，顺序别改。

## 一条命令跑完（默认就用这个）

```powershell
pwsh -File E:\ai\dsh-local-kit\skills\dsh-plugin-release\scripts\release.ps1            # 补丁 +1，全自动
pwsh -File ...\release.ps1 -Bump minor        # 次版本 +1
pwsh -File ...\release.ps1 -Version 0.3.0     # 指定版本
pwsh -File ...\release.ps1 -DryRun            # 只体检，不动任何文件（犹豫时先跑这个）
```

它按顺序做十步，任一步失败立即停并说明原因：预检（工具链/gh/npm/git/engines）
→ 语法（全部 js + json）→ 装载（真建临时 profile 跑 `--dump-config`）
→ 版本 → 提交打 tag → 推送（自动处理 gh-proxy 改写）→ npm 发布（自动等转正）
→ npmmirror 同步 → 市场检查（只在需要时提示动市场）→ 汇报。

**2026-12-14 实测**：`dsh-myxyz` 0.2.1 → 0.2.2 全流程一次通过，
commit `aa5fe7d`、tag `v0.2.2`、npm latest 与 npmmirror 都转到 0.2.2。

**关键认知**：收录之后的日常发版**不需要碰市场**——各市场自动跟 npm `latest`。
只有改描述、分类、图标、仓库地址时才要重新提 PR（第五节）。

## 零、先认清三个约束（踩过才知道）

1. **本机 git 把 github.com 全部改写到 gh-proxy**：
   `git config --get-regexp 'url\..*insteadof'` 会看到
   `url.https://gh-proxy.com/https://github.com/.insteadOf https://github.com/`。
   直接 `git push` 必然报 `could not read Username for 'https://gh-proxy.com'`。
2. **gh-proxy 会 Cloudflare 拦人**（2026-12-14 实测 403 `Attention Required`），
   而且 clone 大仓库能卡十几分钟。**能用 GitHub REST API 就别 clone。**
3. **`gh` CLI 没登录**（`gh auth status` → not logged in）；GCM 里的 token 缺 `read:org`，
   `gh auth login --with-token` 会被拒。**全部改走 REST API + GCM，不依赖 gh。**

## 一、发版前校验（缺一不可）

```powershell
$repo = "E:\ai\projects\dsh-myxyz"   # 换成目标仓库
# 1) 版本与引擎范围：engines.dsh 必须覆盖本机 DSH 版本
(Get-Content "$repo\package.json" -Raw | ConvertFrom-Json).engines.dsh
# 本机版本（ASAR 内，按 locate-docs 的 electron runtime 方式读）
# 2) 全量语法检查
Get-ChildItem $repo -Recurse -File -Include *.js,*.json |
  Where-Object { $_.FullName -notmatch "\.git" } | ForEach-Object {
    if ($_.Extension -eq '.js') { node --check $_.FullName } else { Get-Content $_.FullName -Raw | ConvertFrom-Json | Out-Null }
  }
```

**实测装载**（隔离 profile，别污染 desktop）：

```powershell
$prof = "C:\Users\Administrator\.dsh\profiles\release-test"
New-Item -ItemType Directory -Force -Path "$prof\node_modules" | Out-Null
# package.json: bundles = @('@deepseek-ai/dsh-base','@deepseek-ai/dsh-headless','<包名>')
cmd /c mklink /J "$prof\node_modules\<包名>" "<repo>"
# 用 Electron runtime 跑 --dump-config（GUI 进程用 & 不等待，必须用 ProcessStartInfo 重定向）
```

判据：exit 0；两条 loader 行都出现在组合树里；无 `incompatible-version`。
跑完 **删掉测试 profile**。

## 二、提交与推送（含 insteadOf 绕行）

```powershell
$cfg = "C:\Users\Administrator\.gitconfig"; $bak = "E:\ai\.tmp\.gitconfig.bak"
Copy-Item $cfg $bak -Force
# 用 node 改写，别用 PowerShell 正则替换（PS 会吃到空值异常）
node -e "const fs=require('fs');const p=process.argv[1];let c=fs.readFileSync(p,'utf8');c=c.replace('[url \`"https://gh-proxy.com/https://github.com/\`"]','[urldisabled \`"x\`"]').replace('insteadOf = https://github.com/','insteadOfDisabled = https://github.com/');fs.writeFileSync(p,c);" $cfg
$env:GIT_TERMINAL_PROMPT='0'
git -C $repo push origin main
git -C $repo push origin v<版本>
Copy-Item $bak $cfg -Force          # ← 必须恢复，否则以后所有 GitHub 操作都走不了
```

认证交给 GCM，**不要自己抠 token 拼 askpass**（那是上一轮绕远路的根源）。
需要 token 时只读一次、不落盘、不打印：

```powershell
$token = (("protocol=https`nhost=github.com`n`n" | git credential fill 2>$null) -split "`n" |
  Where-Object { $_ -match '^password=' }) -replace '^password=', ''
```

## 三、市场清单（2026-12-14 实测规模与机制）

| 市场 | 规模 | 收录机制 | 自动刷新 | 需要你做什么 |
|---|---|---|---|---|
| dsh-plugin.com | 39,111 包 | GitHub 扫描 + manifest 校验 | 每 2 小时 | 只需 `dsh-plugin` topic + 合法 `dsh.bundle` |
| dsh.so | 35,841 | GitHub/npm 聚合 + 静态扫描 → 网页表单提交 | 每日 | 网页表单（要浏览器跑它的扫描器） |
| dsh-plugin.org | 29,703 | topic 自动扫描，**README 必须有授权声明** | 每日 | README 授权行 + 提 issue |
| awesome-dsh-plugin → dshmarket | 15,568 | **人工 PR**，改 `data/plugins/<owner>__<repo>.yml` | 合并后生成 | 提 PR |
| dsh-plugin-hub (dshplugin) | 7,000+ npm | 同 dsh-plugin.org | 每日 | 同上 |
| dshopen.org | 1,682 | 人工审核 issue，要 npm 或固定 40 位 SHA | 6 小时构建 | 提 issue |
| dsh-plugin.shop | — | 未核实 | — | 未处理 |

**结论：发 npm 是最大的杠杆。** 绝大多数市场的「应用内一键安装」只认 npm 包；
纯 GitHub 源只在网页目录里可见。

## 三点五、npm 发布（2026-12-14 首次实测，坑最密的一段）

**前置**：`npm whoami` 必须通。账号开了 2FA 时，网页登录拿到的 token **发不了包**，
会 403：`Two-factor authentication or granular access token with bypass 2fa enabled is required`。
正解是让用户生成 **Granular Access Token 并勾选 Bypass 2FA**，写进 `~/.npmrc`：

```
//registry.npmjs.org/:_authToken=npm_xxx
```

**发布**：`npm publish --access public`。

**新包名的两个必踩坑**（`dsh-myxyz` 实测）：

1. **第一次 publish 只留下 `0.0.0-stage` 占位**。此时 `registry.npmjs.org/<name>` 的
   `dist-tags.latest` 是 `0.0.0-stage`，真版本看不见。再发同一版本会得到
   `409 Cannot publish over previously staged version`——**这不是失败**，只是还在处理。
   实测约 2 分钟后 `versions` 里出现真版本、`latest` 切过去。**耐心轮询，别改版本号重发。**
2. **npmmirror 会长期把占位包当 latest**（实测 5 分钟仍是 `0.0.0-stage`）。
   触发重抓：`Invoke-RestMethod -Method Put -Uri https://registry.npmmirror.com/<name>/sync`，
   然后继续轮询；国内用户默认走镜像，这一项没跟上就等于「装不上」。

**验收要用装一遍证，不要只看 `+ name@version`**：

```powershell
# 1) 原站 tarball 真能下
$m = Invoke-RestMethod 'https://registry.npmjs.org/<name>'
Invoke-WebRequest $m.versions.'<版本>'.dist.tarball -UseBasicParsing   # 期望 200 + 字节数
# 2) 干净 profile 里装 + 组合
dsh plugin --profile <临时profile> add <name>@<版本> --registry=https://registry.npmjs.org/
dsh --profile <临时profile> --dump-config      # 期望 exit 0、loader 行齐全
# 3) 装完删临时 profile
```

**pnpm 不在 PATH 上时 `dsh plugin add` 直接失败**（`'pnpm' 不是内部或外部命令`）。
DSH 自带的 pnpm 是 `.mjs`，要造个 shim 挂 PATH：

```
@echo off
"<runtime>\node\bin\node.exe" "<runtime>\pnpm\bin\pnpm.mjs" %*
```

（stdout 开头会打印这个 shim 的 `@echo off` 不影响结果，属正常噪声。）

**pnpm 11 的 24 小时规则**：新发布不足 24h 的版本，裸 `add <包名>` 可能解析不到；
显式写版本号可装（pnpm 会把它记进 `minimumReleaseAgeExclude`）。给用户的安装命令
因此要提到：**包刚发布的一天内，介意的话就带版本号装**。发第二条版本后这条自然消失。

## 四、awesome-dsh-plugin PR（纯 API，不 clone）

```powershell
$h = @{ Authorization = "Bearer $token"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
$up = (Invoke-RestMethod -Uri 'https://api.github.com/repos/awesome-dsh-plugin/awesome-dsh-plugin/git/ref/heads/main' -Headers $h).object.sha
# fork 已存在也能用：fork 与上游共享对象库，可在上游最新 sha 上直接开分支
Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/<me>/awesome-dsh-plugin/git/refs" -Headers $h `
  -Body (@{ ref = 'refs/heads/update-<plugin>-<ver>'; sha = $up } | ConvertTo-Json) -ContentType 'application/json'
# 取当前条目 sha → PUT 改文件（只改自己那一条）
$cur = Invoke-RestMethod -Uri "https://api.github.com/repos/awesome-dsh-plugin/awesome-dsh-plugin/contents/data/plugins/<owner>__<repo>.yml" -Headers $h
# ... PUT 到 <me>/awesome-dsh-plugin，branch=<新分支>，sha=$cur.sha ...
# 开 PR
Invoke-RestMethod -Method Post -Uri 'https://api.github.com/repos/awesome-dsh-plugin/awesome-dsh-plugin/pulls' -Headers $h `
  -Body (@{ title='...'; head='<me>:update-<plugin>-<ver>'; base='main'; body='...' } | ConvertTo-Json) -ContentType 'application/json'
```

**PR 红线**（贡献指南明确）：一个 PR 最多 3 条；**只改自己那条**；README 由脚本生成，
不要手改；描述必须能被源码核对（写了「8 个技能」就得真有 8 个目录）。
条目的安全说明（例如「HTTP 路由没有 DSH 访问检查」）是维护者加的，**不要删**。

## 五、dsh-plugin.org 与 dshopen.org 申请

**dsh-plugin.org 前置**：README（中英两份）必须有这句，否则扫描不收录：

```md
## Listing authorization
This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
```

然后到 `dshplugin/dsh-plugin-hub` 开 issue，标题 `[Plugin submission] <owner>/<repo> — <一句话>`，
正文按它的模板：Repository / Listing statement / One-line value / Category / Install command /
Compatibility / License / Screenshots / Notes / Pre-submission checklist。

**dshopen.org**：到 `polang233/dsh-plugin-index` 开 issue，标题前缀 `[plugin-add] `，
写清：插件地址（能发 npm 就写包名，否则写仓库 + **完整 40 位 commit SHA**）、一句话说明、补充信息。
它的审核会盯这几条，提交前自查：
- webServer 路由是否用 `connection.requestRejection(req)` 准入（**本机 0.3.0-rc.1 实际叫
  `ctx.connection.admit(request)`，返回 `{peer}` 或 `{rejection:401|403|503}`**；
  只查回环地址/Host 会被点名）
- 不要 `Access-Control-Allow-Origin: *`；写文件限制在插件目录内；带令牌的请求限制域名
- 缺 `license` 或 `repository` 字段会被退回

如果暂时没做准入改造，就在 issue 里**如实写明**并说明计划，别假装合规。

## 六、收尾回报

给用户的清单必须区分三种状态：
1. **已提交**：PR/issue 编号 + 链接
2. **等自动扫描**：topic 已满足、README 已补，下次刷新进（24h 内回头看一次）
3. **要你本人动手**：npm 登录（`npm login`，我拿不到账号口令）、dsh.so 的网页表单
   （要在浏览器里跑它的扫描器）

## 六点五、GitHub 改名后要改哪些地方（2026-12-14 实测 miaoyuan666 → miaoyuanxyz）

旧地址**会重定向**，所以不改也能跑——但市场是靠文件名和 URL 做匹配的，不改就会出真问题。

| 位置 | 怎么改 | 不改的后果 |
|---|---|---|
| `package.json` 的 `repository` / `bugs` / `homepage` | 换用户名 | npm 包指向旧地址，只能靠重定向活着 |
| `market-entry.yml` / `LICENSE` / `PUBLISHING.md` 等硬编码 URL | 全局替换旧名 | 文档里的链接过期 |
| 插件市场条目文件名 `data/plugins/<owner>__<repo>.yml` | **必须改成新 slug** | CI 校验「文件名 = url 的 slug」直接红叉 |
| 条目里的 `url` / `name` / `icon` | 换用户名 | 同上 |
| git remote | `git remote set-url` | 能推但绕远路 |
| npm 已发布版本的元数据 | **改不了**，只能发新版本 | 旧包的 `repository` 永远指向旧地址 |

**改名 PR 的正确形态**：同一个 PR 里 **删旧文件 + 加新文件**。只加不删，
列表里就会出现同一个仓库的两条条目。

**推不动的排查顺序**（这次踩了）：

1. remote 若写成 `https://gh-proxy.com/https://github.com/...`，`gh` 的凭据只认
   `github.com`，会报 `Invalid username or token`；
2. 所以推送时把 remote 临时设成 `https://github.com/<owner>/<repo>.git`，
   并临时关掉 `insteadOf` 改写（见第二节），推完两样都恢复。

## 七、坑（都踩过）

- **PowerShell 双引号 here-string 里的反引号会被当转义符**，整段脚本报废。
  带 markdown 代码段的正文一律用 `@'...'@`（单引号，纯字面量）。
- GitHub API 建 issue 时 body 里 `: ` 等不影响；但**插件市场 yml 里的描述含 `: ` 必须加引号**。
- `--depth 1` clone 大仓库经 gh-proxy 也可能 10 分钟不返回 → 优先 API。
- fork 过期（落后上游几天）时 `merge-upstream` 会 409；别修 fork，
  直接在**上游最新 sha** 上开分支（fork 共享对象库，API 能成功）。
- 删除 fork 需要 `delete_repo` scope，GCM 里的 token 没有 → 不要走这条路。
- `npm whoami` 报 `ENEEDAUTH` = 没登录；npm 包名是新的时，`npm publish` 返回成功那一刻
  未必可装，必须核对 `registry.npmjs.org/<name>` 的 `dist-tags.latest` 和 `dist.tarball` 能下。
- 市场条目的 `latest/download/` 形式带版本文件名会 404，要么去版本号，要么钉 tag。
