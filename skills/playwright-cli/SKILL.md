---
name: playwright-cli
description: 操作浏览器（打开网页、点击、填表、上传文件、截图、读控制台/网络、接管已登录的 Chrome）。涉及「打开这个网页」「点一下」「帮我填」「登录后操作」「截个图」「抓接口」「秀米/公众号后台/管理面板」等操作时使用。默认无头；需要登录态时 attach 到用户正在用的 Chrome。
---

# 浏览器操作：playwright-cli

本机已装 `@playwright/cli` 0.1.25 于 `E:\ai\tools\pw-cli`（不依赖 MCP，不占 9222）。
**MCP 版 `browser_*` 已停用**（省 25 个工具定义的上下文）；需要时改回 `E:\ai\dsh-local-kit\cordis.patch.yml` 里注释掉的 `playwright-mcp` 块再重启。

## 调用方式

```powershell
& 'E:\ai\tools\pw-cli\playwright-cli.cmd' <命令...>
```

shim 里已设 `NO_UPDATE_NOTIFIER=1`；底层是 `node ...\node_modules\@playwright\cli\playwright-cli.js`。
首次可 `--version` 确认。命令加 `--json` 或 `--raw` 时输出更适合程序解析。

## 三条路线（先选路线，再动手）

| 场景 | 命令 | 说明 |
|---|---|---|
| 公开页面、不需要登录 | `open <url> --browser=chrome` | 无头、临时 profile，最快；默认 1 小时空闲自动关 |
| 需要登录态 / 要用户看着 | `attach --extension=chrome --session=<名字>` | 接管用户当前 Chrome，带全部 cookie；token 免批准，只控制本会话标签组 |
| 扩展通道坏了 | `attach --cdp=http://127.0.0.1:9222` | 配合 `python E:\ai\dsh-local-kit\scripts\user-chrome.py server --port 9339` 起的调试口（Chrome 每次连接会弹「允许」） |

attach 前必须注入 token，否则 Chrome 会要求手动批准：

```powershell
$env:PLAYWRIGHT_MCP_EXTENSION_TOKEN = (Get-Content 'E:\ai\dsh-local-kit\secrets\playwright-extension-token.txt' -Raw).Trim()
```

## 常用命令

```
open <url> [--headed] [--browser=chrome] [--persistent]   # 起会话
goto <url> / go-back / go-forward / reload
snapshot [ref] [--depth=4] [--filename=f]   # 无障碍树，元素带 eN ref
find "<文本>" [--regex=...] [--max-results=N]   # 大页面先 find，别整树 dump
click e12 / fill e7 "文本" / type "文本" --submit / press Enter
hover / select e3 value / check e5 / dblclick e2 / drag e1 e2
upload <文件绝对路径>      # 触发文件选择框后上传
screenshot [--full-page] [--filename=...] / pdf
eval "() => document.title" / console / requests [--filter=...] / request <n>
tab-list / tab-new <url> / tab-select 2 / tab-close 2
resize 1440 900
close            # 关掉自己起的浏览器
detach [--close-tabs]   # 断开 attach 的会话；别用 close 关用户的 Chrome
```

会话隔离：所有命令加 `-s=<名字>`；同名会话复用浏览器，不同名互不影响。
`playwright-cli show` 开可视化面板，用户可以直接接管鼠标键盘。

## 纪律

1. **先 snapshot/find 再点**，ref 只对当前页面状态有效；导航后要重新取。
2. **截图必须自己看**：拍完用 `read_image` 直接看截图验收（模型已支持图像输入；只要文字时可用 `vision_read` 走本地 OCR），不能只看 DOM 就宣布成功。
3. **不要 `close` 用户的浏览器**：attach 会话收尾用 `detach`；`--close-tabs` 只关本会话标签。
4. **登录态**：headless 的临时 profile 没有 cookie；要登录就 attach，别让用户重新扫码。
5. **输出落盘**：快照默认写 `.playwright-cli\`，截图给绝对路径；临时文件放当前工作区 `.tmp\`。
6. 命令失败时先看 stderr 原文（`--json` 会带 `isError`），不要猜。
7. 版本固定 0.1.25，不自动升级；升级前先备份 `E:\ai\tools\pw-cli`。

## 和其它方案的关系

- Chrome DevTools MCP（`chrome-devtools-mcp` 1.15.0）：只在要性能 trace / 深度网络调试时临时用，不作为日常入口。
- browser-use / Midscene：需要「给个目标自己跑完」或纯视觉兜底时才考虑；日常点页面不用。