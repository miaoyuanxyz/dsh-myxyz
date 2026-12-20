/**
 * 免 key 检索源（2026-12-20 新增）。
 *
 * 本机实测（Node 24 fetch，无代理）五个匿名 AI 搜索接口都能直接用、且比 Bing/百度
 * 抓页稳定得多：
 *   Exa MCP    POST https://mcp.exa.ai/mcp（web_search_exa）       ~0.6–1.0s，带 Highlights，常直接命中官网
 *   Tavily     POST https://api.tavily.com/search（keyless 头）     ~0.8–1.1s，正文摘要充实
 *   Keenable   POST https://api.keenable.ai/v1/search/public      ~0.6–1.5s，中文长尾好
 *   Firecrawl  POST https://api.firecrawl.dev/v2/search           ~3–5s，覆盖/描述不错
 *   AnySearch  POST https://api.anysearch.com/v1/search          ~0.7–1.4s，摘要干净；匿名 trial 额度很小，实测约 15 次后 402
 * 端点与请求体形制参考了 @liustack/modsearch 5.10.17（MIT）、@anysearch/anysearch-dsh 0.2.0（MIT）
 * 与 dsh-union-search 0.41.83（MIT）；这里没有抄它们的检索编排，只保留最小 HTTP 调用 + 字段映射。
 * 匿名额度是各家的公共池：任意一家 429/402/401 只影响它自己，调用方按源分别报告，不静默吞掉。
 *   You.com 匿名端点本机 10s 超时，未接入；Exa 走匿名托管 MCP（JSON-RPC over SSE）。
 * 另外两个按需垂直源：
 *   npm     registry.npmmirror.com/-/v1/search  搜包（DSH 插件/CLI/库）；~0.1–0.5s
 *   github  api.github.com/search/repositories  搜仓库；匿名限流（~10 次/分钟）
 */

/** 抓取用的 UA（只用于浏览器向的站点，不用于 API 身份）。 */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/** 用自家客户端标识，不冒充任何其他插件。 */
const CLIENT_ID = 'dsh-myxyz'
const CLIENT_VERSION = '0.3.0'

/**
 * 清掉 Markdown 痕迹、压缩空白，避免摘要里带一堆 `![](...)`。
 * @param {unknown} value - 原始文本。
 * @param {number} max - 最长保留字符数。
 * @returns {string} 清理后的单行文本。
 */
export function cleanText(value, max = 600) {
  return String(value ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(^|\n)\s*#{1,6}\s+/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/**
 * 发一次 JSON 请求；失败时抛出简短、可展示给模型的原因（不含密钥/请求体）。
 * @param {string} provider - 源名称。
 * @param {string} url - 地址。
 * @param {RequestInit} init - fetch 选项。
 * @param {number} timeoutMs - 超时毫秒。
 * @param {AbortSignal | undefined} signal - 上游取消信号。
 * @returns {Promise<any>} 解析后的 JSON。
 */
async function requestJson(provider, url, init, timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const composed = signal === undefined ? timeout : AbortSignal.any([timeout, signal])
  let response
  try {
    response = await fetch(url, { ...init, signal: composed, redirect: 'follow' })
  } catch (error) {
    if (signal?.aborted) throw error
    const code = error?.cause?.code ?? error?.name ?? 'fetch failed'
    throw new Error(timeout.aborted ? `${provider} 超时（${timeoutMs}ms）` : `${provider} 网络错误（${code}）`)
  }
  let text = ''
  try {
    text = await response.text()
  } catch {
    throw new Error(`${provider} 读取响应失败`)
  }
  if (!response.ok) {
    let detail = ''
    try {
      const body = JSON.parse(text)
      detail = body?.error?.message ?? body?.message ?? (typeof body?.error === 'string' ? body.error : '') ?? ''
    } catch {
      // 非 JSON 错误页不展示正文
    }
    const hint = response.status === 429
      ? '限流或免 key 额度用尽'
      : response.status === 402
        ? '额度用尽'
        : response.status === 401 || response.status === 403
          ? '匿名访问被拒绝或限流'
          : ''
    throw new Error(`${provider} HTTP ${response.status}${hint === '' ? '' : ` ${hint}`}${detail === '' ? '' : `：${cleanText(detail, 100)}`}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${provider} 返回的不是 JSON`)
  }
}

/** 把 http(s) 地址且带标题的条目映射为统一结构；丢弃不可引用的地址。 */
function toItem(provider, rawTitle, link, description) {
  if (typeof link !== 'string' || !/^https?:\/\//i.test(link)) return null
  const title = cleanText(rawTitle, 200) || link
  return { title, link, description: cleanText(description, 600), engine: provider }
}

/**
 * AnySearch 匿名搜索。
 * @param {string} query - 查询。
 * @param {number} count - 请求条数。
 * @param {AbortSignal | undefined} signal - 取消信号。
 * @returns {Promise<object[]>} 统一条目。
 */
export async function searchAnySearch(query, count, signal) {
  const data = await requestJson('anysearch', 'https://api.anysearch.com/v1/search', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': `${CLIENT_ID}/${CLIENT_VERSION}`,
      'x-anysearch-client': `${CLIENT_ID}/${CLIENT_VERSION}`,
    },
    body: JSON.stringify({ query, max_results: count }),
  }, 15_000, signal)
  if (data?.code !== 0 && data?.code !== undefined) throw new Error(`anysearch 业务错误（${cleanText(data?.message, 80) || data.code}）`)
  const rows = data?.data?.results
  if (!Array.isArray(rows)) throw new Error('anysearch 返回格式异常')
  return rows
    .map((row) => toItem('anysearch', row?.title, row?.url, row?.snippet || row?.content || ''))
    .filter(Boolean)
}

/**
 * Keenable 匿名搜索（公共池，按 IP 限流）。
 * @param {string} query - 查询。
 * @param {number} count - 请求条数。
 * @param {AbortSignal | undefined} signal - 取消信号。
 * @returns {Promise<object[]>} 统一条目。
 */
export async function searchKeenable(query, count, signal) {
  const data = await requestJson('keenable', 'https://api.keenable.ai/v1/search/public', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-keenable-title': CLIENT_ID },
    body: JSON.stringify({ query, max_results: count }),
  }, 15_000, signal)
  if (!Array.isArray(data?.results)) throw new Error('keenable 返回格式异常')
  return data.results
    .map((row) => toItem('keenable', row?.title, row?.url, row?.snippet || row?.description || ''))
    .filter(Boolean)
}

/**
 * Firecrawl 匿名搜索（免 key，月额度是公共池）。
 * @param {string} query - 查询。
 * @param {number} count - 请求条数。
 * @param {AbortSignal | undefined} signal - 取消信号。
 * @returns {Promise<object[]>} 统一条目。
 */
export async function searchFirecrawl(query, count, signal) {
  const data = await requestJson('firecrawl', 'https://api.firecrawl.dev/v2/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, limit: count, sources: ['web'], timeout: 20_000 }),
  }, 22_000, signal)
  if (data?.success === false) throw new Error(`firecrawl 业务错误（${cleanText(data?.error ?? data?.message, 80)}）`)
  const rows = data?.data?.web
  if (!Array.isArray(rows)) throw new Error('firecrawl 返回格式异常')
  return rows
    .map((row) => toItem('firecrawl', row?.title, row?.url, row?.description || row?.snippet || ''))
    .filter(Boolean)
}

/**
 * Exa 匿名托管 MCP（web_search_exa）。返回 SSE（event: message / data: {...}），
 * result.content[0].text 里是若干 `Title: / URL: / Published: / Highlights:` 区块。
 * @param {string} query - 查询。
 * @param {number} count - 请求条数。
 * @param {AbortSignal | undefined} signal - 取消信号。
 * @returns {Promise<object[]>} 统一条目。
 */
export async function searchExa(query, count, signal) {
  const timeout = AbortSignal.timeout(20_000)
  const composed = signal === undefined ? timeout : AbortSignal.any([timeout, signal])
  let response
  try {
    response = await fetch('https://mcp.exa.ai/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'user-agent': `${CLIENT_ID}/${CLIENT_VERSION}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: { name: 'web_search_exa', arguments: { query, numResults: count } },
      }),
      signal: composed,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    const code = error?.cause?.code ?? error?.name ?? 'fetch failed'
    throw new Error(timeout.aborted ? 'exa 超时（20000ms）' : `exa 网络错误（${code}）`)
  }
  if (!response.ok) throw new Error(`exa HTTP ${response.status}${response.status === 429 ? ' 限流或匿名额度用尽' : ''}`)
  let raw = ''
  try {
    raw = await response.text()
  } catch {
    throw new Error('exa 读取响应失败')
  }
  let json = null
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data: ')) continue
    try {
      const candidate = JSON.parse(line.slice(6))
      if (candidate?.result !== undefined || candidate?.error !== undefined) {
        json = candidate
        break
      }
    } catch {
      // 忽略无法解析的保活/事件行
    }
  }
  if (json === null) {
    try {
      json = JSON.parse(raw)
    } catch {
      throw new Error('exa 返回格式异常')
    }
  }
  if (json?.error !== undefined && json.error !== null) {
    throw new Error(`exa 业务错误（${cleanText(json.error?.message ?? json.error, 100)}）`)
  }
  const content = json?.result?.content
  if (!Array.isArray(content)) throw new Error('exa 返回格式异常')
  if (json.result?.isError === true) throw new Error(`exa 业务错误（${cleanText(content[0]?.text ?? 'tool error', 100)}）`)
  const text = content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n')
  return text.split(/\n(?=Title:)/).flatMap((block) => {
    const title = block.match(/^Title: (.+)$/m)?.[1] ?? ''
    const url = block.match(/^URL: (\S+)$/m)?.[1] ?? ''
    const highlights = block.split(/^Highlights:\s*$/m)[1] ?? ''
    const item = toItem('exa', title, url, highlights)
    return item === null ? [] : [item]
  })
}

/**
 * Tavily keyless（请求头 x-tavily-access-mode: keyless，无需 API key）。
 * @param {string} query - 查询。
 * @param {number} count - 请求条数。
 * @param {AbortSignal | undefined} signal - 取消信号。
 * @returns {Promise<object[]>} 统一条目。
 */
export async function searchTavily(query, count, signal) {
  const data = await requestJson('tavily', 'https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-tavily-access-mode': 'keyless',
      'user-agent': `${CLIENT_ID}/${CLIENT_VERSION}`,
    },
    body: JSON.stringify({ query, max_results: count, search_depth: 'basic' }),
  }, 15_000, signal)
  if (!Array.isArray(data?.results)) throw new Error('tavily 返回格式异常')
  return data.results
    .map((row) => toItem('tavily', row?.title, row?.url, row?.content || row?.snippet || ''))
    .filter(Boolean)
}

/**
 * npm 包搜索（npmmirror 镜像）。返回 package.json 的 name/version/description/下载量。
 * @param {string} query - 搜索词（可带中文，镜像会分词）。
 * @param {number} count - 条数。
 * @param {AbortSignal | undefined} signal - 取消信号。
 * @returns {Promise<object[]>} 统一条目（engine='npm'）。
 */
export async function searchNpm(query, count, signal) {
  const url = new URL('https://registry.npmmirror.com/-/v1/search')
  url.searchParams.set('text', query)
  url.searchParams.set('size', String(count))
  const data = await requestJson('npm', url.toString(), {
    headers: { accept: 'application/json', 'user-agent': BROWSER_UA },
  }, 12_000, signal)
  if (!Array.isArray(data?.objects)) throw new Error('npm 返回格式异常')
  return data.objects.flatMap((entry) => {
    const pkg = entry?.package
    if (typeof pkg?.name !== 'string' || pkg.name === '') return []
    const version = typeof pkg.version === 'string' ? pkg.version : ''
    const desc = cleanText(pkg.description, 220)
    const downloads = entry?.downloads?.all
    const date = typeof pkg.date === 'string' ? pkg.date.slice(0, 10) : ''
    const meta = [
      version === '' ? '' : `v${version}`,
      typeof downloads === 'number' ? `累计下载 ${downloads}` : '',
      date === '' ? '' : `最近发布 ${date}`,
      typeof pkg.license === 'string' ? pkg.license : '',
    ].filter(Boolean).join(' · ')
    return [{
      title: cleanText(desc === '' ? pkg.name : `${pkg.name} — ${desc}`, 200),
      link: `https://www.npmjs.com/package/${pkg.name}`,
      description: cleanText(meta, 600),
      engine: 'npm',
    }]
  })
}

/**
 * GitHub 仓库搜索（官方 REST，匿名有严格限流）。
 * @param {string} query - 搜索词。
 * @param {number} count - 条数。
 * @param {AbortSignal | undefined} signal - 取消信号。
 * @returns {Promise<object[]>} 统一条目（engine='github'）。
 */
export async function searchGithub(query, count, signal) {
  const url = new URL('https://api.github.com/search/repositories')
  url.searchParams.set('q', query)
  url.searchParams.set('per_page', String(count))
  const data = await requestJson('github', url.toString(), {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': CLIENT_ID,
    },
  }, 12_000, signal)
  if (!Array.isArray(data?.items)) throw new Error('github 返回格式异常')
  return data.items.flatMap((repo) => {
    if (typeof repo?.html_url !== 'string') return []
    const name = String(repo.full_name ?? '')
    const desc = cleanText(repo.description, 200)
    const stars = typeof repo.stargazers_count === 'number' ? repo.stargazers_count : null
    const pushed = typeof repo.pushed_at === 'string' ? repo.pushed_at.slice(0, 10) : ''
    const meta = [
      stars === null ? '' : `★ ${stars}`,
      typeof repo.language === 'string' ? repo.language : '',
      pushed === '' ? '' : `最近推送 ${pushed}`,
      typeof repo.license?.spdx_id === 'string' && repo.license.spdx_id !== 'NOASSERTION' ? repo.license.spdx_id : '',
    ].filter(Boolean).join(' · ')
    return [{
      title: cleanText(desc === '' ? name : `${name} — ${desc}`, 200),
      link: repo.html_url,
      description: cleanText(meta, 600),
      engine: 'github',
    }]
  })
}
