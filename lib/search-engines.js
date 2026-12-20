/**
 * 传统索引层：Bing RSS + 百度 + 360（兜底）+ 查询词处理。
 *
 * 2026-12-20 重做分词与降级查询，原因（实测）：
 *   旧逻辑用「最长词」当相关判据并拿它单独补查 Bing。对
 *   `OpenAI Skydive official announcement macOS ChatGPT desktop`，最长词是
 *   announcement → 拿回一堆词典释义；对 `Codex 最新功能 skydrive`，最长中文词是
 *   「最新功能」→ 拿回今日头条/凤凰网。这些兜底页还都含判据词，反而全部通过过滤。
 *
 * 现在：
 *   - 相关词 = 去掉疑问/填充词后的实体词（英文按词，中文按词块；混合串拆开）；
 *   -  scraper 结果只要命中任一实体词（中文长词允许 ≥2/3 的二元字组覆盖率）即可保留；
 *     不再用单个「最长词」一票否决或多词只中一个泛词就放行；
 *   -  Bing 额外补查一条「去掉填充词、最多 4 个实体词」的短查询，原查询保留；
 *      带 site:/引号/-排除 等语法的查询不缩短，以免改变原意。
 *
 * 2026-12-20 通道实测：
 *   Bing RSS   200，~0.2–0.7s，可用；多词长查询容易退化为兜底，需要短查询兜底。
 *   百度       200，~0.8–3s，间歇性返回 ~3KB 拦截页；中文补充源，不作主路径。
 *   360        qcaptcha.so.com「访问异常」，几乎必败；只留作全部失败后的最后尝试。
 *
 * 主力检索（免 key AI 搜索）在 lib/search-keyless.js。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/** Bing RSS 端点。 */
const BING_RSS = 'https://www.bing.com/search'

/** 百度搜索端点。 */
const BAIDU = 'https://www.baidu.com/s'

/** 360 搜索端点（反爬严重，仅最后兜底）。 */
const SO360 = 'https://www.so.com/s'

/** 单个引擎/市场的请求超时。 */
const PER_REQUEST_TIMEOUT_MS = 8_000

/** 百度跳转链解析的超时（每条）。 */
const RESOLVE_TIMEOUT_MS = 4_000

/** 跨引擎去重时要丢弃的追踪参数。 */
const TRACKING_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'spm', 'from']

/**
 * 解码 RSS 里的 XML/HTML 实体并剥掉标签。
 * @param {string} text - 原始文本。
 * @returns {string} 解码后的纯文本。
 */
function decodeEntities(text) {
  return String(text)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 从 RSS 文本里抽出条目。
 * @param {string} xml - RSS 响应体。
 * @returns {{title: string, link: string, description: string}[]} 条目。
 */
function parseRssItems(xml) {
  const items = []
  const itemRe = /<item>([\s\S]*?)<\/item>/g
  let match
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1]
    const title = block.match(/<title>([\s\S]*?)<\/title>/)
    const link = block.match(/<link>([\s\S]*?)<\/link>/)
    const description = block.match(/<description>([\s\S]*?)<\/description>/)
    if (link === null) continue
    const url = decodeEntities(link[1])
    if (!/^https?:\/\//i.test(url)) continue
    items.push({
      title: title === null ? url : decodeEntities(title[1]),
      link: url,
      description: description === null ? '' : decodeEntities(description[1]),
    })
  }
  return items
}

/**
 * URL 归一化，用于跨引擎去重。
 * @param {string} url - 原始 URL。
 * @returns {string} 归一化后的键。
 */
export function normalizeUrl(url) {
  try {
    const parsed = new URL(url)
    for (const key of TRACKING_PARAMS) parsed.searchParams.delete(key)
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase()
    const path = parsed.pathname.replace(/\/+$/, '')
    const query = parsed.searchParams.toString()
    return `${host}${path}${query === '' ? '' : '?' + query}`
  } catch {
    return String(url).trim().toLowerCase()
  }
}

/**
 * 查一个市场的 Bing RSS。
 * @param {string} query - 搜索词。
 * @param {string} market - Bing 的 mkt 值。
 * @param {number} count - 取几条。
 * @param {AbortSignal | undefined} signal - 上游取消信号。
 * @returns {Promise<object[]>} 条目（附 engine/market）。
 */
export async function searchBing(query, market, count, signal) {
  const url = new URL(BING_RSS)
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'rss')
  url.searchParams.set('count', String(count))
  url.searchParams.set('mkt', market)

  const timeout = AbortSignal.timeout(PER_REQUEST_TIMEOUT_MS)
  const composed = signal === undefined ? timeout : AbortSignal.any([timeout, signal])

  try {
    const response = await fetch(url, {
      headers: {
        'user-agent': UA,
        accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      },
      signal: composed,
    })
    if (!response.ok) return []
    const xml = await response.text()
    // Bing RSS 不认 count，固定给约 10 条，条数在这里截断。
    return parseRssItems(xml)
      .slice(0, count)
      .map((item) => ({ ...item, engine: 'bing', market }))
  } catch {
    return []
  }
}

/**
 * 解析百度结果页里的真实地址：优先 `mu=` 属性，否则放弃该条（不返回不可引用的跳转链）。
 * @param {string} href - 百度链接。
 * @param {AbortSignal | undefined} signal - 上游取消信号。
 * @returns {Promise<string | null>} 真实 URL。
 */
async function resolveRedirect(href, signal) {
  const timeout = AbortSignal.timeout(RESOLVE_TIMEOUT_MS)
  const composed = signal === undefined ? timeout : AbortSignal.any([timeout, signal])
  try {
    const response = await fetch(href, {
      headers: { 'user-agent': UA, accept: 'text/html' },
      redirect: 'follow',
      signal: composed,
    })
    const finalUrl = response.url
    if (/^https?:\/\//i.test(finalUrl) && !/baidu\.com|so\.com|sogou\.com/i.test(new URL(finalUrl).hostname)) {
      return finalUrl
    }
  } catch {
    // 落空时走下面
  }
  return null
}

/**
 * 查百度（中文长尾补充）。百度不给摘要，且会间歇拦请求；失败返回空数组。
 * @param {string} query - 搜索词。
 * @param {number} count - 取几条。
 * @param {AbortSignal | undefined} signal - 上游取消信号。
 * @returns {Promise<object[]>} 条目（附 engine）。
 */
export async function searchBaidu(query, count, signal) {
  const url = new URL(BAIDU)
  url.searchParams.set('wd', query)
  url.searchParams.set('rn', String(count))

  const timeout = AbortSignal.timeout(PER_REQUEST_TIMEOUT_MS)
  const composed = signal === undefined ? timeout : AbortSignal.any([timeout, signal])

  /** 取一次首页拿 BAIDUID；百度对无 cookie 的请求返回 3KB 拦截页。 */
  async function fetchCookie() {
    try {
      const home = await fetch('https://www.baidu.com/', {
        headers: { 'user-agent': UA, accept: 'text/html', 'accept-language': 'zh-CN,zh;q=0.9' },
        signal: AbortSignal.timeout(PER_REQUEST_TIMEOUT_MS),
      })
      const jar = home.headers.getSetCookie?.() ?? []
      return jar.map((entry) => entry.split(';')[0]).join('; ')
    } catch {
      return ''
    }
  }

  /** 拉一次结果页；返回 null 表示被拦截（3KB 拦截页）。 */
  async function fetchHtml(cookie) {
    try {
      const response = await fetch(url, {
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'cache-control': 'no-cache',
          'upgrade-insecure-requests': '1',
          referer: 'https://www.baidu.com/',
          ...cookie === '' ? {} : { cookie },
        },
        signal: composed,
      })
      if (!response.ok) return null
      const body = await response.text()
      return body.length < 20_000 ? null : body
    } catch {
      return null
    }
  }

  // 百度会间歇性拦一次；被拦就换一次 cookie 重试，两次都失败才算没结果。
  let html = await fetchHtml(await fetchCookie())
  if (html === null) html = await fetchHtml(await fetchCookie())
  if (html === null) return []

  const raw = []
  const re = /<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  let match
  const seenHref = new Set()
  while ((match = re.exec(html)) !== null && raw.length < count) {
    const title = decodeEntities(match[2])
    if (title === '') continue
    if (seenHref.has(match[1])) continue
    seenHref.add(match[1])
    raw.push({ title, href: match[1], description: '' })
  }

  const items = []
  for (const entry of raw) {
    if (/^https?:\/\//i.test(entry.href) && !/baidu\.com\/link/i.test(entry.href)) {
      items.push({ ...entry, link: entry.href, engine: 'baidu' })
      continue
    }
    const resolved = await resolveRedirect(entry.href, signal)
    if (resolved !== null) items.push({ ...entry, link: resolved, engine: 'baidu' })
  }
  return items
}

/**
 * 查 360 搜索（仅最后兜底；大概率已被 qcaptcha 拦截）。
 * @param {string} query - 搜索词。
 * @param {number} count - 取几条。
 * @param {AbortSignal | undefined} signal - 上游取消信号。
 * @returns {Promise<object[]>} 条目（附 engine）。
 */
export async function searchSo(query, count, signal) {
  const url = new URL(SO360)
  url.searchParams.set('q', query)

  const timeout = AbortSignal.timeout(PER_REQUEST_TIMEOUT_MS)
  const composed = signal === undefined ? timeout : AbortSignal.any([timeout, signal])

  let html = ''
  try {
    const response = await fetch(url, {
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      signal: composed,
    })
    if (!response.ok) return []
    html = await response.text()
  } catch {
    return []
  }
  // 反爬页 ~6KB；真实结果页远大于 20KB。
  if (html.length < 20_000) return []

  const raw = []
  const re = /<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  let match
  while ((match = re.exec(html)) !== null && raw.length < count) {
    const title = decodeEntities(match[2])
    if (title === '') continue
    raw.push({ title, href: match[1].startsWith('//') ? `https:${match[1]}` : match[1], description: '' })
  }

  const items = []
  for (const entry of raw) {
    if (/^https?:\/\//i.test(entry.href) && !/so\.com\/link/i.test(entry.href)) {
      items.push({ ...entry, link: entry.href, engine: 'so' })
      continue
    }
    // 相对链接是站内「相关搜索」，不是正文，直接丢。
    if (!entry.href.startsWith('http')) continue
    const resolved = await resolveRedirect(entry.href, signal)
    if (resolved !== null) items.push({ ...entry, link: resolved, engine: 'so' })
  }
  return items
}

/** 英文填充词：只用于缩短 Bing 补查，不用于相关词（相关词只看实体名）。 */
const EN_FILLER = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'from', 'as',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will',
  'i', 'we', 'you', 'it', 'this', 'that', 'these', 'those', 'my', 'your', 'our', 'about', 'into', 'via',
  'how', 'what', 'when', 'where', 'which', 'who', 'why', 'vs', 'versus', 'using',
  'official', 'announcement', 'announcements', 'release', 'releases', 'guide', 'guides', 'tutorial', 'tutorials',
  'docs', 'documentation', 'latest', 'new', 'best', 'top', 'review', 'reviews', 'download', 'downloads', 'update', 'updates', 'news',
])

/** 中文填充/疑问短语：整块丢弃，不参与相关判断。 */
const CJK_FILLER_RE = /(是哪家公司|是哪家|是什么公司|是什么|怎么样|怎么用|怎么|如何|怎样|哪个好|哪家公司|哪家|哪个|最新功能|使用教程|使用方法|教程|方法|什么|请问|推荐|介绍|评测|对比|官方|官网|下载|大全|最新|功能|吗|呢|啊)/g

/**
 * 从查询里抽实体词。
 *   - 英文/数字/型号：保留连字符与 scoped 包名的 `@ / .`，小写，长度 ≥2（纯数字 ≥2）；
 *   - 中文：按标点/空白切块，剥掉疑问与填充短语，保留 ≥2 字词块；
 *   - 中英混写（如 `win11麦克风`）按文字系统拆开。
 * `site:`、引号、`-排除词` 先剥掉。
 * @param {string} query - 原始查询。
 * @returns {string[]} 实体词（小写、去重、保持原顺序）。
 */
export function relevanceTokens(query) {
  const cleaned = String(query)
    .replace(/site:\S+/gi, ' ')
    .replace(/\b(?:intitle|inurl|filetype):\S+/gi, ' ')
    .replace(/["'“”()（）]/g, ' ')
    .replace(/(^|\s)-\S+/g, ' ')
  const tokens = []
  const seen = new Set()
  const push = (raw) => {
    const token = raw.trim().toLowerCase()
    if (token === '' || seen.has(token)) return
    const cjk = /[\u3400-\u9fff]/.test(token)
    if (cjk) {
      if (token.length < 2) return
    } else if (EN_FILLER.has(token) || token.length < 2) {
      return
    }
    seen.add(token)
    tokens.push(token)
  }
  const parts = cleaned.split(/[\s,，、|;；:：/\\]+/)
  for (const part of parts) {
    if (part === '') continue
    const pieces = part.match(/@?[A-Za-z0-9][A-Za-z0-9._+-]*|[\u3400-\u9fff]+/g) ?? []
    for (const piece of pieces) {
      if (/^[\u3400-\u9fff]+$/.test(piece)) {
        const stripped = piece.replace(CJK_FILLER_RE, ' ')
        for (const run of stripped.match(/[\u3400-\u9fff]+/g) ?? []) push(run)
      } else {
        push(piece)
      }
    }
  }
  return tokens
}

/**
 * 给 Bing 生成一条缩短的补查词：去掉填充词后最多取 4 个实体词。
 * 不处理带高级语法的查询，避免改变用户/模型明确给出的限定。
 * @param {string} query - 原始查询。
 * @param {string[]} tokens - relevanceTokens 的结果。
 * @returns {string | null} 缩短后的查询；原查询已足够短时返回 null。
 */
export function bingCoreQuery(query, tokens) {
  if (/(^|\s)(?:site|intitle|inurl|filetype):|["“”]|(^|\s)-\S/.test(String(query))) return null
  const core = tokens
    .filter((token) => !EN_FILLER.has(token))
    .slice(0, 4)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (core === '') return null
  const norm = (value) => String(value).replace(/\s+/g, ' ').trim().toLowerCase()
  return norm(core) === norm(query) ? null : core
}

/**
 * 一条 scraper 结果是否与查询相关。
 *   - 命中任一实体词即保留；
 *   - 中文实体词允许模糊：≥4 字的词只要有 ≥2/3 的二元字组出现在结果里也算命中
 *     （`电脑操控` ↔ `电脑操作`）。两字词必须原样出现，避免「深度」把 deepin 放进来。
 * @param {{title: string, description?: string, link: string}} item - 结果。
 * @param {string[]} tokens - 实体词。
 * @returns {boolean} 是否相关。
 */
export function isRelevant(item, tokens) {
  if (tokens.length === 0) return true
  const haystack = `${item.title} ${item.description ?? ''} ${item.link}`.toLowerCase()
  for (const token of tokens) {
    if (haystack.includes(token)) return true
    if (/^[\u3400-\u9fff]+$/.test(token) && token.length >= 4) {
      const grams = new Set()
      for (let index = 0; index < token.length - 1; index += 1) grams.add(token.slice(index, index + 2))
      let hits = 0
      for (const gram of grams) if (haystack.includes(gram)) hits += 1
      if (grams.size >= 3 && hits / grams.size >= 2 / 3 - 1e-9) return true
    }
  }
  return false
}

/** 站内聚合页：它们命中查询词但没有正文，留着只会挤掉真正的源。 */
const AGGREGATOR_HOSTS = [
  'image.baidu.com',
  'top.baidu.com',
  'www.baidu.com',
  'baidu.com',
  'image.so.com',
  'wenku.so.com',
  'www.so.com',
  'so.com',
  'www.sogou.com',
  'www.bing.com',
  'm.baidu.com',
  'www.baidu.com.cn',
]

/**
 * 命中的实体词个数，用于诊断/排序参考。
 * @param {{title: string, description?: string, link: string}} item - 结果。
 * @param {string[]} tokens - 实体词。
 * @returns {number} 命中个数。
 */
export function relevanceScore(item, tokens) {
  if (tokens.length === 0) return 1
  const haystack = `${item.title} ${item.description ?? ''} ${item.link}`.toLowerCase()
  return tokens.filter((token) => haystack.includes(token)).length
}

/**
 * 是否是站内聚合/图片搜索这类没有正文的页面。
 * @param {string} url - 结果地址。
 * @returns {boolean} 是否该丢弃。
 */
export function isAggregator(url) {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return AGGREGATOR_HOSTS.includes(host)
  } catch {
    return false
  }
}
