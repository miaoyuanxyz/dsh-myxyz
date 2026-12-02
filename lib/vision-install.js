/**
 * Local-vision installer.
 *
 * `vision_read` needs a llama.cpp runtime (~17-40 MB) and a Qwen3-VL checkpoint
 * (~2.8 GB). Neither can ship inside an npm package, so this module downloads
 * them on demand from the Settings page.
 *
 * Why Node and not a shell script: the harness host *is* Node, so it is the one
 * runtime guaranteed to exist on every platform this bundle can load on. One
 * implementation covers Windows, macOS and Linux, progress streams straight into
 * the UI, and there is no execution-policy or chmod step for the user to trip on.
 *
 * Download sources:
 *  - runtime: GitHub releases (resolved live through the release API, so the
 *    pinned build only acts as a fallback when the API is unreachable)
 *  - model:   ModelScope for Chinese-language clients, Hugging Face elsewhere,
 *    with the other mirrors available both as fallbacks and as a UI choice
 *
 * Every download is resumable (HTTP Range), size-checked and SHA-256 verified
 * before it is accepted, because a silently truncated 2.8 GB file would otherwise
 * only fail much later, inside the model loader.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, copyFileSync, createReadStream, createWriteStream, existsSync,
  mkdirSync, readdirSync, renameSync, rmSync, statSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { sendJson, trusted } from './http.js'
import { dshHome } from './paths.js'
import { invalidateModelCache } from './vision.js'

/** Route prefix for this feature. */
export const VISION_PREFIX = '/dsh-myxyz/api/vision'

/** Directory layout: everything under `<dshHome>/myxyz/vision`. */
export function visionPaths() {
  const root = process.env.VISION_ROOT || join(dshHome(), 'myxyz', 'vision')
  return {
    root,
    llamaDir: process.env.VISION_LLAMA_DIR || join(root, 'llama'),
    modelDir: process.env.VISION_MODEL_DIR || join(root, 'models'),
    ocrPython: process.env.VISION_OCR_PYTHON
      || join(root, 'ocr-env', process.platform === 'win32' ? 'Scripts' : 'bin',
        process.platform === 'win32' ? 'python.exe' : 'python'),
  }
}

// ---------------------------------------------------------------------------
// Platform detection
// ---------------------------------------------------------------------------

/**
 * Which llama.cpp build fits this machine.
 *
 * GPU builds are preferred where one is expected to exist: Vulkan on Windows
 * (it ships with the driver, so there is nothing extra to install) and Metal on
 * macOS (built into every Apple build). Everywhere else the CPU build is the
 * honest default — it is slower but always runs.
 * @returns {{ os: string, arch: string, variant: string, label: string }} Target.
 */
export function detectTarget() {
  const os = process.platform
  const arch = process.arch
  if (os === 'win32' && (arch === 'x64' || arch === 'arm64')) {
    return arch === 'arm64'
      ? { os, arch, variant: 'win-vulkan-arm64', label: 'Windows arm64 (Vulkan)' }
      : { os, arch, variant: 'win-vulkan-x64', label: 'Windows x64 (Vulkan)' }
  }
  if (os === 'darwin' && (arch === 'x64' || arch === 'arm64')) {
    return { os, arch, variant: `macos-${arch}`, label: `macOS ${arch}` }
  }
  if (os === 'linux' && (arch === 'x64' || arch === 'arm64')) {
    return arch === 'arm64'
      ? { os, arch, variant: 'ubuntu-arm64', label: 'Linux arm64 (CPU)' }
      : { os, arch, variant: 'ubuntu-x64', label: 'Linux x64 (CPU)' }
  }
  return { os, arch, variant: '', label: `${os} ${arch}` }
}

/**
 * Pinned fallback build. Used when the GitHub release API is unreachable, which
 * is common from mainland networks. Sizes and hashes were read from the release
 * assets endpoint on 2026-12-02.
 */
const PINNED_TAG = 'b12774'
const PINNED_RUNTIME = {
  'win-vulkan-x64': { file: 'llama-b12774-bin-win-vulkan-x64.zip', size: 39160850, sha256: 'd29a16265d26ef7598209caaf1a544cbfa6abe2858c24b0ce4ae6bff87a76f22' },
  'win-vulkan-arm64': { file: 'llama-b12774-bin-win-vulkan-arm64.zip', size: 26792315, sha256: 'f361ee4fe49562933b2b795519bc39174eebcb2b4cf61f4ad0cc5fb42abe9e53' },
  'win-cpu-x64': { file: 'llama-b12774-bin-win-cpu-x64.zip', size: 0, sha256: '' },
  'macos-arm64': { file: 'llama-b12774-bin-macos-arm64.tar.gz', size: 16889601, sha256: '70311c4751ed3221e63f47769327dd088d7400f76dcfb81c66ec843db165814d' },
  'macos-x64': { file: 'llama-b12774-bin-macos-x64.tar.gz', size: 12619002, sha256: '0368e3dbdae70065a928c130aa235efc84090bb7817c3267998f00df4e6ed862' },
  'ubuntu-arm64': { file: 'llama-b12774-bin-ubuntu-arm64.tar.gz', size: 19014279, sha256: '068e15b27cfaf2733855c313baad26fbce84952cbb770500e806073c41aa4214' },
}

/** Model files, pinned from the ModelScope repo listing on 2026-12-02. */
const MODEL_REPO = 'Qwen/Qwen3-VL-4B-Instruct-GGUF'
const MODEL_FILES = {
  'q4_k_m': { file: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf', size: 2497281664, sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a' },
  'mmproj-q8': { file: 'mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf', size: 453974304, sha256: '30ba2c7dd3127a4561b6cba9d13d0f711c91bdb38742e2f56d73c8cb596bd06d' },
  'mmproj-f16': { file: 'mmproj-Qwen3VL-4B-Instruct-F16.gguf', size: 836180256, sha256: '256f3a43bd4205ffef48d6b92715e1e70b5b0e9aef06522584967513a9985331' },
}

/**
 * GitHub download routes, in the order tried.
 *
 * Direct first only as the first probe: measured on a mainland-China network,
 * `github.com` sustained ~95 KB/s while the public proxy `gh-proxy.com` had
 * fallen to ~3.9 KB/s. Proxy throughput swings by orders of magnitude day to
 * day, so no fixed order stays right. `fetchVerified` samples both and uses the
 * faster one; the bytes from each probe are kept and resumed.
 * Routing through a third party is acceptable only because every asset is
 * verified against the SHA-256 digest GitHub's own release API reports.
 */
const GH_PROXIES = ['', 'https://gh-proxy.com/']

/**
 * Model mirrors. ModelScope is markedly faster from mainland China; Hugging Face
 * is the default everywhere else. `hf-mirror.com` is a third option for users
 * whose HF access is blocked.
 */
function modelMirrors(source) {
  const ms = (file) => `https://www.modelscope.cn/models/${MODEL_REPO}/resolve/master/${file}`
  const hf = (file) => `https://huggingface.co/${MODEL_REPO}/resolve/main/${file}`
  const hfm = (file) => `https://hf-mirror.com/${MODEL_REPO}/resolve/main/${file}`
  if (source === 'hf') return [hf, hfm, ms]
  if (source === 'hf-mirror') return [hfm, hf, ms]
  return [ms, hf, hfm]
}

// ---------------------------------------------------------------------------
// Progress state
// ---------------------------------------------------------------------------

/** Abort a download attempt after this long without a single byte. */
const STALL_MS = 30_000

/**
 * How long to sample each mirror before ranking them.
 *
 * An absolute speed floor was tried first and rejected: measured on the same
 * machine within an hour, GitHub direct gave 95 KB/s and then under 40 KB/s,
 * while a successful 39 MB install averaged 55 KB/s. Any fixed threshold either
 * hangs on a crawling proxy or rejects the only working route. Sampling every
 * candidate and keeping the fastest adapts to the network the user actually has.
 */
const PROBE_MS = Number(process.env.VISION_PROBE_MS ?? 6_000)

/** A mirror this fast is good enough that the remaining ones are not worth sampling. */
const GOOD_SPEED_BPS = Number(process.env.VISION_GOOD_SPEED_BPS ?? 1024 * 1024)

/**
 * Compact byte count for log lines.
 *
 * Sub-megabyte values are shown in KB: mirror probing routinely produces speeds
 * in that range, and rounding them all to `0.0 MB` hides exactly the difference
 * the ranking is based on.
 * @param {number} bytes - Byte count.
 * @returns {string} e.g. `820 KB`, `1.4 MB`, `2.33 GB`.
 */
function fmtSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '0 KB'
  const kb = n / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  const mb = kb / 1024
  return mb < 1024 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(2)} GB`
}

/** Single shared progress record; the UI polls it. */
const state = {
  running: false,
  phase: 'idle',
  step: '',
  percent: 0,
  bytesDone: 0,
  bytesTotal: 0,
  speedBps: 0,
  etaSeconds: null,
  error: null,
  startedAt: 0,
  finishedAt: 0,
  log: [],
}

/** Abort handle for the running install. */
let controller = null

/**
 * Append a line to the rolling log and update the visible step.
 * @param {string} message - Line to record.
 * @returns {void}
 */
function log(message) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${message}`
  state.log.push(line)
  if (state.log.length > 60) state.log.splice(0, state.log.length - 60)
  state.step = message
}

/**
 * Publish a snapshot for the UI.
 * @returns {object} Copy of the current state.
 */
export function installStatus() {
  return { ...state, log: state.log.slice(-40) }
}

// ---------------------------------------------------------------------------
// Downloading
// ---------------------------------------------------------------------------

/**
 * Hash a file, streaming so a 2.8 GB model never lands in memory.
 * @param {string} file - Path to hash.
 * @returns {Promise<string>} Lowercase hex digest.
 */
function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

/**
 * Download one file with resume support.
 *
 * A Range header is sent on *every* request, including the first. That doubles
 * as the workaround for ModelScope answering a plain GET with HTTP 200 and a
 * zero-length body: asking for a byte range forces it to stream real content.
 *
 * Two modes:
 *  - **probe** (`probeMs` set) — sample the mirror for a bounded time, report its
 *    throughput, and stop. The bytes already received stay in the `.part` file,
 *    so probing costs nothing: they count toward the final download.
 *  - **full** (default) — run to completion. Only a stall watchdog guards this
 *    mode. A mirror that is slow but still delivering is allowed to finish,
 *    because rejecting it on an absolute speed floor failed real installs: the
 *    same host measured 95 KB/s and then under 40 KB/s within an hour, while a
 *    successful 39 MB install averaged 55 KB/s.
 *
 * @param {string} url - Source URL.
 * @param {string} dest - Final path.
 * @param {{ total?: number, signal?: AbortSignal, probeMs?: number }} opts - Options.
 * @returns {Promise<{ complete: boolean, bytes: number, speed: number, total: number }>} Outcome.
 */
async function download(url, dest, opts = {}) {
  const part = `${dest}.part`
  mkdirSync(dirname(dest), { recursive: true })
  let offset = 0
  try {
    offset = statSync(part).size
  } catch {
    offset = 0
  }

  const attempt = new AbortController()
  /** Why the watchdog aborted: 'stalled', 'probe', or null. */
  let tripped = null
  let lastProgressAt = Date.now()
  const attemptStart = Date.now()
  let attemptBytes = 0

  const watchdog = setInterval(() => {
    if (Date.now() - lastProgressAt >= STALL_MS) {
      tripped = 'stalled'
      attempt.abort()
      return
    }
    if (opts.probeMs > 0 && Date.now() - attemptStart >= opts.probeMs) {
      tripped = 'probe'
      attempt.abort()
    }
  }, 250)
  if (typeof watchdog.unref === 'function') watchdog.unref()

  const onOuterAbort = () => attempt.abort()
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true })

  /** Stop the watchdog and detach from the caller's signal. */
  function stopWatch() {
    clearInterval(watchdog)
    opts.signal?.removeEventListener('abort', onOuterAbort)
  }

  /**
   * Translate an abort into the reason the caller should see. A probe stop is a
   * normal outcome, not an error, so it maps to null here and is handled by the
   * caller through `tripped`.
   * @returns {Error | null} The reason, or null.
   */
  function abortReason() {
    if (opts.signal?.aborted) return new Error('cancelled')
    if (tripped === 'stalled') return new Error(`stalled: no data for ${STALL_MS / 1000}s`)
    return null
  }

  /**
   * Shape a probe result from what was measured so far.
   * @param {number} done - Total bytes on disk.
   * @returns {{ complete: boolean, bytes: number, speed: number, total: number }} Outcome.
   */
  function probeResult(done) {
    const elapsed = (Date.now() - attemptStart) / 1000
    return {
      complete: false,
      bytes: done,
      speed: elapsed > 0 ? Math.round(attemptBytes / elapsed) : 0,
      total: opts.total ?? 0,
    }
  }

  let res
  try {
    res = await fetch(url, {
      headers: { Range: `bytes=${offset}-`, 'user-agent': 'dsh-myxyz-installer/1.0' },
      signal: attempt.signal,
      redirect: 'follow',
    })
  } catch (error) {
    stopWatch()
    if (tripped === 'probe') return probeResult(offset)
    throw abortReason() ?? error
  }

  if (res.status === 416) {
    // Range not satisfiable: the part file is already at or past full size.
    stopWatch()
    const size = statSync(part).size
    renameSync(part, dest)
    return { complete: true, bytes: size, speed: 0, total: size }
  }
  if (!res.ok) {
    stopWatch()
    throw new Error(`HTTP ${res.status} from ${hostOf(url)}`)
  }

  const headerLength = Number(res.headers.get('content-length') ?? 0)
  const resumed = res.status === 206
  const total = headerLength > 0
    ? headerLength + (resumed ? offset : 0)
    : (opts.total ?? 0)

  const stream = createWriteStream(part, { flags: resumed ? 'a' : 'w' })
  let done = resumed ? offset : 0
  if (resumed && done > 0 && opts.probeMs === undefined) log(`续传：已有 ${fmtSize(done)}，从该处继续`)
  let lastTick = Date.now()
  let lastBytes = done

  try {
    for await (const chunk of res.body) {
      if (opts.signal?.aborted) throw new Error('cancelled')
      lastProgressAt = Date.now()
      attemptBytes += chunk.byteLength
      stream.write(chunk)
      done += chunk.byteLength
      const now = Date.now()
      if (now - lastTick >= 400) {
        state.speedBps = Math.round(((done - lastBytes) * 1000) / (now - lastTick))
        state.bytesDone = done
        state.bytesTotal = total
        if (total > 0) {
          state.percent = Math.min(99, Math.round((done / total) * 100))
          const remaining = total - done
          state.etaSeconds = state.speedBps > 0 ? Math.round(remaining / state.speedBps) : null
        }
        lastTick = now
        lastBytes = done
      }
      if (tripped === 'probe') break
    }
  } catch (error) {
    if (tripped !== 'probe') throw abortReason() ?? error
  } finally {
    stopWatch()
    // Flush before returning or rethrowing: an interrupted download must leave
    // its bytes on disk, otherwise resume restarts from zero every time.
    await new Promise((resolve) => stream.end(resolve))
  }

  if (tripped === 'probe') return probeResult(done)

  if (total > 0 && done < total) {
    throw new Error(`incomplete: got ${done} of ${total} bytes`)
  }
  renameSync(part, dest)
  state.speedBps = 0
  return { complete: true, bytes: done, speed: 0, total }
}

/**
 * Host part of a URL, for log lines that must not print a whole signed URL.
 * @param {string} url - URL.
 * @returns {string} Host, or the input when unparseable.
 */
function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return String(url).slice(0, 60)
  }
}

/**
 * Sample every mirror, then download to completion from the fastest one.
 *
 * Ranking by measurement rather than by a hardcoded order is what makes this
 * survive real networks: mirror throughput was observed to swing by more than an
 * order of magnitude within an hour, and an absolute speed floor rejected the
 * only working route on a slow day. Sampling costs a few seconds per mirror and
 * wastes no bytes, since each probe appends to the same `.part` file.
 *
 * Verification stays inside the loop. A mirror can serve a truncated or corrupt
 * body with a 200 status; on a digest mismatch the partial file is deleted so
 * the next mirror starts clean instead of resuming onto bad bytes.
 *
 * @param {Array<() => string>} builders - Candidate URL builders.
 * @param {string} file - File name, for log lines.
 * @param {string} dest - Destination path.
 * @param {{ size?: number, sha256?: string }} expected - Integrity expectations.
 * @param {{ signal?: AbortSignal }} opts - Options.
 * @returns {Promise<void>} Resolves once the file is on disk and verified.
 */
async function fetchVerified(builders, file, dest, expected, opts) {
  const part = `${dest}.part`

  // Already complete from a previous run? Verify and skip straight past probing.
  if (existsSync(dest)) {
    try {
      await verify(dest, expected)
      log(`已存在且校验通过：${file}`)
      return
    } catch {
      rmSync(dest, { force: true })
    }
  }

  // A crash can leave a complete `.part` file just before the final rename. If
  // its size already matches, verifying it avoids any network dependency on the
  // next attempt; an ordinary partial file skips this cheaply by size alone.
  if (expected.size > 0 && existsSync(part) && statSync(part).size === expected.size) {
    try {
      await verify(part, expected)
      renameSync(part, dest)
      log(`已完成，校验通过：${file}`)
      return
    } catch (error) {
      // A same-size but corrupt partial must not block a fresh download.
      log(`缓存校验失败，重新下载：${error.message}`)
    }
  }

  const samples = []
  for (const build of builders) {
    const url = build()
    log(`测速 ${file} ← ${hostOf(url)}`)
    try {
      const outcome = await download(url, dest, { ...opts, total: expected.size, probeMs: PROBE_MS })
      if (outcome.complete) {
        await verify(dest, expected)
        return
      }
      samples.push({ url, speed: outcome.speed })
      log(`${hostOf(url)}：${fmtSize(outcome.speed)}/s`)
      if (outcome.speed >= GOOD_SPEED_BPS) break
    } catch (error) {
      if (opts.signal?.aborted) throw error
      // Keep it as a last-resort candidate: a probe failure (HTTP 5xx, TLS
      // timeout, rate limit) does not prove a full download would fail too.
      samples.push({ url, speed: 0, note: error.message })
      log(`探测失败 ${hostOf(url)}：${error.message}`)
    }
  }

  // A probe that captured no bytes is not proof the mirror is dead: on a slow
  // link the connection may still be establishing when the sample window closes.
  // Every candidate is kept, ranked fastest-first, with the zero-byte ones last
  // so they are still tried before giving up.
  const attempted = samples.map(sample => ({ ...sample }))
  const ranked = [
    ...attempted.filter(s => s.speed > 0).sort((a, b) => b.speed - a.speed),
    ...attempted.filter(s => s.speed <= 0),
  ]
  if (ranked.length === 0) {
    throw new Error(`no mirror was reachable for ${file}`)
  }
  log(ranked[0].speed > 0
    ? `选定 ${hostOf(ranked[0].url)}（${fmtSize(ranked[0].speed)}/s）`
    : `测速未取到数据，仍尝试 ${hostOf(ranked[0].url)}`)

  let lastError = null
  for (const candidate of ranked) {
    try {
      log(`下载 ${file} ← ${hostOf(candidate.url)}`)
      const outcome = await download(candidate.url, dest, { ...opts, total: expected.size })
      if (!outcome.complete) throw new Error('download stopped before completion')
      await verify(dest, expected)
      return
    } catch (error) {
      if (opts.signal?.aborted) throw error
      lastError = error
      if (/sha256|size mismatch|incomplete/u.test(String(error.message))) {
        // Never resume onto bytes that failed a digest or length check.
        rmSync(part, { force: true })
        rmSync(dest, { force: true })
      }
      log(`换源：${error.message}`)
    }
  }
  throw lastError ?? new Error('all mirrors failed')
}

/**
 * Verify a downloaded file against an expected size and hash.
 * @param {string} file - Path to check.
 * @param {{ size?: number, sha256?: string }} expected - Expectations.
 * @returns {Promise<void>} Resolves, or rejects with the mismatch.
 */
async function verify(file, expected) {
  const actual = statSync(file).size
  if (expected.size > 0 && actual !== expected.size) {
    throw new Error(`size mismatch: ${actual} vs ${expected.size} bytes`)
  }
  if (typeof expected.sha256 === 'string' && expected.sha256 !== '') {
    log('校验 SHA-256…')
    const digest = await hashFile(file)
    if (digest.toLowerCase() !== expected.sha256.toLowerCase()) {
      rmSync(file, { force: true })
      throw new Error(`sha256 mismatch (${digest.slice(0, 12)}…), file removed`)
    }
  }
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

/**
 * Expand an archive into a directory.
 *
 * `tar` handles both `.tar.gz` and `.zip` on every platform this bundle targets
 * (Windows 10 1803+ ships bsdtar), so one command covers all three. PowerShell's
 * Expand-Archive is the fallback for older Windows installs without tar.
 * @param {string} archive - Archive path.
 * @param {string} dest - Directory to extract into.
 * @returns {Promise<void>} Resolves on success.
 */
function extract(archive, dest, options = {}) {
  mkdirSync(dest, { recursive: true })
  const run = (cmd, args) => runProcess(cmd, args, {
    signal: options.signal,
    timeoutMs: 120_000,
  })
  return run('tar', ['-xf', archive, '-C', dest])
    .catch((first) => {
      if (options.signal?.aborted) throw first
      if (process.platform !== 'win32' || !archive.toLowerCase().endsWith('.zip')) throw first
      return run('powershell.exe', ['-NoProfile', '-Command',
        `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${dest}' -Force`])
    })
}

/**
 * Run a short-lived child process with cancellation and a bounded runtime.
 *
 * OCR setup invokes `venv` and `pip`, either of which can take minutes on a slow
 * link. Without forwarding the abort signal, the UI's Cancel button would stop
 * reporting progress while the child kept installing in the background.
 *
 * @param {string} command - Executable name or path.
 * @param {string[]} args - Arguments.
 * @param {{ cwd?: string, signal?: AbortSignal, timeoutMs?: number }} options - Options.
 * @returns {Promise<void>} Resolves on exit code zero.
 */
function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve()
    }
    const onAbort = () => {
      try { child.kill() } catch { /* already exited */ }
      finish(new Error('cancelled'))
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already exited */ }
      finish(new Error(`${command} timed out after ${Math.round((options.timeoutMs ?? 0) / 1000)}s`))
    }, options.timeoutMs ?? 120_000)
    if (typeof timer.unref === 'function') timer.unref()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) onAbort()
    child.stdout.on('data', () => {})
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (code === 0) finish()
      else finish(new Error(stderr.slice(-600) || `${command} exited with ${code}`))
    })
  })
}

/**
 * Find the directory holding `llama-server` and flatten it into the target.
 *
 * Release archives differ in whether binaries sit at the root or under
 * `build/bin`, and `vision_read` expects a flat directory, so the found folder's
 * contents are moved up rather than leaving the user to guess.
 * @param {string} extracted - Directory the archive was unpacked into.
 * @param {string} target - Final runtime directory.
 * @returns {Promise<string>} Path of the resolved `llama-server` executable.
 */
async function flattenRuntime(extracted, target) {
  const exeName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  /**
   * Walk a directory tree looking for one file name.
   * @param {string} dir - Directory to walk.
   * @param {number} depth - Remaining depth.
   * @returns {string | null} Directory containing the file, or null.
   */
  function find(dir, depth) {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return null
    }
    if (entries.some(entry => entry.isFile() && entry.name === exeName)) return dir
    if (depth <= 0) return null
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const hit = find(join(dir, entry.name), depth - 1)
      if (hit !== null) return hit
    }
    return null
  }

  const found = find(extracted, 4)
  if (found === null) throw new Error(`llama-server not found inside the archive (${exeName})`)
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(found, { withFileTypes: true })) {
    const from = join(found, entry.name)
    const to = join(target, entry.name)
    try {
      rmSync(to, { recursive: true, force: true })
      renameSync(from, to)
    } catch {
      // Cross-device moves can fail on rename; copy the file instead.
      if (entry.isFile()) copyFileSync(from, to)
    }
  }
  if (process.platform !== 'win32') {
    try {
      chmodSync(join(target, exeName), 0o755)
    } catch {
      // A chmod failure is surfaced when the server is actually started.
    }
  }
  return join(target, exeName)
}

// ---------------------------------------------------------------------------
// Install steps
// ---------------------------------------------------------------------------

/**
 * Resolve the runtime asset, preferring the live release API.
 *
 * The API path is what keeps this from rotting: llama.cpp publishes its binaries
 * under a nightly tag that the stable release points at through
 * `nightly-tag.txt`, and that tag moves. Reading it live means the installer
 * follows upstream instead of pinning a build that will eventually be deleted.
 * The pinned table is the fallback for networks that cannot reach the API.
 * @param {string} variant - Asset variant key, e.g. `win-vulkan-x64`.
 * @param {AbortSignal} signal - Cancellation signal.
 * @returns {Promise<{ url: string, file: string, size: number, sha256: string }>} Asset.
 */
async function resolveRuntime(variant, signal) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'dsh-myxyz' }
  try {
    const latest = await fetch('https://api.github.com/repos/ggml-org/llama.cpp/releases/latest', { headers, signal })
    if (latest.ok) {
      const tagAsset = (await latest.json()).assets?.find(a => a.name === 'nightly-tag.txt')
      if (tagAsset !== undefined) {
        const tagRes = await fetch(tagAsset.browser_download_url, { signal })
        const tag = (await tagRes.text()).trim()
        if (tag !== '') {
          const rel = await fetch(`https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/${tag}`, { headers, signal })
          if (rel.ok) {
            const asset = (await rel.json()).assets?.find(a => a.name.includes(`bin-${variant}`))
            if (asset !== undefined) {
              log(`运行时版本：${tag}（来自 GitHub 最新发布）`)
              return {
                url: asset.browser_download_url,
                file: asset.name,
                size: Number(asset.size ?? 0),
                sha256: String(asset.digest ?? '').replace(/^sha256:/u, ''),
              }
            }
          }
        }
      }
    }
  } catch {
    // API unreachable (rate limit, blocked network): fall through to pinned.
  }
  const pinned = PINNED_RUNTIME[variant]
  if (pinned === undefined) throw new Error(`no known runtime build for ${variant}`)
  log(`运行时版本：${PINNED_TAG}（GitHub API 不可达，用内置固定版本）`)
  return {
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${PINNED_TAG}/${pinned.file}`,
    file: pinned.file,
    size: pinned.size,
    sha256: pinned.sha256,
  }
}

/**
 * Install the llama.cpp runtime.
 * @param {object} opts - `{ signal }`.
 * @returns {Promise<string>} Path of the installed `llama-server`.
 */
async function installRuntime(opts) {
  const paths = visionPaths()
  const target = detectTarget()
  if (target.variant === '') throw new Error(`unsupported platform: ${target.os}/${target.arch}`)

  const exe = join(paths.llamaDir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server')
  if (existsSync(exe) && !opts.force) {
    log(`运行时已存在，跳过：${exe}`)
    return exe
  }

  state.phase = 'runtime'
  const asset = await resolveRuntime(target.variant, opts.signal)
  log(`运行时：${target.label} · ${asset.file}`)

  // The archive lands in a persistent directory rather than the OS temp dir, so
  // an interrupted download resumes on the next attempt instead of starting over.
  // Only the extracted tree and the verified archive are removed afterwards; a
  // `.part` file is deliberately kept.
  const workDir = join(paths.root, '.download')
  mkdirSync(workDir, { recursive: true })
  const archive = join(workDir, asset.file)
  const extracted = join(workDir, 'out')
  try {
    const builders = GH_PROXIES.map(prefix => () => `${prefix}${asset.url}`)
    await fetchVerified(builders, asset.file, archive,
      { size: asset.size, sha256: asset.sha256 }, { signal: opts.signal })
    log('解压…')
    rmSync(extracted, { recursive: true, force: true })
    await extract(archive, extracted, { signal: opts.signal })
    const installed = await flattenRuntime(extracted, paths.llamaDir)
    log(`运行时就绪：${installed}`)
    return installed
  } finally {
    rmSync(extracted, { recursive: true, force: true })
    // Keep `.part` for resume; drop a completed archive, it is no longer needed.
    if (existsSync(archive) && !existsSync(`${archive}.part`)) rmSync(archive, { force: true })
    // Drop the scratch directory once nothing is left to resume from.
    try {
      if (readdirSync(workDir).length === 0) rmSync(workDir, { recursive: true, force: true })
    } catch {
      // Leaving an empty scratch directory behind is harmless.
    }
  }
}

/**
 * Install the vision model and its projector.
 * @param {{ mmproj?: string, source?: string, signal?: AbortSignal, force?: boolean }} opts - Options.
 * @returns {Promise<void>} Resolves when both files are verified on disk.
 */
async function installModel(opts) {
  const paths = visionPaths()
  state.phase = 'model'
  const mmprojKey = opts.mmproj === 'f16' ? 'mmproj-f16' : 'mmproj-q8'
  const wanted = [MODEL_FILES.q4_k_m, MODEL_FILES[mmprojKey]]
  const mirrors = modelMirrors(opts.source ?? 'modelscope')

  for (const entry of wanted) {
    const dest = join(paths.modelDir, entry.file)
    if (existsSync(dest) && !opts.force) {
      let sizeOk = true
      try {
        sizeOk = statSync(dest).size === entry.size
      } catch {
        sizeOk = false
      }
      if (sizeOk) {
        log(`已存在，跳过：${entry.file}`)
        continue
      }
      log(`大小不符，重新下载：${entry.file}`)
      rmSync(dest, { force: true })
    }
    const builders = mirrors.map(build => () => build(entry.file))
    await fetchVerified(builders, entry.file, dest,
      { size: entry.size, sha256: entry.sha256 }, { signal: opts.signal })
    state.percent = 0
    state.bytesDone = 0
    state.bytesTotal = 0
    log(`完成：${entry.file}`)
  }
}

/**
 * Install the optional OCR environment (RapidOCR / PP-OCRv6 on CPU).
 *
 * Needs a system `python3`; when there is none the step is skipped with a clear
 * message rather than failing the whole install, since `vision_read` still works
 * through the model for OCR.
 * @param {{ signal?: AbortSignal }} opts - Options.
 * @returns {Promise<boolean>} Whether OCR ended up usable.
 */
async function installOcr(opts) {
  const paths = visionPaths()
  state.phase = 'ocr'
  if (existsSync(paths.ocrPython) && !opts.force) {
    log('OCR 环境已存在，跳过')
    return true
  }
  const py = process.platform === 'win32' ? 'python' : 'python3'
  const venvDir = dirname(dirname(paths.ocrPython))
  const run = (cmd, args, timeoutMs = 600_000) => runProcess(cmd, args, {
    signal: opts.signal,
    timeoutMs,
  })
  try {
    log(`创建 Python 虚拟环境（约 350 MB）：${venvDir}`)
    mkdirSync(dirname(venvDir), { recursive: true })
    await run(py, ['-m', 'venv', venvDir])
    log('安装 rapidocr + onnxruntime…')
    const pip = process.platform === 'win32'
      ? join(venvDir, 'Scripts', 'pip.exe')
      : join(venvDir, 'bin', 'pip')
    await run(pip, ['install', '--quiet', 'rapidocr', 'onnxruntime'])
    log('OCR 就绪')
    return true
  } catch (error) {
    // Cancellation is not an optional-dependency failure: propagate it so the
    // whole install is reported as cancelled instead of successfully finished.
    if (opts.signal?.aborted || error.message === 'cancelled') throw error
    log(`OCR 安装失败（可稍后重试，不影响读图）：${error.message}`)
    return false
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/**
 * Run an installation.
 *
 * @param {{ runtime?: boolean, model?: boolean, ocr?: boolean, mmproj?: string, source?: string, force?: boolean }} options - What to install.
 * @returns {{ ok: boolean, error?: string, ocr?: boolean }} Outcome.
 */
export async function runInstall(options = {}) {
  if (state.running) return { ok: false, error: 'an install is already running' }
  controller = new AbortController()
  const signal = controller.signal
  Object.assign(state, {
    running: true,
    phase: 'start',
    step: '',
    percent: 0,
    bytesDone: 0,
    bytesTotal: 0,
    speedBps: 0,
    etaSeconds: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: 0,
    log: [],
  })
  let ocrOk = false
  try {
    log(`开始安装（${detectTarget().label}）`)
    if (options.runtime !== false) await installRuntime({ signal, force: options.force === true })
    if (options.model !== false) {
      await installModel({ mmproj: options.mmproj, source: options.source, signal, force: options.force === true })
    }
    if (options.ocr === true) ocrOk = await installOcr({ signal, force: options.force === true })
    // A checkpoint that landed after vision.js first looked is invisible to its
    // memoised lookup; drop it so the next call re-scans the directory.
    invalidateModelCache()
    state.phase = 'done'
    state.percent = 100
    log('安装完成')
    return { ok: true, ocr: ocrOk }
  } catch (error) {
    const cancelled = signal.aborted || String(error.message).includes('cancelled')
    state.phase = cancelled ? 'cancelled' : 'failed'
    state.error = cancelled ? 'cancelled' : error.message
    log(cancelled ? '已取消' : `失败：${error.message}`)
    return { ok: false, error: state.error }
  } finally {
    state.running = false
    state.finishedAt = Date.now()
    state.speedBps = 0
    controller = null
  }
}

/**
 * Cancel the running install.
 * @returns {boolean} Whether something was cancelled.
 */
export function cancelInstall() {
  if (controller === null) return false
  controller.abort()
  return true
}

// ---------------------------------------------------------------------------
// Status and routes
// ---------------------------------------------------------------------------

/**
 * Which expected pieces are present.
 * @returns {{ ready: boolean, ocrReady: boolean, paths: object, found: object }} Status.
 */
export function visionStatus() {
  const paths = visionPaths()
  const serverExe = join(paths.llamaDir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server')
  let models = []
  try {
    models = readdirSync(paths.modelDir).filter(name => name.toLowerCase().endsWith('.gguf'))
  } catch {
    models = []
  }
  const hasServer = existsSync(serverExe)
  const hasModel = models.some(name => /qwen/iu.test(name) && !/mmproj/iu.test(name))
  const hasProjector = models.some(name => /mmproj/iu.test(name))
  return {
    ready: hasServer && hasModel && hasProjector,
    ocrReady: existsSync(paths.ocrPython),
    paths,
    found: { hasServer, hasModel, hasProjector, models },
  }
}

/**
 * Human-readable plan: what will be downloaded and how big it is.
 * @param {string} source - Mirror preference.
 * @param {string} mmproj - `q8` or `f16`.
 * @returns {{ target: object, items: object[], totalBytes: number, totalLabel: string }} Plan.
 */
export function installPlan(source = 'modelscope', mmproj = 'q8') {
  const target = detectTarget()
  const pinned = PINNED_RUNTIME[target.variant]
  const files = [MODEL_FILES.q4_k_m, MODEL_FILES[mmproj === 'f16' ? 'mmproj-f16' : 'mmproj-q8']]
  const items = [
    { kind: 'runtime', label: `llama.cpp · ${target.label}`, bytes: pinned?.size ?? 0 },
    ...files.map(entry => ({ kind: 'model', label: entry.file, bytes: entry.size })),
  ]
  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0)
  return {
    target,
    items,
    totalBytes,
    totalLabel: `${(totalBytes / (1024 ** 3)).toFixed(2)} GB`,
    source,
    mmproj,
    paths: visionPaths(),
    supported: target.variant !== '',
  }
}

/**
 * Mount the installer routes.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {() => void} Disposer.
 */
export function registerVisionRoutes(ctx) {
  /**
   * Route handler for everything under `/dsh-myxyz/api/vision`.
   * @param {import('node:http').IncomingMessage} req - Request.
   * @param {import('node:http').ServerResponse} res - Response.
   * @returns {Promise<void>} Done.
   */
  async function handle(req, res) {
    if (!trusted(req)) {
      sendJson(res, 403, { ok: false, reason: 'forbidden' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const action = url.pathname.replace(VISION_PREFIX, '').replace(/^\/+|\/+$/gu, '')

    if (req.method === 'GET') {
      if (action === 'progress') {
        sendJson(res, 200, { ok: true, ...installStatus() })
        return
      }
      if (action === 'plan') {
        sendJson(res, 200, {
          ok: true,
          ...installPlan(url.searchParams.get('source') ?? 'modelscope', url.searchParams.get('mmproj') ?? 'q8'),
        })
        return
      }
      if (action === '') {
        try {
          sendJson(res, 200, {
            ok: true,
            ...visionStatus(),
            platform: process.platform,
            arch: process.arch,
            promptZh: setupPrompt('zh'),
            promptEn: setupPrompt('en'),
          })
        } catch (error) {
          sendJson(res, 500, { ok: false, reason: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      sendJson(res, 404, { ok: false, reason: 'unknown-action' })
      return
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, POST' })
      res.end()
      return
    }

    if (action === 'cancel') {
      sendJson(res, 200, { ok: true, cancelled: cancelInstall() })
      return
    }
    if (action === 'install') {
      if (state.running) {
        sendJson(res, 409, { ok: false, reason: 'already-running' })
        return
      }
      const body = await readJsonBody(req)
      // Start detached: the HTTP response must not wait 30 minutes for a
      // 2.8 GB download. The UI polls /progress instead.
      void runInstall({
        runtime: body.runtime !== false,
        model: body.model !== false,
        ocr: body.ocr === true,
        mmproj: typeof body.mmproj === 'string' ? body.mmproj : 'q8',
        source: typeof body.source === 'string' ? body.source : 'modelscope',
        force: body.force === true,
      })
      sendJson(res, 202, { ok: true, started: true, ...installPlan(body.source ?? 'modelscope', body.mmproj ?? 'q8') })
      return
    }

    sendJson(res, 404, { ok: false, reason: 'unknown-action' })
  }

  return ctx.webServer.register({ kind: 'prefix', path: VISION_PREFIX, handler: handle })
}

/**
 * Read and parse a JSON request body, tolerating an empty one.
 * @param {import('node:http').IncomingMessage} req - Request.
 * @returns {Promise<Record<string, unknown>>} Parsed body.
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 64 * 1024) break
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw.trim() === '') return {}
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * The paste-into-a-session prompt, for users who would rather an agent did it.
 * @param {'zh' | 'en'} locale - Language.
 * @returns {string} Prompt text.
 */
export function setupPrompt(locale) {
  const paths = visionPaths()
  const plan = installPlan()
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  const sizes = plan.items.map(item => `${item.label} (${(item.bytes / (1024 ** 2)).toFixed(0)} MB)`).join('; ')
  if (locale === 'en') {
    return [
      'Set up local vision for the dsh-myxyz plugin.',
      `Target directory: ${paths.root}`,
      `Planned downloads: ${sizes} — about ${plan.totalLabel} in total.`,
      '',
      `1. llama.cpp runtime for ${plan.target.label} → ${paths.llamaDir} (the release archive containing ${exe}).`,
      `2. Vision model → ${paths.modelDir}: ${MODEL_FILES.q4_k_m.file} plus ${MODEL_FILES['mmproj-q8'].file}. Both must sit in the same directory.`,
      `3. Optional OCR → ${paths.ocrPython}: a Python venv with rapidocr and onnxruntime.`,
      '',
      'Rules:',
      '- Tell me the size and estimated time before starting; use resumable downloads.',
      '- Stay inside the target directory. Do not change system environment variables; tell me the values to set for VISION_LLAMA_DIR / VISION_MODEL_DIR / VISION_OCR_PYTHON instead.',
      `- Verify at the end: start ${exe}, call the OpenAI-compatible /v1 endpoint, and report measured latency. No claim of success without that evidence.`,
    ].join('\n')
  }
  return [
    '请帮我在本机装好 dsh-myxyz 插件的本地视觉。',
    `目标目录：${paths.root}`,
    `计划下载：${sizes}，合计约 ${plan.totalLabel}。`,
    '',
    `1. llama.cpp 运行时（${plan.target.label}）→ ${paths.llamaDir}，解压后里面要有 ${exe}。`,
    `2. 视觉模型 → ${paths.modelDir}：${MODEL_FILES.q4_k_m.file} 和 ${MODEL_FILES['mmproj-q8'].file}，两个文件放同一目录。`,
    `3. 可选 OCR → ${paths.ocrPython}：装了 rapidocr 和 onnxruntime 的 Python venv。`,
    '',
    '规矩：',
    '- 动手前先告诉我体积和预计耗时；大文件要断点续传，失败不要假装成功。',
    '- 只写目标目录，不要改系统环境变量；需要的话把 VISION_LLAMA_DIR / VISION_MODEL_DIR / VISION_OCR_PYTHON 的取值告诉我。',
    `- 最后必须实测：启动 ${exe}，调 OpenAI 兼容的 /v1 接口，报告实际耗时。没有证据不要说装好了。`,
  ].join('\n')
}
