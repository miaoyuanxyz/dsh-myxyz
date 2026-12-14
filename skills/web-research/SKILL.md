---
name: web-research
description: 联网查资料时的通道选择与检索纪律。涉及「查一下」「网上找」「搜搜看」「这个项目/插件/版本是什么」「核对事实」「找方案」时使用。核心是：先本地后网络、GitHub 走代理与 tarball、npm 走镜像、关键结论要两个独立来源加一次实测。
---

# 联网检索

## 一、先看这张通道表（本机实测，2026-12-02）

不通的通道**不要再试**，每次重试都要浪费十几秒。

| 用途 | 可用通道 | 不可用 |
|---|---|---|
| GitHub 文件 | `https://gh-proxy.com/https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>`（约 0.8s） | `raw.githubusercontent.com` 直连、`cdn.jsdelivr.net`、`ghfast.top`、`gitmirror`、`hub.gitmirror` |
| GitHub 整个仓库 | `https://gh-proxy.com/https://codeload.github.com/<owner>/<repo>/tar.gz/refs/heads/<branch>` 后本地 `tar -xzf` | `api.github.com`（未认证 403） |
| npm 元数据 | `https://registry.npmmirror.com/<包名>`（约 80ms，比官方源快 10 倍） | 第一次用官方源慢一半以上 |
| 网页搜索（工具） | 工具 `web_search_multi`（Bing RSS，中英双市场并发） | DuckDuckGo、SearXNG 公共实例、Brave（全部 SSL 失败） |
| 网页正文 | 工具 `web_fetch` | — |
| 抓已登录页面 | `python E:\ai\dsh-local-kit\scripts\user-chrome.py`（先问用户） | 无头浏览器抓需登录态的站 |

**只读优先级**：本地源码 > 官方文档 > 项目 README/SPEC > 社区文章。DSH 相关的任何事实，`E:\ai\dsh\resources\app.asar` 里的源码就是最权威的一手材料，比任何二手文章都准，而且不受版本漂移影响。

## 二、从 app.asar 读官方源码

包在 asar 里，普通工具读不到，用提取脚本：

```powershell
# 现成脚本：E:\Work\服务器\.tmp\asar-dump.js（参数：输出目录、包前缀）
& 'C:\Program Files\nodejs\node.exe' 'E:\Work\服务器\.tmp\asar-dump.js' 'E:\ai\.tmp\asar-dump' 'dsh/node_modules/@deepseek-ai/dsh-web/src'
```

提取后就能用 `grep` 精确查 API、守卫、配置字段。**查 DSH 行为一律先走这条，不要凭记忆答。**

## 三、检索纪律

1. **多 query 并发**：`web_search` 一次给 3–6 条 query（中英各半），比串行问五遍快。
2. **中文市场与英文市场分开查**：技术问题的权威源多在 en-US，政策/版本/中文社区的坑多在 zh-CN。
3. **带版本号或精确短语过滤噪音**：`"0.2.2-rc.5"`、`site:github.com dsh plugin` 比泛泛的关键词准得多。
4. **抓 GitHub 用 tarball，不要逐个文件猜路径**：猜路径必然 404（本机没有 GitHub API 权限）。
5. **结论要两个独立来源**，并抽一条**实测**。记忆和二手文章都会过期：
   - 日志会写错（技能里说 faster-whisper 没装，实际装在 VoiceStudio 的 venv 里）；
   - 文件会消失（经验库说 WhisperDesktop 在 `E:\Tools`，实测已不存在）。
6. **区分「文档说」和「本机是」**：文档说适配器支持三档，不代表这条路由真的支持——以 `resolveModelInfo` 的返回为准。

## 四、什么时候停下来问用户

- 需要登录态或扫码（微信公众号、秀米、内网面板）。
- 要访问内网地址（`192.168.3.23` 这类）且用户不在同一网络时的假设。
- 花钱的 API（Tavily / Brave / Exa 等注册即计费）。
- 检索结果互相矛盾且无法用实测裁决时——摆出矛盾，不要挑一条编下去。

## 五、已知的检索盲区（诚实标注）

- 没有 GitHub API 权限 → 看不到 issue、PR、Discussions，社区讨论要靠搜索碰。
- DuckDuckGo / SearXNG / Brave 不通 → 覆盖面依赖 Bing 的两个市场，英文长尾可能不足。
- 学术库（arXiv / PubMed）没有专门通道，只能靠 `web_fetch` 直连具体 URL。
- 站点的反爬会挡住 `web_fetch`；此时改走用户 Chrome 或直接告知用户无法读取。
