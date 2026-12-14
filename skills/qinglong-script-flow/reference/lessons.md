# 工作流经验库（每次项目收尾自动追加）

**用途**：每次完整处理完一个脚本后，如果过程中遇到**新情况 / 卡住 / 绕路**，就在这里记一条，
并把可复用的修法直接补进 `SKILL.md` 或对应 reference。
流程很顺、没遇到新情况 → **什么都不写**（不要为了记录而记录）。

## 记录格式

```
## YYYY-MM-DD <脚本名>（adopted|rejected）
- 卡在哪：
- 原因：
- 怎么解决：
- 已回写到：SKILL.md 第 X 节 / reference/xxx.md（或「仅记录，不必改流程」）
```

## 什么算「值得记 + 值得改流程」

| 情况 | 动作 |
|---|---|
| 出现新的错误码 / 风控类型 | 记一条 + 补进 SKILL.md「常见错误码速查」 |
| 某步骤每次都手动绕（命令写错、引号打架、路径变） | 记一条 + 把正确命令写进 SKILL.md / reference |
| 某平台多了一道固定手续（授权、实名、绑定） | 记一条 + 写进对应平台通道那一节 |
| 工具/路径/容器名变了 | 记一条 + 改 SKILL.md 头部环境表 |
| 只是这次脚本自身 bug | 只记「脚本 bug」，不改流程 |
| 一切顺利 | 不写 |

## 编辑规则

1. 小步改，别重写整个文件；改完读一遍确认没破坏其他小节。
2. `SKILL.md` 控制在 ~300 行内；细节往 `reference/` 放。
3. 改 `.ps1` 后必须确认是 **UTF-8 带 BOM**（否则 PS 5.1 中文乱码）。
4. 改完在下面「变更日志」追加一行。

---

# 已沉淀经验

## 2026-11-29 电信 AI 奇遇（挂起观察）
- 卡在哪：登录返回 `3006`（新设备风控），脚本没有处理二次验证的逻辑。
- 原因：天翼账号在陌生设备登录要求短信/滑块授权，脚本只做了密码登录。
- 怎么解决：
  1. 用开源工具 `margrop/telecom-phone-device-id-tools` 走一次官方设备授权（滑块 + 短信），
     其 `deviceUid = md5("CT_IOS_11_" + 手机号)` 是确定值，可提前算好；
  2. 授权后密码登录带 `androidId=deviceUid` 直接返回 `0000`，把 `loginSuccessResult`
     写进脚本的 `.telecom_ai119/telecom_cache.json`，之后走缓存换 Ticket；
  3. 打开 **滑块验证必须人工拖一次**，自动化风险高，这一步直接让用户做（约 1 分钟）。

## 2026-11-29 电信 AI 奇遇（额度/点数）
- 卡在哪：脚本算出「计划制作 0 次」，而服务端其实有免费额度。
- 原因：① 活动页加载时会调 `ismp/IsmpApi/creditAiActivityInfo` 发额度，脚本没这一步；
  ② 脚本只读会员字段 `privilegeVrbtAIVideoLeftNum`（恒 0），真正的免费额度在 `aiMakeCreditCount`。
- 怎么解决：补发额度调用；次数按 `aiMakeCreditCount // 单次消耗` 计算（实测电信 AI 视频单次消耗 **84 分**）；
  接口返回 `10014 次数已用完` 就停，不要硬重试。
- 教训：**额度/计数类字段一律先打印接口原始 JSON**，不要相信脚本里写死的字段名。

## 2026-11-29 制作接口与点数（未闭环）
- 现象：`/hapi/diy_video/au/template_make_add_v2` 能做出视频且审核通过，但活动点数/券码恒为 0，
  跨期（15 天一期）结算后仍为 0。
- 推断：活动页真正用的是 `diy/DiyVideoApi/portalPageTemplateMakePro`，直连模板接口不计活动产量。
- 待验证：用新额度试官方接口，看点数是否 +20。**验证前不要宣布脚本可用。**

## 2026-11-29 通用踩坑（已回写 SKILL.md / reference）
- 上传后本地与远端 MD5 不一致 ≠ 内容错：多半是尾部换行，用「逐字节前缀比对」确认。
- PowerShell 里 `ssh yuan "docker exec ... sh -c '...'"` 会被本地 shell 抢先解析；
  一次只发一条命令，复杂逻辑写成 `.py` 探针上传后执行。
- 收益闸门要先算：45 天上限 9 元的项目不值得挂，先算钱再动手能省掉整轮部署。

## 2026-12-06 塔斯汀 / 微信小程序（adopted）
- 卡在哪：很多小程序脚本只认 `user-token`（常规做法是抓包），用户不在电脑前抓不了。
- 原因：小程序登录本质是 `wx.login` 的 jsCode 换 token；YYB 能给任意 appid 生成 jsCode。
- 怎么解决：① 写 `wx_bridge.py`（容器内 `127.0.0.1:8787`）把 `wx_server` 的 `POST /wx/code` 转成 YYB `/wxapp/getCode`；② 拿 jsCode 调平台登录接口（塔斯汀 `POST /api/intelligence/member/login`，参数名 `jsCode`）换 `user-token`；③ 请求头必须带 `Referer: https://servicewechat.com/<appid>/<version>/page-frame.html`，缺了报 `no referer`；④ 活动 ID 从 banner 接口按月拿。
- 已回写到：reference/yb-miniprogram.md「无 token 自动登录」；SKILL.md 2.2 节。

---

# 变更日志

| 日期 | 改动 |
|---|---|
| 2026-11-29 | 建立经验库；补充设备授权、额度发放、制作接口三组经验 |
| 2026-11-29 | SKILL.md 增加「第 8 步 复盘与自更新」 |
| 2026-12-06 | 新增「无 token 自动登录」套路：YYB jsCode → 平台登录接口 → user-token（塔斯汀验证）；wx_bridge 桥接 |