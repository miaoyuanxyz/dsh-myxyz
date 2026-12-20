/**
 * Core host row of dsh-myxyz.
 *
 * What this row adds:
 *  1. Global memory — rules the user maintains in Settings → Memory, injected
 *     into every agent's system prompt (lib/global-memory.js).
 *  2. Bundled skills — nine of them (search discipline, session close-out,
 *     context budgeting, coding discipline, browser CLI, server ops, Douyin
 *     automation, Qinglong scripts, plugin release), registered through the
 *     skill provider seam so they never land in the user's skill directory.
 *  3. Desktop tools (`desktop_*`) over Windows UI Automation (lib/desktop.js).
 *  4. Local vision (`vision_read`) over a local llama.cpp server (lib/vision.js).
 *  5. `reasoning_effort` — read and switch the session's reasoning effort
 *     (lib/effort.js).
 *  6. `web_search_multi` — five keyless AI search sources plus Bing/Baidu,
 *     weighted RRF fusion, per-source diagnostics, and npm/GitHub vertical
 *     search (lib/search.js, lib/search-engines.js, lib/search-keyless.js).
 *  7. Sound and system-notification reminders (lib/notify-sound.js), which
 *     declares its own `webServer` dependency and stays inert without one.
 *
 * The Settings back-end (memory, workspace and installer routes) lives in
 * `web.js` as a second loader row, so this row can activate on profiles that
 * have no web server at all.
 *
 * Every part is optional at runtime: a missing model, a non-Windows platform or
 * an unavailable service drops that one capability and logs why, instead of
 * preventing the bundle from loading. A plugin that cannot load takes the whole
 * harness down on boot, so this rule matters more than any single feature.
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { installGlobalMemoryPrompt } from './lib/global-memory.js'
import { registerDesktopTools } from './lib/desktop.js'
import { registerVisionTools } from './lib/vision.js'
import { registerEffortTools } from './lib/effort.js'
import { registerSearchTools } from './lib/search.js'
import notifySound from './lib/notify-sound.js'

/**
 * Services this row requires. All four ship in `dsh-base`, so the row activates
 * on every profile — including headless, ACP and SDK profiles that have no web
 * server. The Settings back-end lives in `web.js`, which is a separate loader
 * row precisely so that it can require `webServer` without blocking this one.
 */
export const inject = ['systemPrompt', 'tools', 'llm', 'skills']

/** Where the bundled skills live inside this package. */
const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'skills')

/**
 * Rank of a bundled skill. Lower ranks win, so a user's own copy of the same
 * skill (project roots rank 100-300, user roots 400-500) always overrides ours.
 */
const BUNDLED_SKILL_RANK = 600

/**
 * Tool usage notes. A few lines in the system prompt, so the model reaches for
 * the right tool without the user having to spell it out every session.
 * The desktop line is only emitted on Windows, where those tools exist.
 */
function toolHints() {
  const lines = [
    '## dsh-myxyz tools',
    '- `web_search_multi`: prefer it over the built-in `web_search` when you need citable sources. It queries five keyless AI sources concurrently (Exa, Tavily, Keenable, Firecrawl, AnySearch), plus Bing RSS and Baidu, merges them with weighted RRF after URL deduplication, reports each source\'s hit count and failure reason, and returns a citable list (title / url / snippet / engine). Use `source:"npm"` to find packages/DSH plugins and `source:"github"` to find repositories. Follow up with `web_fetch` for page text.',
    '- `vision_read`: reads an image with a local model. Use `mode=ocr` for screenshots and dense text, `mode=ui` for interface elements, `precise=true` when small Chinese text must be exact. If it says the model is missing, point the user at Settings → Local vision.',
    '- `reasoning_effort`: reads and switches this session\'s reasoning effort. Switch only when the route declares the effort; a rejection is final, do not retry it.',
  ]
  if (process.platform === 'win32') {
    lines.push('- `desktop_*`: Windows UI Automation tools. They run on the host and are not constrained by the file sandbox, so confirm with the user before typing into or clicking anything you did not open.')
  }
  return lines.join('\n')
}

/**
 * Parse a SKILL.md frontmatter block.
 * @param {string} raw - File contents.
 * @returns {{ description: string, content: string } | null} Parsed skill or null.
 */
function parseSkill(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (match === null) return null
  const line = /^description:\s*(.+)$/mu.exec(match[1])
  const description = line === null ? '' : line[1].replace(/^['"]|['"]$/gu, '').trim()
  if (description === '') return null
  return { description, content: raw.slice(match[0].length).trim() }
}

/**
 * Expose the skills shipped inside this package to every session.
 *
 * They are registered through the skill provider seam rather than copied into
 * the user's `~/.dsh/skills`, so upgrading or removing the plugin is enough to
 * add or drop them, and nothing is left behind on disk.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {void}
 */
function registerBundledSkills(ctx) {
  const registry = ctx.skills
  if (registry === null || registry === undefined || typeof registry.registerProvider !== 'function') {
    // `skills` is declared in `inject`, so reaching this means the service is
    // mounted but shaped differently than expected. Say so rather than silently
    // shipping a bundle whose skills never appear.
    ctx.logger?.warn?.('dsh-myxyz: skill registry unavailable, bundled skills not registered')
    return
  }

  const cache = new Map()

  /**
   * Read one bundled skill, remembering failures so a broken file is reported once.
   * @param {string} name - Skill directory name.
   * @param {AbortSignal | undefined} signal - Cancellation signal.
   * @returns {Promise<{ kind: 'loaded', description: string, content: string } | { kind: 'failed', error: Error }>} Result.
   */
  async function readSkill(name, signal) {
    const cached = cache.get(name)
    if (cached !== undefined) return cached
    try {
      const raw = await readFile(join(SKILL_ROOT, name, 'SKILL.md'), { encoding: 'utf8', signal })
      const parsed = parseSkill(raw)
      const result = parsed === null
        ? { kind: 'failed', error: new Error(`skill "${name}" has no usable frontmatter`) }
        : { kind: 'loaded', ...parsed }
      cache.set(name, result)
      return result
    } catch (error) {
      const result = { kind: 'failed', error: error instanceof Error ? error : new Error(String(error)) }
      ctx.logger?.warn?.(`dsh-myxyz: bundled skill "${name}" is unavailable: ${result.error.message}`)
      return result
    }
  }

  registry.registerProvider((control) => ({
    name: 'dsh-myxyz',
    async list(options) {
      let names = []
      try {
        const { readdir } = await import('node:fs/promises')
        const entries = await readdir(SKILL_ROOT, { withFileTypes: true })
        names = entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
      } catch {
        names = []
      }
      const candidates = []
      let complete = true
      for (const name of names) {
        const read = await readSkill(name, options?.signal)
        if (read.kind === 'failed') {
          complete = false
          control.invalidate?.()
          continue
        }
        const directory = join(SKILL_ROOT, name)
        candidates.push({
          name,
          description: read.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'dsh-myxyz',
          source: 'bundled',
          rank: BUNDLED_SKILL_RANK,
          resourceBase: { kind: 'directory', path: directory },
          locator: join(directory, 'SKILL.md'),
        })
      }
      return { candidates, complete }
    },
    async get(candidate) {
      const read = await readSkill(candidate.name, undefined)
      if (read.kind === 'failed') return undefined
      const { rank: _rank, locator: _locator, ...summary } = candidate
      return { ...summary, content: read.content }
    },
  }))
}

/** Host half of the bundle. */
export async function apply(ctx) {
  ctx.effect(() => installGlobalMemoryPrompt(ctx), 'dsh-myxyz: global memory prompt')

  registerBundledSkills(ctx)

  // Tool hints: a few lines of text. Failing to add them must not affect the
  // routes registered above.
  try {
    const disposeHints = ctx.systemPrompt.section({
      name: 'myxyz:tool-hints',
      order: 600,
      interpolate: false,
      text: () => toolHints(),
    })
    if (typeof disposeHints === 'function') ctx.effect(() => disposeHints, 'dsh-myxyz: tool hints')
  } catch (error) {
    console.error('[dsh-myxyz] tool hints unavailable:', error?.message ?? error)
  }

  // Sound reminders: failure only loses the chime.
  try {
    await notifySound.apply(ctx, {})
  } catch (error) {
    console.error('[dsh-myxyz] notify sound unavailable:', error?.message ?? error)
  }

  // Desktop tools are optional: a failure must not take the memory routes down.
  try {
    const disposer = await registerDesktopTools(ctx)
    if (typeof disposer === 'function') ctx.effect(() => disposer, 'dsh-myxyz: desktop tools')
  } catch (error) {
    console.error('[dsh-myxyz] desktop tools unavailable:', error?.message ?? error)
  }

  // Local vision: optional, loses only this tool when the runtime is missing.
  try {
    const disposeVision = await registerVisionTools(ctx)
    if (typeof disposeVision === 'function') ctx.effect(() => disposeVision, 'dsh-myxyz: vision tools')
  } catch (error) {
    console.error('[dsh-myxyz] vision tools unavailable:', error?.message ?? error)
  }

  // Reasoning effort: optional, loses only this tool when the llm service is absent.
  try {
    const disposeEffort = registerEffortTools(ctx)
    if (typeof disposeEffort === 'function') ctx.effect(() => disposeEffort, 'dsh-myxyz: reasoning effort tool')
  } catch (error) {
    console.error('[dsh-myxyz] reasoning effort tool unavailable:', error?.message ?? error)
  }

  // Multi-engine search: optional, loses only this tool.
  try {
    const disposeSearch = registerSearchTools(ctx)
    if (typeof disposeSearch === 'function') ctx.effect(() => disposeSearch, 'dsh-myxyz: multi-engine search tool')
  } catch (error) {
    console.error('[dsh-myxyz] multi-engine search tool unavailable:', error?.message ?? error)
  }
}
