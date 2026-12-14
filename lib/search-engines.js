/**
 * 搜索引擎层：Bing RSS + 百度兜底 + 相关性过滤。
 *
 * 为什么需要这一层（2026-12-14 实测）：
 *   Bing 对**索引里没有的冷门词**不会返回空结果，而是塞一组「热门推荐」
 *   兜底页（查 `TSP207` 返回 bilibili / 钉钉，查 `TSP207 麦克风` 返回抖音）。
 *   这些兜底页长得跟正常结果一样，直接当成搜索结果用会完全跑偏。
 *   百度对中文长尾覆盖明显更好，但返回的是 /link?url= 跳转链，需要解一次真实地址。
 *
 * 因此策略是：Bing（中英双市场）+ 百度（仅中文查询）并发 → 去重 →
 * **按查询词做相关性过滤**，兜底页因为不含查询词会被直接丢掉；
 * 全被丢光时如实报「没有相关结果」，而不是把抖音当答案。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/** Bing RSS 端点。 */
const BING_RSS = 'https://www.bing.com/search'

/** 百度搜索端点。 */
const BAIDU = 'https://www.baidu.com/s'

/** 360 搜索端点（百度限流时的中文兜底，实测稳定返回真结果）。 */
const SO360 = 'https://www.so.com/s'

/** 单个引擎/市场的请求超时。 */
const PER_REQUEST_TIMEOUT_MS = 8_000

/** 百度跳转链解析的超时（每条）。 */
const RESOLVE_TIMEOUT_MS = 4_000

/** 跨市场去重时要丢弃的追踪参数。 */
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
 * 查百度（中文长尾覆盖比 Bing 好）。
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
 * 查 360 搜索（中文兜底；百度被限流时它仍然稳定）。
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

/**
 * 从查询里抽相关词：英文/数字词 ≥3 字符，中文词 ≥2 字。
 * `site:`、引号、`-排除词` 这类语法符号先剥掉，不留噪声。
 * @param {string} query - 原始查询。
 * @returns {string[]} 相关词（小写）。
 */
export function relevanceTokens(query) {
  const cleaned = String(query)
    .replace(/site:\S+/gi, ' ')
    .replace(/["'“”()（）]/g, ' ')
    .replace(/(^|\s)-\S+/g, ' ')
  const tokens = []
  for (const part of cleaned.split(/[\s,，、|]+/)) {
    const token = part.trim()
    if (token === '') continue
    const cjk = /[\u3400-\u9fff]/.test(token)
    if (cjk ? token.length >= 2 : token.length >= 3) tokens.push(token.toLowerCase())
  }
  return tokens
}

/**
 * 判断一条结果是否真的与查询相关。
 * 兜底页（bilibili / 抖音 / 钉钉这类热门推荐）不含任何查询词，会被判为不相关。
 * @param {{title: string, description?: string, link: string}} item - 结果。
 * @param {string[]} tokens - 相关词。
 * @returns {boolean} 是否相关。
 */
export function isRelevant(item, tokens) {
  if (tokens.length === 0) return true
  const haystack = `${item.title} ${item.description ?? ''} ${item.link}`.toLowerCase()
  return tokens.some((token) => haystack.includes(token))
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
]

/**
 * 命中的相关词个数，用来区分「命中一个泛词」和「真的对题」。
 * @param {{title: string, description?: string, link: string}} item - 结果。
 * @param {string[]} tokens - 相关词。
 * @returns {number} 命中个数。
 */
export function relevanceScore(item, tokens) {
  if (tokens.length === 0) return 1
  const haystack = `${item.title} ${item.description ?? ''} ${item.link}`.toLowerCase()
  return tokens.filter((token) => haystack.includes(token)).length
}

/**
 * 通过相关性过滤所需的最低命中数。
 * 多词查询只命中一个泛词（例如查询 `python sounddevice wasapi` 却只中 `python`）不足以采信，
 * 要求命中过半；单词查询命中即通过。
 * @param {string[]} tokens - 相关词。
 * @returns {number} 最低命中数。
 */
export function requiredMatches(tokens) {
  if (tokens.length <= 2) return 1
  return Math.ceil(tokens.length / 2)
}

/**
 * 取「最具体」的那个词作为相关性判据。
 * 中文查询优先取最长的中文词（`win11 麦克风 降噪` → `麦克风`），
 * 纯英文查询取最长的词（`python sounddevice wasapi` → `sounddevice`）。
 * 为什么需要它：Bing RSS 对多词查询只会按第一个词返回（实测 `python sounddevice`
 * 拿回的全是 python.org），用最长词兜底再查一次才能拿到真正对题的源。
 * @param {string[]} tokens - 相关词。
 * @returns {string | null} 判据词。
 */
export function primaryToken(tokens) {
  const cjk = tokens.filter((token) => /[\u3400-\u9fff]/.test(token))
  const pool = cjk.length > 0 ? cjk : tokens
  if (pool.length === 0) return null
  return pool.reduce((best, token) => (token.length > best.length ? token : best), pool[0])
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
