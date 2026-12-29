/**
 * Loopback-only control routes for the bundled GitHub proxy.
 *
 * The proxy's DSH-internal routing is always on while the plugin is enabled.
 * These routes manage only the opt-in browser side (system PAC + login
 * autostart). Nothing here is reachable off-loopback: every request passes the
 * same `trusted()` guard as the memory and restart routes.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readBody, readJson, sendJson, trusted } from '../http.js'
import {
  AUTOSTART_SCRIPT_PATH,
  BROWSER_PAC_CONFIG_PATH,
  BROWSER_PAC_SCRIPT_PATH,
  DATA_DIR,
  PLUGIN_STATE_PATH,
  POWERSHELL_EXE,
} from './paths.js'

/** Route prefix for the proxy control endpoints. */
export const GITHUB_PROXY_PREFIX = '/dsh-myxyz/api/github-proxy'

/**
 * Run one of the bundled PowerShell helpers against this plugin's data dir.
 * @param {string} script - Absolute script path.
 * @param {string[]} args - Script arguments, e.g. ['-Action', 'enable'].
 * @returns {{ ok: boolean, stdout: string, stderr: string, error: string | null }} Outcome.
 */
function runScript(script, args) {
  if (!existsSync(script)) {
    return { ok: false, stdout: '', stderr: '', error: `script not found: ${script}` }
  }
  const result = spawnSync(POWERSHELL_EXE, [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', script, ...args, '-DataDir', DATA_DIR,
  ], {
    windowsHide: true,
    timeout: 30000,
    encoding: 'utf8',
  })
  const stdout = result.stdout ?? ''
  const stderr = result.stderr ?? ''
  const ok = !result.error && result.status === 0
  const error = ok
    ? null
    : (result.error?.message ?? (stderr.trim() || stdout.trim() || `exit ${result.status}`))
  return { ok, stdout, stderr, error }
}

/**
 * Current proxy status for the Settings row.
 * @returns {object} Status payload.
 */
export function githubProxyStatus() {
  const supported = process.platform === 'win32'
  const state = readJson(PLUGIN_STATE_PATH)
  const pacConfig = readJson(BROWSER_PAC_CONFIG_PATH)
  let autostartEnabled = false
  let autostartError = null
  if (supported) {
    const result = runScript(AUTOSTART_SCRIPT_PATH, ['-Action', 'status'])
    if (result.ok) autostartEnabled = /^autostart:\s*enabled\b/im.test(result.stdout)
    else autostartError = result.error
  }
  return {
    ok: true,
    supported,
    platform: process.platform,
    routing: {
      policy: state?.policy ?? 'none',
      installed: state?.routing?.installed === true,
      helperRunning: state?.daemon?.running === true,
      warpReady: state?.warp?.ready === true,
      proxyUrl: state?.proxyUrl ?? null,
      lastError: state?.lastError ?? null,
    },
    browser: {
      enabled: pacConfig?.enabled === true,
      applied: state?.browserPac?.applied === true,
      url: state?.browserPac?.url ?? null,
      error: state?.browserPac?.error ?? null,
    },
    autostart: {
      enabled: autostartEnabled,
      error: autostartError,
    },
  }
}

/**
 * Enable or disable the browser side (PAC + login watchdog).
 * @param {'enable-browser' | 'disable-browser'} action - Action.
 * @returns {{ status: number, body: object }} HTTP result.
 */
function changeBrowser(action) {
  if (process.platform !== 'win32') {
    return { status: 400, body: { ok: false, reason: 'windows-only' } }
  }
  if (action === 'enable-browser') {
    const pac = runScript(BROWSER_PAC_SCRIPT_PATH, ['-Action', 'enable'])
    if (!pac.ok) {
      return { status: 500, body: { ok: false, step: 'browser-pac', reason: pac.error } }
    }
    const autostart = runScript(AUTOSTART_SCRIPT_PATH, ['-Action', 'enable'])
    if (!autostart.ok) {
      const rollback = runScript(BROWSER_PAC_SCRIPT_PATH, ['-Action', 'disable'])
      return {
        status: 500,
        body: {
          ok: false,
          step: 'autostart',
          reason: autostart.error,
          rolledBack: rollback.ok,
          rollbackError: rollback.ok ? null : rollback.error,
        },
      }
    }
    return { status: 200, body: { ok: true, message: 'Browser GitHub acceleration enabled.' } }
  }
  if (action === 'disable-browser') {
    const pac = runScript(BROWSER_PAC_SCRIPT_PATH, ['-Action', 'disable'])
    const autostart = runScript(AUTOSTART_SCRIPT_PATH, ['-Action', 'disable'])
    if (!pac.ok || !autostart.ok) {
      return {
        status: 500,
        body: {
          ok: false,
          reason: [pac.error, autostart.error].filter(Boolean).join('; '),
          step: !pac.ok ? 'browser-pac' : 'autostart',
        },
      }
    }
    return { status: 200, body: { ok: true, message: 'Browser GitHub acceleration disabled.' } }
  }
  return { status: 400, body: { ok: false, reason: 'unknown-action' } }
}

/**
 * Mount the proxy control routes on the host.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {() => void} Disposer.
 */
export function registerGithubProxyControl(ctx) {
  /**
   * @param {import('node:http').IncomingMessage} req - Request.
   * @param {import('node:http').ServerResponse} res - Response.
   */
  async function handle(req, res) {
    if (!trusted(req)) {
      sendJson(res, 403, { ok: false, reason: 'forbidden' })
      return
    }
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.replace(/\/+$/u, '')
    if (req.method === 'GET' && (pathname === '/status' || pathname.endsWith('/github-proxy/status'))) {
      sendJson(res, 200, githubProxyStatus())
      return
    }
    if (req.method === 'POST' && (pathname === '/action' || pathname.endsWith('/github-proxy/action'))) {
      try {
        const raw = (await readBody(req)).toString('utf8')
        const body = JSON.parse(raw === '' ? '{}' : raw)
        const result = changeBrowser(body?.action)
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendJson(res, 400, { ok: false, reason: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    sendJson(res, 404, { ok: false, reason: 'not-found' })
  }

  return ctx.webServer.register({
    kind: 'prefix',
    path: GITHUB_PROXY_PREFIX,
    handler: handle,
    auth: 'required',
  })
}
