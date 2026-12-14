---
name: qinglong-script-flow
description: 青龙面板脚本接入全流程。用户发来 .py/.js 脚本、说「0」「测试」「开始测试」，或要求把某个 App/网页/小程序脚本挂到青龙时使用：扫描 E:\Tools 找未处理脚本 → 先算收益与活动周期（短期且低收益直接放弃清理）→ 按「网页 / 微信小程序 / 安卓 App」三条通道取凭据 → 部署到青龙建任务试跑 → 读日志修到绿 → 成功归档到 E:\Work\服务器\青龙脚本 并删掉原文件，失败原地删除并清空青龙残留。
---

# 青龙脚本接入工作流

> **本文是这条流程的唯一来源。** 工作区 `青龙面板自动化-工作约定.md` 只放环境事实、任务台账和决策记录，
> 流程细节一律以本文为准（那边重复的小节已改成指针）。改流程只改本文和 `reference/`，不要两处都写。

本机固定环境（实测值，别猜）：

| 项 | 值 |
|---|---|
| 脚本来源目录 | `E:\Tools\`（用户把脚本扔这里，也是要清理干净的地方） |
| 成功归档目录 | `E:\Work\服务器\青龙脚本\` |
| 已处理台账 | `E:\Work\服务器\青龙脚本\_已处理.json` |
| 青龙容器 | `qinglong_yma5-qinglong_YMa5-1`，宿主数据目录 `/www/dk_project/dk_app/qinglong/qinglong_YMa5/data` |
| 容器内脚本目录 | `/ql/data/scripts/`，日志 `/ql/data/log/<任务名>/` |
| 服务器操作 | `server-ssh` skill 的 `scripts/srv.ps1`（`ssh yuan`） |
| 模拟器 | 雷电 14，`E:\leidian\LDPlayer14\adb.exe`，设备 `emulator-5554` |
| 小程序取码 | YYB-Go-Enhanced，容器 `yyb-go`，`http://yyb-go:8000`（青龙同网） |

---

## 触发

用户说「0」/「测试」/「开始测试」/ 直接甩一个脚本文件 → 立刻按下面顺序执行，**不要反问要不要开始**。

## 第 0 步：判重（有没有新脚本）

```powershell
pwsh -File "E:\ai\dsh-local-kit\skills\qinglong-script-flow\scripts\scan_new.ps1"
```

- 输出 `NO-NEW-SCRIPT` → 告诉用户「`E:\Tools` 没有新脚本」，结束。
- 有多个新脚本 → 按修改时间从新到旧，先做最新的一个（用户通常只发了一个）。
- 台账里没有但实际处理过的，用文件 MD5 判重；处理完必须写台账（见第 7 步）。

## 第 1 步：定性闸门（先算钱，再动手）

读脚本头部注释 + `main()` + 请求域名，回答三个问题：

1. **平台类型**：网页/H5、微信小程序、安卓 App（判据见第 2 步表格）
2. **活动周期**：长期日常任务，还是短期活动（有截止日期的，把剩余天数算出来）
3. **收益**：每天/每期拿到多少积分/金币/券，按脚本注释或兑换页面的汇率折算成人民币

**必须先给用户讲清三件事**（硬性要求，不许跳）：

| 要讲的 | 内容 |
|---|---|
| 1. 去哪注册 | App 名 / 应用商店搜索词 / 官网或小程序名 / 注册入口在哪 |
| 2. 每天能拿什么 | 具体数值 + 折算人民币 |
| 3. 收益怎么出 | 兑换路径、提现门槛、到账方式（支付宝/微信/话费）、有无库存限制 |

然后按闸门判定：

| 情况 | 动作 |
|---|---|
| 剩余活动期 < 30 天 **且** 总收益 < 10 元 | **短期低收益 → 直接跳第 6 步「放弃收尾」**，不部署 |
| 收益 < 0.2 元/天 | 默认也建议放弃，明确告诉用户「不值得挂」 |
| 需要实名、人脸、邀请码才能注册 | 先告知，让用户决定；能绕过的按第 2 步处理 |
| 收益正常、能长期跑 | 进入第 2 步接入 |

> 收益算不出来时（活动页要登录才能看），先走凭据通道登录，再回来补这步；不要凭注释里的宣传数字下结论。

## 第 2 步：按平台选通道（三条，别混）

| 类型 | 识别特征 | 取凭据方式 | 用户要做什么 |
|---|---|---|---|
| **网页 / H5** | 脚本里是 `https://` 域名 + requests/axios 打接口、需要 cookie/token/password | `cdp_cookie.py` 读调试 Chrome 的 Cookie，或直接账号密码登录 | 提供账号密码 / 在浏览器里登录一次 |
| **微信小程序** | 出现 `wx.login`、`code`、`phoneCode`、小程序 appid（`wx` 开头）、`/auth/wxmini/login` | YYB 协议服务取 `code` + `phoneCode` | 什么都不用做（WeChat 已登录 YYB，扫码一次约 25~30 天有效） |
| **安卓 App** | 有 `.apk`、包名（`com.xxx`）、`android_id`、共享存储路径、Frida/root | 雷电模拟器：先读 `/data/data/<包>/shared_prefs/` 找明文 token，再考虑抓包 | **下载安装 App 并登录**，然后告诉我 |

### 2.1 网页 / H5
1. 先看脚本要不要 cookie：要 → 让用户在调试 Chrome（9222）里登录目标站点，然后
   `python E:\Work\服务器\cdp_cookie.py <域名>` 取出 cookie
2. 要账号密码 → 直接问用户要，写进青龙环境变量
3. 详细手法见 `reference/web-cookie.md`

### 2.2 微信小程序（YYB）
1. 从脚本里找 appid 和接口（如 `jirong.zhixuanbao.cn`）
2. 确认 YYB 里已有可用微信登录态（控制台 `http://192.168.3.23:8000/`，失效就扫码）
3. 用 `POST /wxapp/getCode` + `POST /wxapp/getPhoneNumber` 取双码，再换目标平台的 token
4. 脚本只认 `user-token`/cookie、又没账号密码登录时：用 `wx_bridge.py` 桥接（见 `reference/yb-miniprogram.md`「无 token 自动登录」），jsCode 直接调平台 login 接口换 token，**不用抓包**
5. 青龙环境变量：`YYB_SERVER=http://yyb-go:8000`、`YYB_PROTOCOL_TOKEN=...`、`YYB_REFS=<账号ID>`
6. 详细接口与坑见 `reference/yb-miniprogram.md`

### 2.3 安卓 App（雷电模拟器）
1. **先问用户要装哪个 App**（给出包名/应用名/下载渠道），让用户下载安装并登录
2. 登录后**第一步先读本地存储**，不要一上来抓包：
   `adb shell su -c "ls /data/data/<包名>/shared_prefs/"` → `cat` 里面的 `token*`、`login*`、`*user*`
3. 读不到再上 Frida / 抓包（证书固定会卡死，参考快手教训）
4. 详细命令见 `reference/ldplayer.md`

## 第 3 步：部署到青龙（标准五步）

```powershell
$s = "E:\ai\dsh-local-kit\skills\server-ssh\scripts\srv.ps1"

# 1) 上传（自动留 .bak）
& $s put "/www/dk_project/dk_app/qinglong/qinglong_YMa5/data/scripts/<脚本名>" -FromFile .\<本地文件> -Mode 644

# 2) 装依赖（容器内）
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 pip3 install <包>"

# 3) 写环境变量
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 python3 /ql/data/scripts/_setenv.py <NAME> '<value>' '<备注>'"

# 4) 建定时任务（任务名用短 ASCII，脚本名可用中文）
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 python3 /ql/data/scripts/_qlctl.py create <任务名> 'task <脚本名>' '<cron>'"

# 5) 触发试跑（换成返回的 id）
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 python3 /ql/data/scripts/_qlctl.py run <id>"
```

细节（容器名、日志路径、环境变量表、任务命名、时区）见 `reference/qinglong.md`。

**定时默认错峰，但别抄死时间表**：建任务前先列现有任务的定时（`_qlctl.py` 查或看面板），
取最近的一个空档，避免和已有任务同一分钟。现有时间表会变，以 `经验库.md` 末尾「当前青龙任务」为准。

## 第 4 步：读日志、修到绿（有修复预算，不许无限试）

日志在 `/ql/data/log/<任务名>/<时间戳>.log`（目录名是**任务名**，不是脚本名）。

```powershell
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 ls -t /ql/data/log/<任务名>/"
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 tail -40 '/ql/data/log/<任务名>/<最新>.log'"
```

- 末尾 `## 完成 ✅` 才算跑完；`## 失败 ❌(退出码 1)` 按 traceback 定位。
- 改脚本流程：**本地改 → `python -m py_compile` 过一遍 → 上传 → 字节/MD5 比对 → 复跑**。
  上传后 MD5 可能因尾部换行不一致，用逐字节前缀比对确认内容一致即可。
- 复杂逻辑一律写成独立 `.py` 探针上传后 `docker exec python3 <探针>`，**不要**在 `ssh` 里套多层引号。

### 修复预算（硬规则，防止一个脚本耗掉整场对话）

| 轮次 | 动作 |
|---|---|
| 第 1 轮 | 按 traceback 首行定位，改一处，复跑 |
| 第 2 轮 | 同一错误再出现 → 换思路（打印接口原始 JSON / 降级到探针单独验证），复跑 |
| 第 3 轮 | 最后一轮；仍红就**停手**，转第 5 步判 `rejected`，note 写清最后一处失败点 |

- 累计超过 **约 30 分钟** 或 **3 轮修改**仍不绿 → 停止重试。
- **同一错误码连续出现两次**（3006/10007/10014 这类确定性失败）→ 不再重试，直接判 `rejected`，
  把错误码和「需要什么人工手续」写进 note，让用户决定要不要补手续。
- 每轮只记一句话「改了什么、结果」，最终汇报里带上，不要写过程流水账。

### 常见错误码速查

| 现象 | 含义 / 处理 |
|---|---|
| `3002 手机号或密码有误` | 密码错，或该号未注册该平台账号 |
| `3006` + `verifyCode` | 新设备风控，需要一次短信/滑块设备授权（电信系见 reference） |
| `0007` | 会话失效，重新登录换 ticket/token |
| `10007` | 同 IP 高频频控，停止本轮、加间隔或上代理 |
| `10014 次数已用完` | 免费额度没发放或被用完，先找发放接口 |
| 脚本算出的次数恒为 0 | 额度字段找错，打印接口原始 JSON 再改 |

## 第 5 步：判定（只出一个判定词）

把第 4 步的日志 + 资产复查结果对照下表，**只输出一个判定词**：

| 判定词 | 条件（必须全部满足） |
|---|---|
| `VERDICT: adopted` | ① 日志末尾 `## 完成 ✅` ② 日志里有真实收益数字（积分/金币/券有变化） ③ 资产接口复查一致 |
| `VERDICT: rejected` | 任一条件不满足，或触到第 4 步的修复预算 |

- 判定词放在最终汇报的**第一行**，方便下次判重和台账核对，例如 `VERDICT: adopted · kgfb · 0.3 元/天`。
- 只满足 ① 不满足 ② → `rejected`（「跑通但没收益」也是一次失败），不要含糊成「部分成功」。

## 第 6 步：收尾（按判定词走对应栏，不问用户）

第 5 步判 `adopted` 就走「能用」，判 `rejected` 就走「不能用 / 判定放弃」，不许跳栏、不许模棱两可。

### ✅ 能用

1. 最终版脚本复制到 `E:\Work\服务器\青龙脚本\<原始文件名>`
2. 服务器 `/ql/data/scripts/` 保留运行副本
3. **删除 `E:\Tools\` 里的原文件**（是移动，不是复制）
4. 检查定时是否与其他任务错开
5. 写台账
6. 汇报：收益数字、提现方式、下次注意什么

### ❌ 不能用 / 判定放弃

1. **原地删除** `E:\Tools\` 里的原文件（不归档）
2. 删青龙任务：`python3 /ql/data/scripts/_ql_crondel.py <任务名或id>`
3. 删环境变量：`python3 /ql/data/scripts/_ql_envdel.py <NAME>`
4. 删服务器脚本副本：`& $s exec "docker exec ... rm -f '/ql/data/scripts/<脚本名>'"`
5. 删调试探针：只删**本次新建**的临时探针。容器里 `_qlctl.py`、`_setenv.py`、`_ql_envdel.py`、
   `_ql_crondel.py`、`_ql_update.py` 是常驻运维脚本，**任何情况下都不删**
6. 写台账（标记放弃原因）
7. 汇报一句结论 + 原因

**核心原则：`E:\Tools\` 结束时必须是干净的，失败也不留垃圾。**

### 收尾自检（6 条，逐条核对完再汇报）

- [ ] `E:\Tools\` 里本次那个文件已不在（成功=已移到归档目录，失败=已删除）
- [ ] 服务器 `/ql/data/scripts/` 无本次残留（`rejected` 必须清干净；`adopted` 只保留运行副本）
- [ ] 青龙里本次建的任务/环境变量已按判定词处理（`rejected` 全删）
- [ ] 定时已错峰，不与现有任务同一分钟
- [ ] 台账已追加一条，`file/md5/verdict/task/note` 五项齐全且与实际一致
- [ ] 汇报第一行是判定词，正文 ≤ 5 行（结论 + 数字 + 下一步）

## 第 7 步：写台账

`E:\Work\服务器\青龙脚本\_已处理.json`，数组，每项**固定七个字段，`note` ≤ 60 字**：

```json
{
  "file": "E:\\Tools\\xxx.py",
  "md5": "计算值",
  "ts": "2026-11-29 00:10",
  "platform": "web|wxapp|app",
  "verdict": "adopted|rejected",
  "task": "青龙任务名或 null",
  "note": "0.3 元/天，提现 10 元起；或：3006 卡新设备，需人工过一次滑块"
}
```

- `note` 只放**下次判重/复盘要用的**结论（收益、放弃原因、遗留手续），不写过程。
- 用 `scripts/ledger_add.ps1` 追加，自动算 MD5，避免手写格式漂移。

## 第 8 步：复盘与自更新（每个脚本收尾后必做，30 秒）

收尾动作做完后（无论 adopted 还是 rejected），立刻自问一句：

> **这次有没有卡住、绕路、或遇到没见过的情况？**

| 判断 | 动作 |
|---|---|
| 有 → 新错误码、新固定手续、命令写错、路径/容器变了、某步骤每次都得手动绕 | ① 往 `reference/lessons.md` 追加一条（按里面给的格式）；② 能复用的修法**当场回写**到 `SKILL.md` 对应小节或相应 `reference/*.md`；③ 在 lessons 的「变更日志」加一行 |
| 没有 → 全程顺畅、没遇到新东西 | **什么都不写、什么都不改**。不要为了记录而记录，不要把文件越改越臃肿 |

约束：

1. 只改「这次真实踩到」的东西，不预判、不扩张；小步改，改完回读确认没破坏别的节。
2. `SKILL.md` 控制在 ~300 行内，细节往 `reference/` 放。
3. 改 `.ps1` 后必须确认是 **UTF-8 带 BOM**（PS 5.1 否则中文乱码）。
4. 经验库是给未来的自己看的：写「卡在哪 / 原因 / 怎么解决 / 回写到哪」，不写流水账。
5. 如果同一类问题第二次出现，说明上次改得不够 → 这次必须改到「下次不用想」。

## 红线

1. **不用宝塔计划任务接口执行命令**（宝塔 13.x `AddCrontab` 会把 `None None` 写进 root crontab，坑死全部定时任务）。
2. **不改真机 `global http_proxy`**；任何 `settings put` 后必须回读三个键。
3. **删 `/ql/data` 前先备份**，改 sqlite 前先 `cp`。
4. **用户从未注册过平台** → 每次都要先给注册步骤，再谈配置。
5. 收益说不清的脚本不要部署；短期低收益不接入。
6. 报告要短：结论 + 数字 + 下一步，不写长篇过程。
7. **修不动就停**：触到第 4 步修复预算（3 轮 / 约 30 分钟 / 同一错误码连续两次）必须停手判 `rejected`，
   不许无限重试、不许把「再试一次」当方案。

## 参考文件

- `reference/qinglong.md` — 青龙容器、路径、五个运维脚本、任务/日志规则
- `reference/yb-miniprogram.md` — YYB 小程序取码全流程
- `reference/ldplayer.md` — 雷电模拟器控制（adb / uiautomator2 / Frida / 证书）
- `reference/web-cookie.md` — 调试 Chrome + CDP 取 Cookie
- `reference/lessons.md` — 经验库（第 8 步自动追加；踩过的坑先看这里）
- `scripts/scan_new.ps1` — 扫 `E:\Tools` 对比台账找新脚本
- `scripts/ledger_add.ps1` — 处理完追加一条台账记录（自动算 MD5）

```powershell
pwsh -File "...\scripts\ledger_add.ps1" -File "E:\Tools\x.py" -Platform web -Verdict adopted -Task dtai -Note "0.2 元/天"
```