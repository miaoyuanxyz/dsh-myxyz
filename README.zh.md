# dsh-myxyz

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 补上原版没有的几件事：跨所有工作区生效的全局记忆、**每个工作区**自己的人格与经验库、桌面操作、本地视觉，以及几处日常便利。

[English](README.md) | 中文

## 它补了什么

**设置 → 全局记忆**
「必须做」「禁止做」两组长期规则，注入每个会话、每个工作区的系统提示。在界面里改完，下一条消息就生效，不用重启。

插件自带一份出厂默认规则（`lib/default-memory.json`，9 条：7 必须做 + 2 禁止做，2026-12-20 与当前使用中的精简版同步）。全新安装、还没有任何规则文件时，这些默认值直接生效——新 DSH 装上这个插件，行为习惯立刻和原来的机器一致，零配置。它只是种子：用户自己的规则文件永远优先、绝不覆盖；第一次编辑时，完整规则集（含默认条目）落盘到 `~/.agents/global-memory.json`，从此就是你的文件。

**设置 → 工作区**
DSH 本来就会加载 `<工作区>/AGENTS.md` 和 `<工作区>/.dsh/skills` 下的技能，但没给创建和维护它们的入口。这一页列出所有已注册工作区，显示有没有人格、经验库和技能，并且就地创建或编辑：

| 文件 | 用途 |
|---|---|
| `AGENTS.md` | 人格、主责、红线、本地流程 |
| `经验库.md` | 只属于这个工作区的事实和坑 |
| `交接-<项目>-<日期>.md` | 一个项目一页纸的交接 |
| `.dsh/skills/<名字>/SKILL.md` | 只有这个工作区才有的技能 |

整件事就一句话：每个文件夹有自己的性格和自己的记忆，互不污染。

**设置 → 本地视觉**
`vision_read` 用本机模型读图，让纯文本模型也能看照片、读截图、认界面。运行时和权重共约 2.8 GB，不可能塞进插件包，所以这一页直接帮你装：

- 一键安装，**下载前**先给出体积和预计耗时
- 多源自动切换（GitHub 直连 ↔ 代理；ModelScope ↔ Hugging Face ↔ hf-mirror）
- 先给每个源测速几秒再选最快的下——实测同一台机器上 GitHub 直连一小时内从 95 KB/s 掉到 40 KB/s 以下，写死顺序或写死速度阈值都会翻车
- 断点续传：中断后再点一次会接着下，换源也接着下
- 每个文件按 GitHub 发布接口给出的 SHA-256 校验，坏镜像蒙不过去
- 实时进度条、速度、剩余时间、日志，随时可取消
- llama.cpp 版本从上游当前 nightly tag 实时解析，不会钉死在一个将被删除的构建上

想自己装、或者平台没有预编译包？这一页也给一段可复制的提示词，丢进任意会话让 AI 在你眼皮底下装完并实测。

**桌面操作**
Windows 上的九个 `desktop_*` 工具：窗口清单、UI 元素树、截图、点击、输入、按键、滚动、拖拽、等待。用一个包替代一个独立的桌面 MCP 服务，不需要 Python。

**其他**

- `web_search_multi`：并发查询 Exa、Tavily、Keenable、Firecrawl、AnySearch 五个免 key AI 搜索源，再以 Bing RSS（中英市场 + 去填充词短查询）与百度补充；按 URL 归一化去重、加权 RRF 融合，返回可引用的源清单，并逐源报告命中数与失败原因。`source:"npm"` 查 npm 包，`source:"github"` 查 GitHub 仓库。
- `reasoning_effort`：查看并切换当前会话的推理档位。
- 任务完成、提问、请求授权、出错时的声音与系统通知。
- 桌面版左下角账号菜单里的「重新启动」。
- 九个内置技能：`web-research`、`session-handoff`、`context-budget`、`ponytail`、`playwright-cli`、`server-ssh`、`douyin-open-cli`、`qinglong-script-flow`、`dsh-plugin-release`。
- 去掉对话末尾和输入框之间的空白，并纠正运行中/已完成的状态色。

## 安装

插件市场里装，或者：

```bash
dsh plugin --profile <你的 profile> add dsh-myxyz
```

也可以让 **插件 → 添加插件** 指向本目录。

需要 DeepSeek Harness `^0.3.0-rc.1`，没有运行时依赖。

本插件需要 **web profile**（桌面版，或 `dsh web`），因为三个页面都在设置里。装在只有 `dsh-base` 的裸 profile 里会一直 pending，什么都不加。

不要和其它已经注册同名工具（`desktop_*`、`vision_read`、`reasoning_effort`、`web_search_multi`）的包同时启用——先关掉那一个。

**浏览器自动化不在本包内**：MCP 那一行需要 `@playwright/mcp` 入口的绝对路径，静态 patch 里没法做到可移植。需要的话装官方的 `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`。

## 平台支持

包里是**两条 loader 行**，这样没有浏览器的 profile 也能拿到工具：

| 行 | 依赖 | 提供 |
|---|---|---|
| `dsh-myxyz` | `systemPrompt`、`tools`、`llm`、`skills`（都在 `dsh-base` 里） | 工具、全局记忆提示段、内置技能 |
| `dsh-myxyz/web` | `webServer` | 三个设置页的后端 |

| 平台 | 工具 | 设置页 | 桌面控制 | 重启入口 | 一键装视觉 |
|---|---|---|---|---|---|
| Windows 桌面版 | 全部 | 有 | 有 | 有 | 有（Vulkan / arm64 Vulkan） |
| Windows `dsh web` | 全部 | 有 | 有 | 无（不是 Electron） | 有 |
| macOS | 除 `desktop_*` | 有 | 无 | 无 | 有（arm64 / x64） |
| Linux | 除 `desktop_*` | 有 | 无 | 无 | 有（x64 / arm64 CPU） |
| headless / ACP / SDK | 除 `desktop_*` | 无（没有 web 服务） | 无 | 无 | 命令行或自行放置文件 |

不支持的平台上不会报错：桌面工具干脆不注册，重启入口只在宿主确认自己跑在桌面壳里时才注入。

## 边界

- 桌面工具**仅限 Windows**，并且跑在 host 侧、不受文件沙箱约束。
- 本地视觉是可选件；没装时 `vision_read` 只会说缺什么，不会拖垮整个插件。
- **不含浏览器自动化**。MCP 那一行要服务端脚本的绝对路径，没法做成可移植；Windows 上无 shell 时 `npx` 起不来（实测 ENOENT/EINVAL），而官方那个 Playwright 包在这个 DSH 版本里不存在。`docs/DETAIL.md` 里给了实测过的手工配方。只读网页用 `web_fetch` 就够。
- 分块识别（`tiles=auto`）要调 `ffmpeg`；没有它就跳过分块、整图直接送。
- 工作区页只列 DSH 已注册的工作区。
- 插件写的东西在 `<dshHome>/myxyz/` 下，**但全局记忆例外**：它在 `~/.agents/global-memory.json`，这样卸载插件不会连你手写的规则一起删掉。
- 声音提醒的设置读 `~/.dsh/.dsh-notify-settings.json`，和上游 `dsh-notify-sound-plus` 同一个路径，所以老配置能直接沿用。如果你还装着那个插件，请把它停用，否则通用设置里会出现两行声音提醒。

## 已经有运行时了？直接指过去

安装器默认用 `<dshHome>/myxyz/vision/`，但它不强制你下载。如果你本机已经有
llama.cpp 和 Qwen3-VL 权重，用环境变量指过去，不必再拉 2.8 GB：

| 变量 | 含义 | 默认值 |
|---|---|---|
| `VISION_ROOT` | 运行时、模型、OCR 的根目录 | `<dshHome>/myxyz/vision` |
| `VISION_LLAMA_DIR` | 放 `llama-server` 的目录 | `<VISION_ROOT>/llama` |
| `VISION_MODEL_DIR` | 放 `.gguf` 的目录 | `<VISION_ROOT>/models` |
| `VISION_OCR_PYTHON` | 装了 `rapidocr` 的 Python 解释器 | `<VISION_ROOT>/ocr-env/...` |
| `VISION_PORT` | 本地服务端口 | `8092` |
| `VISION_IMAGE_MAX_TOKENS` | 视觉 token 上限 | `2860` |

模型是**扫描目录认出来的，不是按固定文件名**：名字里不含 `mmproj` 的最大
`.gguf` 当模型，名字含 `mmproj` 的当投影。所以你已有的、量化档不同的下载也能直接用。

## 数字暗号

| 输入 | 动作 |
|---|---|
| `4` | 把本对话够格的经验写进当前工作区 `经验库.md` |
| `6` | 把本对话已跑通的工作流抽成可照做的步骤，或落成技能 |
| `7` | 带经验聊天：先读 `经验库.md` 和最新 `交接-*.md` 再答 |

只认整条消息只有那个数字的情况。`4.`、`第 4 点`、`66` 都不触发。

`4` 和 `6` 是两个不同的问题：`4` 回答「学到了什么」，`6` 回答「下次怎么再做一遍」。一次对话可能只有一个、两个都有，也可能都没有；没有就直说，不硬凑。

## 许可

MIT。`lib/notify-sound.js` 改编自 `dsh-notify-sound-plus`（MIT），署名见 `LICENSE`。

## 收录授权

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库并展示插件信息。
