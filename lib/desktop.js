/**
 * Desktop control for the local kit: the parts of dsh-windows-mcp / Windows-MCP
 * that the Harness has no built-in tool for, implemented without a Python
 * service and without a native npm module.
 *
 * Each tool spawns a PowerShell host (pwsh 7 when installed, Windows
 * PowerShell 5.1 as the always-present fallback) with
 * lib/desktop/worker.ps1, hands it one base64 JSON request and decodes one
 * base64 JSON answer. UI Automation, screenshots, mouse and keyboard all come
 * from .NET / user32, so there is nothing to install.
 *
 * What is deliberately NOT ported: Process, Registry, Clipboard, display
 * inventory and "wait a bit" all exist in the pwsh tool, and browser DOM
 * scraping is covered by the bundled Playwright MCP.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineToolLocal } from './define-tool.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORKER = join(HERE, 'desktop', 'worker.ps1')
const PWSH7 = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const SYSTEM_PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const DEFAULT_SHOT_DIR = join(tmpdir(), 'dsh-myxyz-desktop')
const MAX_REFS = 4000
const MAX_NODES = 800
const MAX_DEPTH = 24

/** Raised when a snapshot ref is older than the cache knows about. */
class StaleRefError extends Error {}

/**
 * PowerShell host that every call runs through. `Config.powershellPath` wins;
 * otherwise prefer pwsh 7 when installed (worker.ps1 is UTF-8 with BOM and
 * was verified against both hosts: windows / snapshot / screenshot behave
 * identically), then the in-box 5.1 host, which always ships UIAutomation.
 * @param {string | undefined} configured - value from the plugin config.
 * @returns {string} absolute executable path.
 */
function powershellFor(configured) {
  if (typeof configured === 'string' && configured !== '' && isAbsolute(configured)) return configured
  if (existsSync(PWSH7)) return PWSH7
  if (existsSync(SYSTEM_PS)) return SYSTEM_PS
  return 'powershell.exe'
}

/**
 * Run one worker action. Never throws for an action-level failure: the
 * worker's own `{ ok: false, error }` answer is turned into an Error so the
 * tool result carries the reason.
 * @param {string} exe - powershell executable.
 * @param {string} action - worker action name.
 * @param {object} payload - request object.
 * @param {number} timeoutMs - hard cap for the child process.
 * @returns {Promise<object>} the action's `data` field.
 */
function runWorker(exe, action, payload, timeoutMs) {
  const request = Buffer.from(JSON.stringify(payload ?? {}), 'utf8').toString('base64')
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', WORKER, '-Action', action, '-Request', request,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error(`desktop ${action} timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`could not start ${exe}: ${error.message}`))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const raw = stdout.trim()
      if (raw === '') {
        const tail = stderr.trim().split(/\r?\n/).slice(-4).join(' | ')
        reject(new Error(`desktop ${action} returned nothing (exit ${code})${tail === '' ? '' : `: ${tail}`}`))
        return
      }
      let answer
      try {
        answer = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
      } catch {
        const tail = raw.slice(-400)
        reject(new Error(`desktop ${action} returned unreadable output: ${tail}`))
        return
      }
      if (answer.ok !== true) {
        reject(new Error(`${action}: ${answer.error ?? 'unknown failure'}${answer.line ? ` (worker line ${answer.line})` : ''}`))
        return
      }
      resolve(answer.data)
    })
  })
}

/**
 * Serialise worker calls: two overlapping calls would fight over the shared
 * mouse cursor and the foreground window.
 * @returns {(task: () => Promise<unknown>) => Promise<unknown>} queued runner.
 */
function serialQueue() {
  let tail = Promise.resolve()
  return (task) => {
    const next = tail.then(task, task)
    tail = next.catch(() => void 0)
    return next
  }
}

/**
 * Render the windows action as one line per window.
 * @param {object} data - worker payload.
 * @returns {string} model-facing text.
 */
function formatWindows(data) {
  const lines = data.windows.map((w) => {
    const flags = [w.foreground ? 'foreground' : '', w.minimized ? 'minimized' : '', w.visible ? '' : 'hidden']
      .filter((f) => f !== '').join(',')
    const rect = w.rect === null ? 'rect=?' : `rect=${w.rect.left},${w.rect.top},${w.rect.width},${w.rect.height}`
    return `#${w.hwnd} "${w.title}" class=${w.className} proc=${w.process} pid=${w.pid} ${rect}${flags === '' ? '' : ` (${flags})`}`
  })
  return [`${data.count} top-level window(s):`, ...lines].join('\n')
}

/** Role labels worth a flag in the tree text. */
const EDITABLE_ROLES = new Set(['Edit', 'Document', 'TextArea'])

export function registerDesktopTools(ctx, config) {
  // These tools drive Windows UI Automation through the in-box PowerShell 5.1
  // host. On any other platform there is nothing to register, and pretending
  // otherwise would leave nine tools that fail on first use.
  if (process.platform !== 'win32') return Promise.resolve(() => {})
  // 不要 import '@deepseek-ai/dsh-tools'：本包是 link 进来的目录，没有 node_modules，
  // 动态 import 会 ERR_MODULE_NOT_FOUND；原来的 `.catch(() => (spec) => spec)` 会把未转换的
  // 参数 DSL 直接交给 registry，而 assertSupportedJsonSchema 不接受「属性上的 required: true」，
  // 于是 9 个工具全部注册失败、静默消失。改用 lib/define-tool.js 的本地实现。
  const define = Promise.resolve(defineToolLocal)
  return define.then((defineTool) => {
    const registered = []
    const mark = () => {}
    const exe = powershellFor(config?.powershellPath)
    const shotDir = typeof config?.screenshotDir === 'string' && config.screenshotDir !== ''
      ? config.screenshotDir
      : DEFAULT_SHOT_DIR
    const enqueue = serialQueue()
    /** @type {Map<string, {rid: number[], hwnd: number, rect: object, label: string}>} */
    const refs = new Map()
    let nextRef = 1

    const call = (action, payload, timeoutMs = 20000) => enqueue(() => runWorker(exe, action, payload, timeoutMs))

    /**
     * Turn a snapshot's runtime ids into short refs and remember them.
     * @param {object[]} nodes - worker nodes in document order.
     * @param {number} hwnd - owning top-level window.
     * @returns {string} tree text.
     */
    function formatTree(nodes, hwnd) {
      const lines = []
      for (const node of nodes) {
        const ref = `e${nextRef++}`
        refs.set(ref, { rid: node.rid, hwnd, rect: node.rect, label: `${node.role} "${node.name}"` })
        const flags = []
        if (EDITABLE_ROLES.has(node.role)) flags.push('editable')
        if (node.focused) flags.push('focused')
        if (!node.enabled) flags.push('disabled')
        if (node.offscreen) flags.push('offscreen')
        if (node.offscreen || node.rect.width <= 0 || node.rect.height <= 0) flags.push('no-rect')
        const name = node.name === '' ? '' : ` "${node.name}"`
        const value = node.value === null || node.value === undefined || node.value === ''
          ? ''
          : ` value="${String(node.value).replace(/\r?\n/g, ' ')}"`
        const id = node.automationId === '' ? '' : ` id=${node.automationId}`
        const rect = ` @${node.rect.left},${node.rect.top} ${node.rect.width}x${node.rect.height}`
        lines.push(`${'  '.repeat(node.depth)}@${ref} ${node.role}${name}${value}${id}${rect}${flags.length === 0 ? '' : ` [${flags.join(',')}]`}`)
      }
      while (refs.size > MAX_REFS) {
        const oldest = refs.keys().next().value
        refs.delete(oldest)
      }
      return lines.join('\n')
    }

    /**
     * Resolve a tool argument ref into the coordinates the worker expects.
     * @param {string} ref - `@e12` or `e12`.
     * @returns {{rid: number[], hwnd: number, rect: object}} worker arguments.
     */
    function resolveRef(ref) {
      const key = String(ref).replace(/^@/, '')
      const hit = refs.get(key)
      if (hit === undefined) throw new StaleRefError(`unknown ref @${key}; run desktop_snapshot again to get current refs`)
      return { rid: hit.rid, hwnd: hit.hwnd, rect: hit.rect }
    }

    /**
     * Common point/ref argument handling for click, type, scroll and drag.
     * @param {object} args - tool arguments.
     * @returns {object} worker target fields.
     */
    function targetOf(args) {
      if (typeof args.ref === 'string' && args.ref !== '') return resolveRef(args.ref)
      if (typeof args.x === 'number' && typeof args.y === 'number') return { x: args.x, y: args.y }
      throw new Error('give ref (from desktop_snapshot) or both x and y')
    }

    ctx.tools.register(defineTool({
      name: 'desktop_windows',
      description: 'List top-level desktop windows (handle, title, class, process, rect, foreground/minimized) so you can pick one by name for the other desktop_* tools.',
      parameters: {
        filter: { type: 'string', description: 'Only keep windows whose title, class or process matches this regular expression (case-insensitive).' },
        includeMinimized: { type: 'boolean', description: 'Keep minimized windows. Defaults to true.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const data = await call('windows', {})
        let windows = data.windows
        if (args.includeMinimized === false) windows = windows.filter((w) => !w.minimized)
        if (typeof args.filter === 'string' && args.filter !== '') {
          const rx = new RegExp(args.filter, 'iu')
          windows = windows.filter((w) => rx.test(w.title) || rx.test(w.className) || rx.test(w.process))
        }
        return { text: formatWindows({ windows, count: windows.length }) }
      },
      presentCall: () => ({ card: 'generic', title: 'List desktop windows', kind: 'read' }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_snapshot',
      description: 'Read a window\'s UI Automation tree as indented text with @ref ids, so you can click or type into named controls instead of guessing coordinates. Without args it snapshots the foreground window; pass window to pick another one.',
      parameters: {
        window: { type: 'string', description: 'Window selector: handle from desktop_windows, exact title, or a regular expression matched against title, class and process. Defaults to the foreground window.' },
        depth: { type: 'integer', description: `Maximum tree depth to walk (default 8, max ${MAX_DEPTH}).` },
        maxNodes: { type: 'integer', description: `Maximum nodes to return (default 250, max ${MAX_NODES}).` },
        text: { type: 'boolean', description: 'Also return every readable string in the window (document bodies, list items, labels) — useful when the tree alone is too coarse.' },
        includeOffscreen: { type: 'boolean', description: 'Keep elements outside the visible area. Defaults to false.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const depth = Math.min(Math.max(Number(args.depth ?? 8), 1), MAX_DEPTH)
        const maxNodes = Math.min(Math.max(Number(args.maxNodes ?? 250), 1), MAX_NODES)
        const data = await call('snapshot', {
          selector: args.window,
          maxDepth: depth,
          maxNodes,
          text: args.text === true,
          includeOffscreen: args.includeOffscreen === true,
        })
        const head = data.window === null
          ? 'desktop root (all top-level windows)'
          : `#${data.window.hwnd} "${data.window.title}" class=${data.window.className} proc=${data.window.process}`
        if (data.minimized === true) return { text: `${head}\nwindow is minimized; restore it (or use desktop_wait) before snapshotting` }
        const tree = formatTree(data.nodes, data.window === null ? 0 : data.window.hwnd)
        const footer = data.truncated ? `\n(tree truncated at ${maxNodes} nodes; raise maxNodes or pass window to narrow it)` : ''
        const textSection = Array.isArray(data.text) && data.text.length > 0
          ? `\n\nwindow text:\n${data.text.slice(0, 400).join('\n')}`
          : ''
        return { text: `${head}\n${tree}${footer}${textSection}` }
      },
      presentCall: () => ({ card: 'generic', title: 'Snapshot desktop UI', kind: 'read' }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_screenshot',
      description: 'Capture the screen, one window or a region to a PNG file and return its path. Use it when the text tree cannot answer what is on screen; the image is a file the user can open.',
      parameters: {
        mode: { type: 'string', enum: ['screen', 'window', 'region'], description: 'What to capture. Defaults to screen (the whole virtual desktop).' },
        window: { type: 'string', description: 'Window selector for mode=window (handle, exact title or regular expression).' },
        region: { type: 'array', items: { type: 'integer' }, description: 'For mode=region: [left, top, right, bottom] in screen pixels.' },
        path: { type: 'string', description: 'Absolute PNG path to write. Defaults to a timestamped file in the kit screenshot directory.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const mode = args.mode ?? 'screen'
        let path = args.path
        if (typeof path !== 'string' || path === '') {
          mkdirSync(shotDir, { recursive: true })
          const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
          path = join(shotDir, `desktop-${stamp}.png`)
        }
        const data = await call('screenshot', { mode, path, selector: args.window, region: args.region }, 25000)
        const monitors = data.monitors.map((m) => `${m.device} ${m.bounds.join(',')}${m.primary ? ' (primary)' : ''}`).join('; ')
        const target = data.window === null ? '' : `\nwindow: #${data.window.hwnd} "${data.window.title}"`
        return { text: `captured ${data.mode} ${data.rect.join(',')} -> ${data.path}\nmonitors: ${monitors}${target}\ncursor: ${data.cursor.x},${data.cursor.y}` }
      },
      presentCall: () => ({ card: 'generic', title: 'Desktop screenshot', kind: 'read' }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_click',
      description: 'Click a control by @ref from desktop_snapshot, or at absolute screen coordinates. Raises the owning window first and reports the point it actually used.',
      parameters: {
        ref: { type: 'string', description: 'Control ref from desktop_snapshot, e.g. @e12.' },
        x: { type: 'number', description: 'Screen x when clicking a raw point.' },
        y: { type: 'number', description: 'Screen y when clicking a raw point.' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button. Defaults to left.' },
        double: { type: 'boolean', description: 'Double-click instead of a single click.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const target = targetOf(args)
        const data = await call('click', { ...target, button: args.button ?? 'left', count: args.double === true ? 2 : 1 })
        const stale = data.stale ? ' (ref was stale; clicked its last known rectangle)' : ''
        return { text: `clicked ${data.button}${data.count === 2 ? ' twice' : ''} at ${data.x},${data.y}${stale}` }
      },
      presentCall: (args) => ({
        card: 'generic',
        title: args.double === true ? 'Double-click' : `Click ${args.button ?? 'left'}`,
        kind: 'other',
      }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_type',
      description: 'Type text into a window: clicks the given @ref first (or types into whatever has focus), sends the real keyboard events, and can press Enter afterwards. Non-ASCII text works.',
      parameters: {
        text: { type: 'string', required: true, description: 'Text to type. Newlines press Enter.' },
        ref: { type: 'string', description: 'Field ref from desktop_snapshot; the field is clicked before typing.' },
        x: { type: 'number', description: 'Screen x to click before typing, when no ref is given.' },
        y: { type: 'number', description: 'Screen y to click before typing, when no ref is given.' },
        submit: { type: 'boolean', description: 'Press Enter after typing.' },
        mode: { type: 'string', enum: ['type', 'paste'], description: 'type sends key events (default); paste goes through the clipboard, which some rich editors need.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const hasTarget = (typeof args.ref === 'string' && args.ref !== '')
          || (typeof args.x === 'number' && typeof args.y === 'number')
        const target = hasTarget ? targetOf(args) : {}
        const data = await call('type', {
          text: args.text,
          ...target,
          mode: args.mode ?? 'type',
          submit: args.submit === true,
        })
        return { text: `typed ${data.typed} char(s) via ${data.mode}${data.submitted ? ', then Enter' : ''}` }
      },
      presentCall: () => ({ card: 'generic', title: 'Type on desktop', kind: 'other' }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_key',
      description: 'Press one key or a chord on the desktop, e.g. "enter", "esc", "ctrl+shift+esc", "win+r", "alt+f4", "alt+tab".',
      parameters: {
        keys: { type: 'string', required: true, description: 'Key or chord: modifiers and a key joined by "+", such as "ctrl+c".' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const data = await call('key', { keys: args.keys })
        return { text: `pressed ${data.keys}` }
      },
      presentCall: (args) => ({ card: 'generic', title: `Press ${args.keys}`, kind: 'other' }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_scroll',
      description: 'Scroll the window under a point (or under the given @ref) with the mouse wheel.',
      parameters: {
        ref: { type: 'string', description: 'Element ref to scroll over, from desktop_snapshot.' },
        x: { type: 'number', description: 'Screen x to scroll over.' },
        y: { type: 'number', description: 'Screen y to scroll over.' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Scroll direction. Defaults to down.' },
        amount: { type: 'integer', description: 'Wheel notches (default 3).' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const target = targetOf(args)
        const data = await call('scroll', {
          ...target,
          direction: args.direction ?? 'down',
          amount: Number(args.amount ?? 3),
        })
        return { text: `scrolled ${data.scrolled} ${data.amount} notch(es) at ${data.x},${data.y}` }
      },
      presentCall: () => ({ card: 'generic', title: 'Scroll on desktop', kind: 'other' }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_drag',
      description: 'Drag with the mouse from one @ref or point to another, e.g. to move a window, resize a panel, or select text.',
      parameters: {
        from: {
          type: 'object',
          required: true,
          additionalProperties: false,
          properties: {
            ref: { type: 'string', description: 'Drag start ref.' },
            x: { type: 'number', description: 'Drag start x.' },
            y: { type: 'number', description: 'Drag start y.' },
          },
        },
        to: {
          type: 'object',
          required: true,
          additionalProperties: false,
          properties: {
            ref: { type: 'string', description: 'Drag end ref.' },
            x: { type: 'number', description: 'Drag end x.' },
            y: { type: 'number', description: 'Drag end y.' },
          },
        },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button. Defaults to left.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const start = targetOf(args.from ?? {})
        const end = targetOf(args.to ?? {})
        const data = await call('drag', { from: start, to: end, button: args.button ?? 'left' })
        return { text: `dragged ${data.button} from ${data.from.join(',')} to ${data.to.join(',')}` }
      },
      presentCall: () => ({ card: 'generic', title: 'Drag on desktop', kind: 'other' }),
    }))

    ctx.tools.register(defineTool({
      name: 'desktop_wait',
      description: 'Wait for a window to appear or for text to show up in a window, or just pause. Returns as soon as the condition holds or the timeout passes.',
      parameters: {
        kind: { type: 'string', enum: ['window', 'text', 'sleep'], required: true, description: 'window: wait for a matching window; text: wait for a pattern inside a window; sleep: pause for timeoutMs.' },
        pattern: { type: 'string', description: 'For window: regular expression on title/class/process. For text: regular expression to find in the window text.' },
        window: { type: 'string', description: 'For kind=text: which window to watch (defaults to the foreground window).' },
        timeoutMs: { type: 'integer', description: 'How long to wait (default 10000, also the sleep duration for kind=sleep).' },
        intervalMs: { type: 'integer', description: 'Poll interval (default 400).' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs ?? 10000), 0), 300000)
        const data = await call('wait', {
          kind: args.kind,
          pattern: args.pattern,
          selector: args.window,
          timeoutMs,
          intervalMs: Number(args.intervalMs ?? 400),
        }, timeoutMs + 15000)
        if (data.kind === 'sleep') return { text: `waited ${data.elapsedMs}ms` }
        if (data.found !== true) return { text: `timed out after ${data.elapsedMs}ms waiting for ${data.kind} ${args.pattern ?? ''}`.trim() }
        if (data.kind === 'window') return { text: `window appeared after ${data.elapsedMs}ms: #${data.window.hwnd} "${data.window.title}"` }
        return { text: `text matched "${data.match}" after ${data.elapsedMs}ms` }
      },
      presentCall: () => ({ card: 'generic', title: 'Wait on desktop', kind: 'read' }),
    }))
    mark()
  })
}
