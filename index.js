/**
 * Core host row of dsh-myxyz.
 *
 * What this row adds:
 *  1. Global memory — rules the user maintains in Settings → Global memory,
 *     injected into every agent's system prompt (lib/global-memory.js).
 *  2. Bundled skills: `session-handoff` handles the numeric shortcuts (`4`
 *     settles weighted experience into the current workspace, `6` turns a
 *     proven flow into a skill, `7` chats with locating relevant experience
 *     first). `context-budget` and `ponytail` add self-contained method skills.
 *  3. Sound and system-notification reminders (lib/notify-sound.js), which
 *     declares its own `webServer` dependency and stays inert without one.
 *  4. GitHub-only egress proxy (lib/github-proxy/index.js). Windows only, and
 *     optional at runtime: a failure here never blocks the rest of the plugin.
 *
 * The Settings back-end (memory, letter, restart and proxy control routes)
 * lives in `web.js` as a second loader row, so this row can activate on
 * profiles that have no web server at all.
 *
 * Every part is optional at runtime: an unavailable service, helper or file
 * drops that one capability and logs why, instead of preventing the bundle from
 * loading. A plugin that cannot load takes the whole harness down on boot, so
 * this rule matters more than any single feature.
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { installGlobalMemoryPrompt } from './lib/global-memory.js'
import notifySound from './lib/notify-sound.js'
import { startGithubProxy } from './lib/github-proxy/index.js'

/**
 * Services this row requires. All four ship in `dsh-base`, so the row activates
 * on every profile — including headless, ACP and SDK profiles that have no web
 * server. The Settings back-end lives in `web.js`, which is a separate loader
 * row precisely so that it can require `webServer` without blocking this one.
 */
export const inject = ['systemPrompt', 'tools', 'llm', 'skills']

/** Where the bundled skill lives inside this package. */
const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'skills')

/**
 * Rank of a bundled skill. Lower ranks win, so a user's own copy of the same
 * skill (project roots rank 100-300, user roots 400-500) always overrides ours.
 */
const BUNDLED_SKILL_RANK = 600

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
    let result
    try {
      const raw = await readFile(join(SKILL_ROOT, name, 'SKILL.md'), { encoding: 'utf8', signal })
      const parsed = parseSkill(raw)
      result = parsed === null
        ? { kind: 'failed', error: new Error(`skill "${name}" has no usable frontmatter`) }
        : { kind: 'loaded', ...parsed }
    } catch (error) {
      // A cancelled list must not turn into a permanent "failed" cache entry.
      if (signal?.aborted) return { kind: 'failed', error: error instanceof Error ? error : new Error(String(error)) }
      result = { kind: 'failed', error: error instanceof Error ? error : new Error(String(error)) }
    }
    cache.set(name, result)
    if (result.kind === 'failed') {
      ctx.logger?.warn?.(`dsh-myxyz: bundled skill "${name}" is unavailable: ${result.error.message}`)
    }
    return result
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

  // Sound reminders: failure only loses the chime.
  try {
    await notifySound.apply(ctx, {})
  } catch (error) {
    console.error('[dsh-myxyz] notify sound unavailable:', error?.message ?? error)
  }

  // GitHub-only proxy: Windows only. The DSH-internal routing starts with the
  // plugin; browser PAC and login autostart stay opt-in through Settings.
  if (process.platform === 'win32') {
    try {
      const handle = await startGithubProxy()
      if (handle && typeof handle.dispose === 'function') {
        ctx.effect(() => handle.dispose, 'dsh-myxyz: github proxy')
      }
    } catch (error) {
      console.error('[dsh-myxyz] github proxy unavailable:', error?.message ?? error)
    }
  }
}
