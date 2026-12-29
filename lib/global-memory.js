/**
 * Global memory: long-lived rules the user maintains by hand in
 * Settings → Memory, shared by every workspace and every session.
 *
 * Two buckets:
 *  - must      things to always do
 *  - forbidden things never to do
 *
 * Stored in `~/.agents/global-memory.json`, the shared agent-configuration root
 * rather than this plugin's own data directory. Rules are the user's long-lived
 * asset, not plugin state: keeping them outside means uninstalling the plugin
 * does not delete them, and a user migrating from another bundle that wrote the
 * same path keeps every rule instead of silently starting empty.
 * `MYXZ_GLOBAL_MEMORY` overrides the location.
 *
 * Bundled defaults: when neither file exists (a fresh install of this plugin
 * on a new machine), the rules ship inside the package as
 * `lib/default-memory.json` and serve as the initial content, so the plugin
 * works out of the box instead of starting empty. The bundled file is only a
 * seed: an existing user file always wins, nothing is overwritten, and the
 * first edit persists the full set — defaults included — to the user's file.
 *
 * The rules are injected as one global system-prompt section, so edits take
 * effect on the next model request without a restart. `text` is a function,
 * which is what makes that work: the section is rebuilt on every request and
 * re-reads the file (cached by mtime, so hand edits to the JSON are picked up).
 *
 * Writes are atomic (temp file + rename) so a crash mid-write cannot leave a
 * half-parsed rule file that silently disables every rule.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readBody, readJson, sendJson, trusted, writeJson } from './http.js'
import { dataFile } from './paths.js'

/** Memory file: global, does not follow the workspace. */
export const MEMORY_FILE = process.env.MYXZ_GLOBAL_MEMORY
  || join(homedir(), '.agents', 'global-memory.json')

/**
 * Earlier per-plugin location. Consulted only when {@link MEMORY_FILE} is
 * absent, so a profile that used an early build of this bundle rolls forward
 * instead of appearing to have lost its rules.
 */
const LEGACY_MEMORY_FILE = dataFile('global-memory.json')

/**
 * Rules shipped inside this package, used only when the user's file does not
 * exist yet (fresh install). `lib/default-memory.json`.
 */
const BUNDLED_DEFAULTS = new URL('./default-memory.json', import.meta.url)

/** @type {ReturnType<typeof emptyData> | null} Memoised bundled defaults. */
let defaultsCache = null

/**
 * The bundled default rules; malformed or oversized entries are dropped by
 * the same normalisation that guards the user's file.
 * @returns {ReturnType<typeof emptyData>} Default data.
 */
function defaultMemory() {
  if (defaultsCache !== null) return defaultsCache
  let raw
  try {
    raw = JSON.parse(readFileSync(BUNDLED_DEFAULTS, 'utf8'))
  } catch {
    raw = null
  }
  defaultsCache = normalize(raw)
  return defaultsCache
}

/** Route prefix for this feature. */
export const MEMORY_PREFIX = '/dsh-myxyz/api/memory'

/** Longest single rule (characters). */
const MAX_TEXT = 2000

/** Most entries per bucket. */
const MAX_ITEMS = 100

/** Bucket keys. */
const KINDS = ['must', 'forbidden']

/**
 * Empty data.
 * @returns {{ version: number, must: object[], forbidden: object[] }} Empty store.
 */
function emptyData() {
  return { version: 1, must: [], forbidden: [] }
}

/**
 * Coerce whatever is on disk into the documented shape; drop bad entries
 * instead of failing the whole file.
 * @param {unknown} raw - Parsed JSON.
 * @returns {{ version: number, must: object[], forbidden: object[] }} Valid data.
 */
function normalize(raw) {
  const data = emptyData()
  if (typeof raw !== 'object' || raw === null) return data
  for (const kind of KINDS) {
    const list = /** @type {unknown} */ (raw)[kind]
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (typeof entry !== 'object' || entry === null) continue
      const text = typeof entry.text === 'string' ? entry.text.trim() : ''
      if (text === '' || text.length > MAX_TEXT) continue
      if (data[kind].length >= MAX_ITEMS) break
      data[kind].push({
        id: typeof entry.id === 'string' && entry.id !== '' ? entry.id : randomUUID(),
        text,
        updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
      })
    }
  }
  return data
}

/** @type {{ data: ReturnType<typeof emptyData>, mtime: number } | null} */
let cache = null

/**
 * Read the current rules; re-reads when the file mtime changes, so editing the
 * JSON by hand also takes effect.
 * @returns {ReturnType<typeof emptyData>} Current data.
 */
export function readMemory() {
  // Resolve once per read: the preferred path, or the legacy per-plugin file
  // when the preferred one has not been created yet.
  const source = existsSync(MEMORY_FILE) || !existsSync(LEGACY_MEMORY_FILE)
    ? MEMORY_FILE
    : LEGACY_MEMORY_FILE
  let mtime = -1
  try {
    mtime = statSync(source).mtimeMs
  } catch {
    // Neither the user's file nor the legacy per-plugin file exists: a fresh
    // install. Serve the bundled defaults so the plugin carries its rules
    // immediately; the first edit writes them out to the user's file.
    if (!existsSync(MEMORY_FILE) && !existsSync(LEGACY_MEMORY_FILE)) {
      return defaultMemory()
    }
    return emptyData()
  }
  if (cache !== null && cache.mtime === mtime && cache.source === source) return cache.data
  cache = { data: normalize(readJson(source)), mtime, source }
  return cache.data
}

/**
 * Persist and refresh the cache.
 * @param {ReturnType<typeof emptyData>} data - Data to save.
 * @returns {void}
 */
function writeMemory(data) {
  // Always write to the preferred location, even when the data was read from
  // the legacy file: the first edit performs the migration.
  writeJson(MEMORY_FILE, data)
  try {
    cache = { data, mtime: statSync(MEMORY_FILE).mtimeMs, source: MEMORY_FILE }
  } catch {
    cache = null
  }
}

/**
 * Render the section injected into the system prompt; empty when no rule
 * exists, so an unused feature costs no tokens.
 * Errors are swallowed: a broken prompt section would break every answer,
 * which is far worse than losing one rule.
 * @returns {string} Prompt section.
 */
export function renderGlobalMemory() {
  try {
    const data = readMemory()
    if (data.must.length === 0 && data.forbidden.length === 0) return ''
    const lines = [
      '## Global memory (set by the user, applies to every workspace)',
      '',
      'These rules were written by the user in Settings → Memory. Treat them as direct instructions that apply to every workspace, session and task. When they conflict with a workspace document or a passing preference, this section wins.',
    ]
    if (data.must.length > 0) {
      lines.push('', '### Always do')
      data.must.forEach((item, index) => { lines.push(`${index + 1}. ${item.text}`) })
    }
    if (data.forbidden.length > 0) {
      lines.push('', '### Never do')
      data.forbidden.forEach((item, index) => { lines.push(`${index + 1}. ${item.text}`) })
    }
    return lines.join('\n')
  } catch {
    return ''
  }
}

/**
 * Validate one entry.
 * @param {unknown} kind - Bucket.
 * @param {unknown} text - Rule text.
 * @param {ReturnType<typeof emptyData>} data - Current data.
 * @param {string | null} excludeId - Id to exclude when updating.
 * @returns {{ ok: true, text: string } | { ok: false, reason: string }} Result.
 */
function validate(kind, text, data, excludeId) {
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return { ok: false, reason: 'invalid-kind' }
  const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
  if (clean === '') return { ok: false, reason: 'empty' }
  if (clean.length > MAX_TEXT) return { ok: false, reason: 'too-long' }
  if (data[kind].some(item => item.id !== excludeId && item.text === clean)) {
    return { ok: false, reason: 'duplicate' }
  }
  if (data[kind].length >= MAX_ITEMS && excludeId === null) return { ok: false, reason: 'too-many' }
  return { ok: true, text: clean }
}

/**
 * Apply one mutation.
 * @param {Record<string, unknown>} body - Request body.
 * @returns {{ ok: true, data: ReturnType<typeof emptyData> } | { ok: false, reason: string }} Result.
 */
function mutate(body) {
  const data = readMemory()
  const op = body.op
  if (op === 'add') {
    const checked = validate(body.kind, body.text, data, null)
    if (!checked.ok) return checked
    data[body.kind].push({ id: randomUUID(), text: checked.text, updatedAt: Date.now() })
    writeMemory(data)
    return { ok: true, data }
  }
  if (op === 'update') {
    if (typeof body.id !== 'string') return { ok: false, reason: 'not-found' }
    const checked = validate(body.kind, body.text, data, body.id)
    if (!checked.ok) return checked
    const item = data[body.kind].find(entry => entry.id === body.id)
    if (item === undefined) return { ok: false, reason: 'not-found' }
    item.text = checked.text
    item.updatedAt = Date.now()
    writeMemory(data)
    return { ok: true, data }
  }
  if (op === 'remove') {
    if (typeof body.id !== 'string') return { ok: false, reason: 'not-found' }
    let removed = false
    for (const kind of KINDS) {
      const index = data[kind].findIndex(entry => entry.id === body.id)
      if (index >= 0) {
        data[kind].splice(index, 1)
        removed = true
      }
    }
    if (!removed) return { ok: false, reason: 'not-found' }
    writeMemory(data)
    return { ok: true, data }
  }
  if (op === 'replace') {
    // Import: the whole document arrives at once. Anything invalid is dropped.
    const next = normalize(body.data)
    writeMemory(next)
    return { ok: true, data: next }
  }
  return { ok: false, reason: 'invalid-op' }
}

/**
 * Shape one API response.
 * @param {ReturnType<typeof emptyData>} data - Data.
 * @returns {object} Response body.
 */
function payload(data) {
  return { ok: true, must: data.must, forbidden: data.forbidden, file: MEMORY_FILE }
}

/**
 * Mount the memory routes on the host.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {() => void} Disposer.
 */
export function registerMemoryRoutes(ctx) {
  /**
   * Route handler.
   * @param {import('node:http').IncomingMessage} req - Request.
   * @param {import('node:http').ServerResponse} res - Response.
   */
  async function handle(req, res) {
    if (!trusted(req)) {
      sendJson(res, 403, { ok: false, reason: 'forbidden' })
      return
    }
    if (req.method === 'GET') {
      sendJson(res, 200, payload(readMemory()))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, POST' })
      res.end()
      return
    }
    try {
      const raw = (await readBody(req)).toString('utf8')
      const body = JSON.parse(raw === '' ? '{}' : raw)
      if (typeof body !== 'object' || body === null) throw new Error('invalid body')
      const result = mutate(body)
      if (!result.ok) {
        sendJson(res, 400, result)
        return
      }
      sendJson(res, 200, payload(result.data))
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return ctx.webServer.register({
    kind: 'prefix',
    path: MEMORY_PREFIX,
    handler: handle,
    auth: 'required',
  })
}

/**
 * Install the global memory section.
 * order 400: after the deployment persona (0), before plan policy (500) and the
 * tool notes, which is high enough to govern the rest of the request.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {() => void} Disposer.
 */
export function installGlobalMemoryPrompt(ctx) {
  return ctx.systemPrompt.section({
    name: 'myxyz:global-memory',
    order: 400,
    // User text may contain {{...}}; keep it verbatim.
    interpolate: false,
    text: () => renderGlobalMemory(),
  })
}
