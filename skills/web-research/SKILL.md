---
name: web-research
description: 联网查资料时的通道选择与检索纪律。涉及「查一下」「网上找」「搜搜看」「这个项目/插件/版本是什么」「核对事实」「找方案」时使用。核心是：先用多源检索工具拿可引用来源，再抓原文核对；找插件/软件包直接查包注册表，关键结论要两个独立来源加一次实测。
---

# 联网检索

## 一、通道表（本机实测，2026-12-20 更新）

| 用途 | 首选 | 说明 / 备选 |
|---|---|---|
| 综合网页搜索 | 工具 `web_search_multi`（默认 `source:"web"`） | Exa + Tavily + Keenable + Firecrawl + AnySearch 五个免 key AI 源并发，Bing RSS（中文还加百度）补充；按 URL 去重、加权 RRF 融合；输出每条命中的源和每个源的失败原因。正常约 1–5 秒，Firecrawl 慢时可到 8 秒 |
| 找 npm 包 / DSH 插件 | `web_search_multi({ query, source:"npm" })` | 走 `registry.npmmirror.com/-/v1/search`（约 0.1–0.4 秒）；结果带版本、下载量、发布日期。再取 README 看兼容性与权限 |
| 找 GitHub 仓库 | `web_search_multi({ query, source:"github" })` | 走 `api.github.com/search/repositories`；2026-12-20 本机直连可用，但匿名搜索限流约 10 次/分钟；报 403/429 就改 Bing 或直接抓已知仓库 |
| npm 包元数据 / README | `https://registry.npmmirror.com/<包名>`（小写，scoped 用 `%2F`） | readme、peerDependencies、`dsh.engines`、dist.tarball 都在里面 |
| GitHub 单个文件 | `https://gh-proxy.com/https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>` | 直连 raw 不稳；也可用 `web_fetch` 抓 github.com 的 blob 页面 |
| GitHub 整个仓库 | `https://gh-proxy.com/https://codeload.github.com/<owner>/<repo>/tar.gz/refs/heads/<branch>` 再解压 | 或直接读 npm tarball（体积更小） |
| 网页正文 | 工具 `web_fetch` | 搜索摘要只够定位；事实、版本号、日期要回原文。`web_fetch` 截断时换更具体的 URL 或找镜像/README |
| 抓已登录页面 | DSH 的 playwright-cli 技能；用户 Chrome 先问 | 不拿无头浏览器硬撞登录墙 |

**2026-12-20 复测：本机不通或不可依赖的通道**

- Google、DuckDuckGo（html/lite/api）、Brave、Startpage、Yahoo、Mojeek、Qwant、Jina Reader、You.com 匿名接口、全部试过的 SearXNG 公共实例：连接重置或 10 秒超时。
- 360 搜索：返回 `qcaptcha.so.com`「访问异常」；工具里只在所有主力源都空返时最后试一次。
- 搜狗：约 4.8KB 反爬页。Yandex：验证码页。百度：可用但间歇返回约 3KB 拦截页、不给摘要，只作中文补充。
- Ecosia 会跳到 Bing，没有独立覆盖；Marginalia / Mwmbl 可达但索引偏小众英文站，未接默认通道。
- 付费 API（Brave/Serper 等）：本机环境没有配置 key；不带匿名头的付费端点返回 401/402/410。别猜 key，别反复试。Exa/Tavily/Firecrawl 的免 key 走匿名通道（见上），不是付费 key。

**只读优先级**：官方文档 / 源码 > 项目 README、npm 元数据 > 社区文章、搜索摘要。DSH 相关事实用运行时给出的 `app.asar` checkout 或 `dsh-doc` 技能定位，不凭记忆或旧路径。

## 二、查 DSH 自身

- 运行时事实先用 `cordis_inspect`；官方文档/源码以 `dsh-doc` 技能给出的当前 checkout 为准（本机为 `C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\`，版本 0.3.0-rc.4）。
- 旧资料里的 `E:\ai\dsh\...`、未认证 `api.github.com` 一律 403 等说法已过期；以本次实测为准，但 GitHub 限流仍在。

## 三、检索纪律

1. **先多源后原文**：先用 `web_search_multi`；一般 `count` 8 足够，广撒网用 15–20。重要事实按返回的 URL 再 `web_fetch` 原文，别只靠 snippet 下结论。
2. **一次查多个角度（3–6 条 query）**：中英各半、官方术语与社区俗称各一。工具单次只接受一个 query，就自己并发/连续调用不同问法，别只问一遍就收工。
   - 用实体名和版本号：`"0.3.0-rc.4"`、`dsh-org 语音 唤醒词`、`site:github.com ...`。
   - 去掉「最新功能 / 怎么用 / 教程 / 哪家好」等填充词（Bing 会退化，AI 源也会变散）。
   - **拼写不确定就换拼法**：这次踩过的坑——`SkyDrive` 实际是 `Skydive`；`sky drive`、`skydrive` 会搜到微软云盘或同名视频。把产品名、公司名、包名分别试一遍。
   - `site:`、精确短语、`-排除` 只保证对 Bing 生效；AI 源按语义检索，不保证遵守。垂直找包/仓库用 `source:"npm"` / `source:"github"`，不要用自然长句硬问全网。
3. **读懂工具输出**：开头两行有「返回条数 / 原始候选 / 丢弃数」和逐源「命中数/请求数（错误原因）」。某个源写 0 或报 429/402 不代表没答案，看其他源；如果全空，工具会报错并列出各源原因，不要把它当成「世上没有」。
4. **融合排序不是真实性裁决**：RRF 只按各源名次和命中共识排；权重是可用性偏置。AI 搜索摘要可能有幻觉或旧摘要，官网/源码/论文原页才算一手证据。
5. **找插件/工具的方法**：
   - 先用 `source:"npm"` 搜关键词（如 `dsh computer use`、`dsh search`、`dsh voice`），再 `source:"github"` 搜同名仓库；
   - 看 `package.json` 的 `dsh.engines.dsh` / `peerDependencies` 是否覆盖本机 DSH 版本、发布时间、许可证、源码里实际请求哪些端点、要不要 key/登录；
   - 匿名/免 key 的公共额度会变；README 宣称不等于本机可用，先小范围实测（比如只读查询）再启用或推荐。
6. **结论要两个独立来源**，并抽一条**实测**。日志、README、旧经验都会过期：本会话就遇到技能里写「DDG/Brave SSL 失败」，实测是超时；写「api.github.com 403」，实测 200。记录时带日期。
7. **区分「文档说」和「本机是」**：模型路由声明支持三档，不代表这条真的支持——以运行时的实际返回为准。

## 四、什么时候停下来问用户

- 需要登录态或扫码（微信公众号、秀米、内网面板）。
- 要访问内网地址（`192.168.3.23` 这类）且用户不在同一网络时的假设。
- 花钱的 API / 订阅（Tavily、Brave、Exa、Firecrawl 付费档等），或匿名额度用尽需要用户注册取 key。
- 检索结果互相矛盾且无法用实测裁决时——摆出矛盾，不要挑一条编下去。

## 五、已知盲区（诚实标注）

- 主力 AI 源走的是公共匿名额度，共享 IP 很容易 429/402。2026-12-20 集中测试时观察到：AnySearch 匿名 trial 约 15 次后 402「Free quota exhausted」；Tavily keyless 在连续请求后 429；Firecrawl keyless 在约 20 多次后 429；Exa 匿名 MCP 与 Keenable 公共池当时仍正常，撑住了全部 9 条回归查询。工具会逐源报告，失败源不影响其它源；别把某个源的 429/402 当成「无结果」。额度政策会变，以实际响应为准。
- Google 系 / DuckDuckGo / Brave / SearXNG 公共实例在本机网络不可达，英文长尾覆盖靠匿名 AI 源 + Bing；某些冷门词仍可能搜不全。
- GitHub 匿名搜索与核心 API 限流严格；看不到全量 issue/PR/Discussions，需要时用网页搜索或直接抓仓库页面。
- 学术库（arXiv / PubMed）没有接入默认通道；可用领域 API 或 `web_fetch` 直连。
- 反爬会挡 `web_fetch`（如部分公众号、Cloudflare 站点）；改走用户 Chrome 或直接告知。
- 搜索工具不自动纠错：用户把 Skydive 写成 SkyDrive 时，它会忠实搜 SkyDrive 的结果。需要由调用者换拼写再查。
