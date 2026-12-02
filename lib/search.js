/**
 * 多引擎网页搜索（web_search_multi）。
 *
 * 为什么要自己实现：原生 `web_search` 在本机只走 DeepSeek 官方搜索 API，
 * 单源、结果少、且返回的是聚合摘要而不是可引用的源清单（2026-12-02 实测）。
 * 市场插件 modsearch / argo / search-boost 的核心价值就是「多引擎并发 + 去重」，
 * 这里只取那一层，不装插件、不引入新依赖。
 *
 * 引擎实测（2026-12-02，本机网络）：
 *   Bing RSS     200 OK  501ms  6KB  ← 主引擎，返回结构化 XML
 *   DuckDuckGo   SSL 失败（html / lite 都不可用）
 *   SearXNG 公共实例 SSL 失败
 *   Brave        SSL 失败
 *   百度/360/Yandex 可达但返回 0.7–1.4MB HTML，解析易碎，暂不作为主路径
 *
 * 所以主路径是 Bing RSS，靠 `mkt` 切换中英市场来扩大覆盖面：
 * 同一个问题分别用 zh-CN 与 en-US 查一遍，两个市场的结果集合并不相同，
 * 合并去重后比单市场多出大约三到五成的独立域名。
 */
import { defineToolLocal } from './define-tool.js'

/** Bing 搜索端点。RSS 端点比 HTML 端点小两个数量级，解析也稳定。 */
const BING_RSS = 'https://www.bing.com/search'

/** 单个市场的请求超时；一个慢市场不该拖死整次搜索。 */
const PER_MARKET_TIMEOUT_MS = 8_000

/** 默认市场：中文问题用 zh-CN，技术问题多半在 en-US 有更权威的源。 */
const DEFAULT_MARKETS = ['zh-CN', 'en-US']

/** 浏览器 UA：Bing 对无 UA 的请求会返回精简页。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/** 单个市场的结果上限。 */
const MAX_RESULTS_CAP = 50

/** 跨市场去重时要丢弃的追踪参数。 */
const TRACKING_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'spm', 'from']

/**
 * 解码 RSS 里的 XML/HTML 实体并剥掉标签。
 * @param {string} text - 原始文本。
 * @returns {string} 解码后的纯文本。
 */
function decodeEntities(text) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, '')
    .trim()
}

/**
 * 从 RSS 文本里抽出条目。用正则而不是 XML 库：结构固定，且本包是 link 进来的
 * 独立目录、没有 node_modules 可加依赖。
 * @param {string} xml - RSS 响应体。
 * @returns {{title: string, link: string, description: string, publishedAt?: string}[]} 条目。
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
    const pubDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)
    if (link === null) continue
    const url = decodeEntities(link[1])
    if (!/^https?:\/\//i.test(url)) continue
    items.push({
      title: title === null ? url : decodeEntities(title[1]),
      link: url,
      description: description === null ? '' : decodeEntities(description[1]),
      ...pubDate === null ? {} : { publishedAt: pubDate[1].trim() },
    })
  }
  return items
}

/**
 * URL 归一化，用于跨市场去重：忽略协议、末尾斜杠、www 前缀与追踪参数。
 * @param {string} url - 原始 URL。
 * @returns {string} 归一化后的键。
 */
function normalizeUrl(url) {
  try {
    const parsed = new URL(url)
    for (const key of TRACKING_PARAMS) parsed.searchParams.delete(key)
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase()
    const path = parsed.pathname.replace(/\/+$/, '')
    const query = parsed.searchParams.toString()
    return `${host}${path}${query === '' ? '' : '?' + query}`
  } catch {
    return url.trim().toLowerCase()
  }
}

/**
 * 拉一个市场的搜索结果；失败返回空数组而不是抛错，让其它市场还能给出结果。
 * @param {string} query - 搜索词。
 * @param {string} market - Bing 的 mkt 值。
 * @param {number} count - 每个市场要几条。
 * @param {AbortSignal | undefined} signal - 上游取消信号。
 * @returns {Promise<object[]>} 归一化前的条目（附 market）。
 */
async function searchOneMarket(query, market, count, signal) {
  const url = new URL(BING_RSS)
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'rss')
  url.searchParams.set('count', String(count))
  url.searchParams.set('mkt', market)

  const timeout = AbortSignal.timeout(PER_MARKET_TIMEOUT_MS)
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
    // Bing 的 RSS 端点不认 `count` 参数，每个市场固定返回约 10 条（2026-12-02 实测：
    // count=5 与 count=8 都拿到 20 条）。所以条数必须在这里截断，否则参数形同虚设。
    return parseRssItems(xml)
      .slice(0, count)
      .map((item) => ({ ...item, market }))
  } catch {
    return []
  }
}

/**
 * 注册 web_search_multi 工具。
 * @param {object} ctx - Host 上下文（需要 tools）。
 * @returns {() => void} 反注册函数。
 */
export function registerSearchTools(ctx) {
  const tool = defineToolLocal({
    name: 'web_search_multi',
    description:
      '多引擎网页搜索：同一个问题分别用中文（zh-CN）与英文（en-US）市场并发查 Bing，'
      + '合并去重后返回可引用的源清单（title / url / snippet / 来源市场）。'
      + '比原生 web_search 覆盖更广，给的是源而不是一段摘要，适合查文档、找插件、核对事实、'
      + '查版本与发布时间。快速单次查询仍可用原生 web_search。'
      + '支持 Bing 语法（如 `site:github.com dsh plugin`、`"精确短语"`）。',
    parameters: {
      query: { type: 'string', required: true, description: '搜索词，支持 Bing 语法。' },
      count: { type: 'integer', description: '每个市场取多少条，默认 8。' },
      markets: {
        type: 'array',
        items: { type: 'string' },
        description: "市场列表，默认 ['zh-CN','en-US']；只要中文就传 ['zh-CN']。",
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          sources: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                title: { type: 'string' },
                url: { type: 'string' },
                snippet: { type: 'string' },
                market: { type: 'string' },
              },
            },
          },
          totalBeforeDedupe: { type: 'integer' },
          marketsWithResults: { type: 'array', items: { type: 'string' } },
          text: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    async execute(args, exec) {
      const query = String(args?.query ?? '').trim()
      if (query === '') throw new Error('query 不能为空')

      const requested = Number(args?.count ?? 8)
      const count = Math.min(Math.max(Number.isFinite(requested) ? Math.trunc(requested) : 8, 1), MAX_RESULTS_CAP)
      const markets = Array.isArray(args?.markets) && args.markets.length > 0
        ? args.markets.map((entry) => String(entry))
        : DEFAULT_MARKETS

      const settled = await Promise.all(
        markets.map((market) => searchOneMarket(query, market, count, exec?.signal)),
      )
      const raw = settled.flat()
      const marketsWithResults = markets.filter((_market, index) => settled[index].length > 0)

      // 跨市场去重：保留先出现的（zh-CN 在默认列表里靠前，因此中文源优先）。
      const seen = new Set()
      const sources = []
      for (const item of raw) {
        const key = normalizeUrl(item.link)
        if (seen.has(key)) continue
        seen.add(key)
        sources.push({
          title: item.title,
          url: item.link,
          snippet: item.description.slice(0, 400),
          market: item.market,
        })
      }

      if (sources.length === 0) {
        throw new Error(
          `搜索没有返回任何结果（query="${query}"，市场=${markets.join('/')}）。`
          + '可能是网络不通或 Bing 拒绝；可改用原生 web_search，或直接用 web_fetch 抓已知 URL。',
        )
      }

      const text = [
        `查询：${query}（市场 ${marketsWithResults.join(' / ')}，命中 ${raw.length} 条，去重后 ${sources.length} 条）`,
        ...sources.map((source, index) => `${index + 1}. ${source.title}\n   ${source.url}\n   ${source.snippet}`),
      ].join('\n')

      return {
        query,
        sources,
        totalBeforeDedupe: raw.length,
        marketsWithResults,
        text,
      }
    },
  })

  return ctx.tools.register(tool)
}
