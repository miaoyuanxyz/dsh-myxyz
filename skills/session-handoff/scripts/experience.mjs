#!/usr/bin/env node
// 经验库权重的轻量工具：按权重取前几条 / 记录一次真正用上的经验。
// 只读写当前工作区的 经验库.md，不联网、不改其它文件。
import { readFile, writeFile, rename } from 'node:fs/promises'
import { dirname, basename, join } from 'node:path'

const HELP = `用法：
  node experience.mjs top [--file 经验库.md] [--query "关键词|另一组 关键词"] [--limit 3] [--min-weight 2]
  node experience.mjs use [--file 经验库.md] --topic "标题里的关键词" [--date YYYY-MM-DD] [--pin 1-5]
  node experience.mjs set [--file 经验库.md] --topic "标题里的关键词" --weight 1-5
  node experience.mjs list [--file 经验库.md] [--min-weight 1]
  node experience.mjs seed [--file 经验库.md]

top  只读。先按查询过滤（空格=同时包含，| = 任一组），再按 权重→匹配度→最近使用→日期 排序，只输出前几条。
use  只在某条经验真的帮到本次任务后调用一次：用数 +1，并更新权重与最近使用日期。
     权重随实际使用提升：用 2 次→3，4 次→4，7 次→5；--pin 可手动钉住 1-5。
set  只调权重（1-5），不动「用」数和最近使用日期；用于初次校准或用户明确说重要/不再重要时。
list 只读。按权重→日期列出条目标题与权重元数据，可用 --min-weight 只看重点。
seed 给旧经验库补齐可见的元数据（权重 2、用 0、最近 —），已有元数据的条目不动。
     元数据写在条目标题下一行：> 权重 2 · 用 0 · 最近 2026-12-29（没有这行时按权重 2、用 0 处理）。`

function parseArgs(argv) {
  const [cmd, ...rest] = argv
  const opts = {}
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '--help' || arg === '-h') { opts.help = true; continue }
    if (!arg.startsWith('--')) throw new Error(`不认识的参数：${arg}`)
    const key = arg.slice(2)
    const value = rest[++i]
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} 缺少值`)
    opts[key] = value
  }
  return { cmd, opts }
}

function localDate() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function parseEntries(raw) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const heads = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^## (\d{4}-\d{2}-\d{2}) · (.+?)\s*$/.exec(lines[i])
    if (m) heads.push({ line: i, date: m[1], title: m[2].trim() })
  }
  const entries = heads.map((h, idx) => {
    const end = idx + 1 < heads.length ? heads[idx + 1].line : lines.length
    let metaLine = -1
    let weight = 2
    let uses = 0
    let last = ''
    for (let i = h.line + 1; i < end; i++) {
      const m = /^> 权重 (\d) · 用 (\d+) · 最近 (—|\d{4}-\d{2}-\d{2})\s*$/.exec(lines[i])
      if (m) {
        metaLine = i
        weight = Math.min(5, Math.max(1, Number(m[1])))
        uses = Number(m[2])
        last = m[3] === '—' ? '' : m[3]
        break
      }
    }
    const text = lines.slice(h.line, end).join('\n').trimEnd()
    return { ...h, end, metaLine, weight, uses, last, text }
  })
  return { eol, lines, entries }
}

function parseQuery(query) {
  const text = (query ?? '').trim()
  if (text === '') return []
  return text.split('|').map(group => group.trim().split(/\s+/).filter(Boolean)).filter(group => group.length > 0)
}

function matchEntry(entry, groups) {
  if (groups.length === 0) return { ok: true, groupHits: 0, titleHits: 0 }
  const hay = `${entry.title}\n${entry.text}`.toLowerCase()
  const title = entry.title.toLowerCase()
  let groupHits = 0
  let titleHits = 0
  for (const terms of groups) {
    if (terms.every(term => hay.includes(term.toLowerCase()))) {
      groupHits += 1
      for (const term of terms) if (title.includes(term.toLowerCase())) titleHits += 1
    }
  }
  return { ok: groupHits > 0, groupHits, titleHits }
}

function cmp(a, b) {
  if (a.entry.weight !== b.entry.weight) return b.entry.weight - a.entry.weight
  if (a.match.groupHits !== b.match.groupHits) return b.match.groupHits - a.match.groupHits
  if (a.match.titleHits !== b.match.titleHits) return b.match.titleHits - a.match.titleHits
  if (a.entry.last !== b.entry.last) return a.entry.last < b.entry.last ? 1 : -1
  if (a.entry.date !== b.entry.date) return a.entry.date < b.entry.date ? 1 : -1
  return a.entry.title.localeCompare(b.entry.title, 'zh-Hans-CN')
}

async function readBook(file) {
  const path = file
  const raw = await readFile(path, 'utf8')
  return { path, raw, ...parseEntries(raw) }
}

async function cmdTop(opts) {
  const book = await readBook(opts.file ?? '经验库.md')
  const limit = Math.max(1, Number(opts.limit ?? 3) || 3)
  const minWeight = Number(opts['min-weight'] ?? 2)
  const groups = parseQuery(opts.query)
  const ranked = []
  for (const entry of book.entries) {
    if (entry.weight < minWeight) continue
    const match = matchEntry(entry, groups)
    if (match.ok) ranked.push({ entry, match })
  }
  ranked.sort(cmp)
  if (ranked.length === 0) {
    console.log(`没有匹配的经验（经验库共 ${book.entries.length} 条${groups.length ? '，本查询要求全部关键词同时出现' : ''}）。`)
    return
  }
  const shown = ranked.slice(0, limit)
  for (const { entry } of shown) console.log(`${entry.text}\n`)
  console.log(`--- 命中 ${ranked.length} 条，显示前 ${shown.length} 条；排序：权重→匹配度→最近使用→日期`)
  const rest = ranked.slice(limit, limit + 10)
  if (rest.length > 0) {
    console.log(`其余命中（只列标题，按需再读）：`)
    for (const { entry } of rest) console.log(`- [权重 ${entry.weight}] ${entry.date} · ${entry.title}${entry.last ? `（最近 ${entry.last}）` : ''}`)
    if (ranked.length > limit + rest.length) console.log(`- ……还有 ${ranked.length - limit - rest.length} 条`)
  }
}

async function cmdUse(opts) {
  const topic = (opts.topic ?? '').trim()
  if (!topic) throw new Error('use 需要 --topic "标题里的关键词"')
  const date = opts.date ?? localDate()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date 必须是 YYYY-MM-DD')
  const book = await readBook(opts.file ?? '经验库.md')
  const matches = book.entries.filter(e => e.title.toLowerCase().includes(topic.toLowerCase()))
  if (matches.length === 0) throw new Error(`没有标题包含「${topic}」的经验`)
  if (matches.length > 1) {
    throw new Error(`「${topic}」匹配到 ${matches.length} 条，请写得更具体：\n` + matches.map(e => `- ${e.date} · ${e.title}`).join('\n'))
  }
  const entry = matches[0]
  let pin = null
  if (opts.pin !== undefined) {
    pin = Number(opts.pin)
    if (!Number.isInteger(pin) || pin < 1 || pin > 5) throw new Error('--pin 必须是 1-5')
  }
  const oldWeight = entry.weight
  const oldUses = entry.uses
  const newUses = oldUses + 1
  const autoWeight = newUses >= 7 ? 5 : newUses >= 4 ? 4 : newUses >= 2 ? 3 : 2
  const newWeight = pin !== null ? pin : Math.max(oldWeight, autoWeight)
  const meta = `> 权重 ${newWeight} · 用 ${newUses} · 最近 ${date}`
  const lines = book.lines
  if (entry.metaLine >= 0) lines[entry.metaLine] = meta
  else lines.splice(entry.line + 1, 0, meta)
  const out = lines.join('\n').replace(/\n/g, book.eol)
  const tmp = join(dirname(book.path), `.${basename(book.path)}.${process.pid}.tmp`)
  await writeFile(tmp, out.endsWith(book.eol) ? out : out + book.eol, 'utf8')
  await rename(tmp, book.path)
  console.log(`已记一次：${entry.title} | 权重 ${oldWeight}→${newWeight} · 用 ${oldUses}→${newUses} · 最近 ${date}`)
}

async function cmdSeed(opts) {
  const book = await readBook(opts.file ?? '经验库.md')
  const lines = [...book.lines]
  let added = 0
  for (let idx = book.entries.length - 1; idx >= 0; idx--) {
    const entry = book.entries[idx]
    if (entry.metaLine < 0) {
      lines.splice(entry.line + 1, 0, '> 权重 2 · 用 0 · 最近 —')
      added += 1
    }
  }
  if (added > 0) {
    const out = lines.join('\n').replace(/\n/g, book.eol)
    const tmp = join(dirname(book.path), `.${basename(book.path)}.${process.pid}.tmp`)
    await writeFile(tmp, out.endsWith(book.eol) ? out : out + book.eol, 'utf8')
    await rename(tmp, book.path)
  }
  console.log(`已补权重元数据 ${added} 条（已有 ${book.entries.length - added} 条，共 ${book.entries.length} 条）`)
}

async function cmdSet(opts) {
  const topic = (opts.topic ?? '').trim()
  if (!topic) throw new Error('set 需要 --topic "标题里的关键词"')
  const weight = Number(opts.weight)
  if (!Number.isInteger(weight) || weight < 1 || weight > 5) throw new Error('--weight 必须是 1-5 的整数')
  const book = await readBook(opts.file ?? '经验库.md')
  const matches = book.entries.filter(e => e.title.toLowerCase().includes(topic.toLowerCase()))
  if (matches.length === 0) throw new Error(`没有标题包含「${topic}」的经验`)
  if (matches.length > 1) {
    throw new Error(`「${topic}」匹配到 ${matches.length} 条，请写得更具体：\n` + matches.map(e => `- ${e.date} · ${e.title}`).join('\n'))
  }
  const entry = matches[0]
  const oldWeight = entry.weight
  const meta = `> 权重 ${weight} · 用 ${entry.uses} · 最近 ${entry.last === '' ? '—' : entry.last}`
  const lines = book.lines
  if (entry.metaLine >= 0) lines[entry.metaLine] = meta
  else lines.splice(entry.line + 1, 0, meta)
  const out = lines.join('\n').replace(/\n/g, book.eol)
  const tmp = join(dirname(book.path), `.${basename(book.path)}.${process.pid}.tmp`)
  await writeFile(tmp, out.endsWith(book.eol) ? out : out + book.eol, 'utf8')
  await rename(tmp, book.path)
  console.log(`已设权重：${entry.title} | 权重 ${oldWeight}→${weight}（「用」${entry.uses}、最近 ${entry.last || '—'} 不变）`)
}

async function cmdList(opts) {
  const book = await readBook(opts.file ?? '经验库.md')
  const minWeight = Math.min(5, Math.max(1, Number(opts['min-weight'] ?? 1) || 1))
  const rows = book.entries
    .filter(e => e.weight >= minWeight)
    .sort((a, b) => b.weight - a.weight || (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  for (const entry of rows) {
    console.log(`[权重 ${entry.weight}] ${entry.date} · ${entry.title}（用 ${entry.uses}${entry.last ? ` · 最近 ${entry.last}` : ''}）`)
  }
  const counts = [1, 2, 3, 4, 5].map(w => `${w}:${book.entries.filter(e => e.weight === w).length}`).join(' ')
  console.log(`--- 共 ${book.entries.length} 条，权重分布 ${counts}；显示 >=${minWeight} 的 ${rows.length} 条`)
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2))
  if (opts.help || !cmd || cmd === '--help' || cmd === '-h') { console.log(HELP); return }
  if (cmd === 'top') return cmdTop(opts)
  if (cmd === 'use') return cmdUse(opts)
  if (cmd === 'seed') return cmdSeed(opts)
  if (cmd === 'set') return cmdSet(opts)
  if (cmd === 'list') return cmdList(opts)
  throw new Error(`不认识的子命令：${cmd}`)
}

main().catch((error) => {
  console.error(`experience: ${error.message}`)
  console.error('用 --help 看用法')
  process.exitCode = 1
})
