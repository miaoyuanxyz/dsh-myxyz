/**
 * First-run letter: one dismissible note shown once per letter version.
 *
 * The client renders the letter as an overlay and asks this route whether it
 * should appear. Dismissal is stored under `<dshHome>/myxyz/letter.json` so it
 * survives reloads and follows the user across browser profiles. Bumping
 * LETTER_VERSION shows the updated letter once more.
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readBody, readJson, sendJson, trusted } from './http.js'
import { dataDir } from './paths.js'

/** Bump when the copy changes in a way returning users should see. */
export const LETTER_VERSION = 1

/** Where the dismissed version is remembered. */
export const LETTER_STATE_PATH = join(dataDir(), 'letter.json')

/** Route prefix. */
export const LETTER_PREFIX = '/dsh-myxyz/api/letter'

/**
 * @returns {{ dismissedVersion: number, dismissedAt?: string }} Stored state.
 */
function readState() {
  const value = readJson(LETTER_STATE_PATH)
  if (typeof value !== 'object' || value === null) return { dismissedVersion: 0 }
  const version = Number(value.dismissedVersion)
  return {
    dismissedVersion: Number.isFinite(version) && version >= 0 ? version : 0,
    ...(typeof value.dismissedAt === 'string' ? { dismissedAt: value.dismissedAt } : {}),
  }
}

/**
 * @param {object} state - State to persist.
 */
function writeState(state) {
  mkdirSync(dirname(LETTER_STATE_PATH), { recursive: true })
  const tmp = `${LETTER_STATE_PATH}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(tmp, LETTER_STATE_PATH)
}

/**
 * Mount the letter routes on the host.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {() => void} Disposer.
 */
export function registerLetterRoutes(ctx) {
  /**
   * @param {import('node:http').IncomingMessage} req - Request.
   * @param {import('node:http').ServerResponse} res - Response.
   */
  async function handle(req, res) {
    if (!trusted(req)) {
      sendJson(res, 403, { ok: false, reason: 'forbidden' })
      return
    }
    if (req.method === 'GET') {
      const state = readState()
      sendJson(res, 200, {
        ok: true,
        version: LETTER_VERSION,
        show: state.dismissedVersion < LETTER_VERSION,
      })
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
      const version = Number(body?.version)
      if (!Number.isFinite(version) || version < 1) throw new Error('invalid version')
      if (version !== LETTER_VERSION) {
        // A stale tab dismissed an older/newer letter; acknowledge without
        // overwriting the current version's state.
        sendJson(res, 200, { ok: true, version: LETTER_VERSION })
        return
      }
      writeState({ dismissedVersion: LETTER_VERSION, dismissedAt: new Date().toISOString() })
      sendJson(res, 200, { ok: true, version: LETTER_VERSION })
    } catch (error) {
      sendJson(res, 400, { ok: false, reason: error instanceof Error ? error.message : String(error) })
    }
  }

  return ctx.webServer.register({
    kind: 'prefix',
    path: LETTER_PREFIX,
    handler: handle,
    auth: 'required',
  })
}
