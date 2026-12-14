/**
 * 多引擎网页搜索（web_search_multi）。
 *
 * 为什么要自己实现：原生 `web_search` 在本机只走 DeepSeek 官方搜索 API，
 * 单源、结果少、且返回的是聚合摘要而不是可引用的源清单（2026-12-02 实测）。
 *
 * 引擎实测（2026-12-14）：
 *   Bing RSS   200 OK  结构化 XML，但**索引里没有的词会塞「热门推荐」兜底页**
 *              （查 TSP207 返回 bilibili/钉钉，查 TSP207 麦克风 返回抖音）
 *   百度       浏览器头 + BAIDUID cookie 后返回 800KB 真结果，中文长尾明显更好
 *   搜狗       返回 4KB 反爬页，不可用
 *
 * 所以现在的路径是：Bing（中英双市场）+ 百度（仅中文查询）并发 → 去重 →
 * 相关性过滤（不含任何查询词的结果直接丢，兜底页因此被清掉）→ 全丢光时如实报
 * 「没有相关结果」而不是把抖音当答案。相关性判断在 lib/search-engines.js。
 */
import { defineToolLocal } from './define-tool.js'
import {
  searchBing,
  searchBaidu,
  searchSo,
  relevanceTokens,
  primaryToken,
  isAggregator,
  normalizeUrl,
} from './search-engines.js'

/**
 * 默认市场。中文查询给 zh-CN + en-US；纯英文查询只给 en-US，
 * 因为 Bing 对英文查询套 zh-CN 市场时会退化成只搜第一个词（实测）。
 */
const CJK_MARKETS = ['zh-CN', 'en-US']
const ASCII_MARKETS = ['en-US']

/** 单个市场的结果上限。 */
const MAX_RESULTS_CAP = 50

/**
 * 注册 web_search_multi 工具。
 * @param {object} ctx - Host 上下文（需要 tools）。
 * @returns {() => void} 反注册函数。
 */
export function registerSearchTools(ctx) {
  const tool = defineToolLocal({
    name: 'web_search_multi',
    description:
      '多引擎网页搜索：中文查询并发查 Bing（zh-CN/en-US）与百度，英文查询查 Bing 双市场，'
      + '合并去重后**过滤掉与查询无关的兜底推荐页**，返回可引用的源清单（title / url / snippet / 来源）。'
      + '比原生 web_search 覆盖更广，给的是源而不是一段摘要，适合查文档、找插件、核对事实、查版本与发布时间。'
      + '支持 Bing 语法（如 `site:github.com dsh plugin`、`"精确短语"`）。',
    parameters: {
      query: { type: 'string', required: true, description: '搜索词，支持 Bing 语法。' },
      count: { type: 'integer', description: '每个引擎取多少条，默认 8。' },
      markets: {
        type: 'array',
        items: { type: 'string' },
        description: "Bing 市场列表，默认 ['zh-CN','en-US']；只要中文就传 ['zh-CN']。",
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
                engine: { type: 'string' },
                market: { type: 'string' },
              },
            },
          },
          totalBeforeDedupe: { type: 'integer' },
          droppedIrrelevant: { type: 'integer' },
          enginesUsed: { type: 'array', items: { type: 'string' } },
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
      const hasCjk = /[\u3400-\u9fff]/.test(query)
      const markets = Array.isArray(args?.markets) && args.markets.length > 0
        ? args.markets.map((entry) => String(entry))
        : hasCjk ? CJK_MARKETS : ASCII_MARKETS
      const tokens = relevanceTokens(query)
      const primary = primaryToken(tokens)

      const tasks = markets.map((market) => searchBing(query, market, count, exec?.signal))
      // Bing RSS 只按第一个词返回，最具体的那个词单独补查一次（见 primaryToken 注释）。
      if (primary !== null && primary !== query.trim().toLowerCase() && !hasCjk) {
        tasks.push(searchBing(primary, 'en-US', count, exec?.signal))
      }
      if (hasCjk) {
        // 同理：中文查询里混进 win11/usb 这类高频英文词时，Bing 只会搜那个词。
        // 用纯中文词再查一次，拿回真正对题的源（实测 "win11 麦克风 降噪" 会退化成 Win11 下载站）。
        const cjkOnly = tokens.filter((token) => /[\u3400-\u9fff]/.test(token)).join(' ')
        if (cjkOnly !== '' && cjkOnly !== query.trim().toLowerCase()) {
          tasks.push(searchBing(cjkOnly, 'zh-CN', count, exec?.signal))
        }
        tasks.push(searchBaidu(query, count, exec?.signal))
        tasks.push(searchSo(query, count, exec?.signal))
      }
      const settled = await Promise.all(tasks)

      const raw = settled.flat()
      const enginesUsed = [...new Set(raw.map((item) => item.engine).filter(Boolean))]

      // 去重 + 相关性过滤：先出现的优先（Bing 中文市场在最前）。
      const seen = new Set()
      const sources = []
      let dropped = 0
      for (const item of raw) {
        const key = normalizeUrl(item.link)
        if (seen.has(key)) continue
        seen.add(key)
        const haystack = `${item.title} ${item.description ?? ''} ${item.link}`.toLowerCase()
        // 判据只有一个：必须命中「最具体的那个词」。见 primaryToken 的注释。
        const missingPrimary = primary !== null && !haystack.includes(primary)
        if (isAggregator(item.link) || missingPrimary) {
          dropped += 1
          continue
        }
        sources.push({
          title: item.title,
          url: item.link,
          snippet: (item.description ?? '').slice(0, 400),
          engine: item.engine ?? 'bing',
          ...item.market === undefined ? {} : { market: item.market },
        })
      }

      if (sources.length === 0) {
        const hint = raw.length === 0
          ? '两个引擎都没有返回内容，可能是网络不通。'
          : `引擎返回了 ${raw.length} 条，但全部与查询无关（多为兜底推荐页），已全部丢弃。`
        throw new Error(
          `没有找到相关结果（query="${query}"）。${hint}`
          + ' 换更通用的关键词（去掉型号之类的冷门串），或直接用 web_fetch 打开已知 URL。',
        )
      }

      const text = [
        `查询：${query}（引擎 ${enginesUsed.join('+')}，命中 ${raw.length} 条，`
        + `去重后 ${sources.length} 条，丢弃无关 ${dropped} 条）`,
        ...sources.map((source, index) => {
          const tag = source.market === undefined ? source.engine : `${source.engine}/${source.market}`
          return `${index + 1}. [${tag}] ${source.title}\n   ${source.url}\n   ${source.snippet}`
        }),
      ].join('\n')

      return {
        query,
        sources,
        totalBeforeDedupe: raw.length,
        droppedIrrelevant: dropped,
        enginesUsed,
        text,
      }
    },
  })

  return ctx.tools.register(tool)
}
