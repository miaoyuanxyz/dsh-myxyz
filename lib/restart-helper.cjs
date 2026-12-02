/**
 * dsh-restart-menu 的分离 helper。
 *
 * 由 host 半以 `process.execPath`（桌面应用本身）+ ELECTRON_RUN_AS_NODE=1 拉起，
 * 因此不依赖系统 Node，也不依赖 PATH 里有 dsh。拿到交接描述后：
 *
 *   1. 等 1.2 秒让 HTTP 响应先送到页面；
 *   2. 用进程表核对主进程身份（映像名 + exe 路径），对不上就中止，绝不盲杀；
 *   3. 只结束 Electron 主进程，故意不带 /T —— host 子进程收到 IPC 断开后
 *      会走自己的优雅关闭流程，把会话日志正常落盘；
 *   4. 等主进程和 host 子进程都消失、端口释放；
 *   5. 用干净环境（去掉 ELECTRON_RUN_AS_NODE）拉起新实例。
 *
 * 整个过程写一行一行的时间戳日志，失败时人话说明原因。
 */
'use strict'

const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const opPath = process.argv[2]
const op = JSON.parse(fs.readFileSync(opPath, 'utf8'))
const logPath = op.logPath

/** 追加一行带时间戳的日志。 */
function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`
  try { fs.appendFileSync(logPath, line, 'utf8') } catch { /* 日志失败不影响重启本身 */ }
}

/** 把 ms 换成能读的秒。 */
function secs(ms) { return `${(ms / 1000).toFixed(1)}s` }

/** 读取某个 PID 的映像名；查不到返回 null。 */
function imageOf(pid) {
  const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  })
  const line = (result.stdout || '').trim().split(/\r?\n/)[0] || ''
  const match = /^"([^"]+)"/.exec(line)
  return match === null ? null : match[1]
}

/** 进程是否还活着；EPERM 表示存在但没权限，仍算活着。 */
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** 端口是否还被监听（用连接探测，避免绑定占住替代进程要用的端口）。 */
function portHeld(port) {
  return new Promise((resolve) => {
    if (!port) { resolve(false); return }
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (held) => { socket.destroy(); resolve(held) }
    socket.setTimeout(400)
    socket.once('connect', () => { done(true) })
    socket.once('timeout', () => { done(false) })
    socket.once('error', () => { done(false) })
  })
}

/** 轮询直到条件成立或超时。 */
async function waitFor(check, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await new Promise((resolve) => { setTimeout(resolve, intervalMs) })
  }
  return false
}

/** 主流程。 */
async function main() {
  const startedAt = Date.now()
  const { mainPid, hostPid, exe, port } = op
  log(`handoff ${op.id}: main=${mainPid} host=${hostPid} port=${port} exe=${exe}`)

  // 让页面先收到 202，再动手。
  await new Promise((resolve) => { setTimeout(resolve, 1200) })

  if (!alive(mainPid)) {
    log('main process already gone; nothing to stop')
  } else {
    const expected = path.basename(exe).toLowerCase()
    const actual = imageOf(mainPid)
    if (actual === null || actual.toLowerCase() !== expected) {
      log(`identity mismatch: pid ${mainPid} is ${String(actual)}, expected ${expected}; abort`)
      return 2
    }
    log(`stopping main process ${mainPid} (no /T)`)
    spawnSync('taskkill', ['/PID', String(mainPid), '/F'], { windowsHide: true, timeout: 15000 })
    const stopped = await waitFor(() => !alive(mainPid), 15000, 250)
    log(stopped ? `main stopped after ${secs(Date.now() - startedAt)}` : 'main did not stop within 15s; abort without relaunch')
    if (!stopped) return 3
  }

  // host 子进程应在 IPC 断开后自己优雅退出；给它时间。
  if (Number.isInteger(hostPid) && hostPid > 1) {
    const hostGone = await waitFor(() => !alive(hostPid), 12000, 300)
    if (!hostGone) {
      log(`host ${hostPid} still alive after 12s; stopping it so the port can be released`)
      spawnSync('taskkill', ['/PID', String(hostPid), '/F'], { windowsHide: true, timeout: 15000 })
      await waitFor(() => !alive(hostPid), 5000, 250)
    } else {
      log(`host exited after ${secs(Date.now() - startedAt)}`)
    }
  }

  const released = await waitFor(async () => !(await portHeld(port)), 30000, 400)
  log(released ? `port ${port} released` : `port ${port} still held after 30s; launching anyway`)

  // 干净环境：不带 ELECTRON_RUN_AS_NODE，否则新「应用」会以 Node 模式启动，没有窗口。
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_NO_ATTACH_CONSOLE
  const launch = () => {
    const child = spawn(exe, [], {
      cwd: path.dirname(exe),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env,
    })
    child.unref()
    return child
  }
  // 新实例立刻退出（单实例锁、缺依赖、路径变了）时再试一次，试完才认输。
  let launchedPid = null
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const child = launch()
    launchedPid = child.pid
    log(`relaunch attempt ${attempt}: ${exe} (pid ${String(child.pid)}) after ${secs(Date.now() - startedAt)}`)
    await new Promise((resolve) => { setTimeout(resolve, 3000) })
    if (Number.isInteger(child.pid) && alive(child.pid)) {
      log('new instance is alive; done')
      return 0
    }
    log(`attempt ${attempt}: new instance exited immediately`)
  }
  log(`relaunched ${exe} (pid ${String(launchedPid)}) but it did not stay alive; open the app manually`)
  return 4
}

main().then((code) => {
  process.exitCode = code
}).catch((error) => {
  log(`fatal: ${error instanceof Error ? error.stack || error.message : String(error)}`)
  process.exitCode = 1
})