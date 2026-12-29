/**
 * 桌面版「重新启动」：host 路由 + 分离 helper 的交接。
 *
 * 桌面版的进程结构：
 *
 *   DeepSeek Harness.exe            ← Electron 主进程（窗口、托盘、自动更新）
 *     └── DeepSeek Harness.exe      ← host 子进程（同一个 exe + ELECTRON_RUN_AS_NODE=1）
 *           跑 dsh-desktop-host，监听 127.0.0.1:<随机端口>
 *
 * 主进程没有给插件留重启通道，所以只能由「宿主之外」的进程完成：本模块只写交接
 * 描述、拉起一个分离 helper，然后立刻回 202。helper 只结束 Electron 主进程
 * （故意不带 /T），host 子进程因此能收到 IPC 断开、走自己的优雅关闭流程把会话
 * 落盘；等它退出后再用干净环境拉起新实例。
 *
 * 路由（只接受回环对端 + 回环 Host）：
 *   POST /dsh-myxyz/api/restart        执行重启（?dryRun=1 只校验）
 *   GET  /dsh-myxyz/api/state          当前平台/目标信息（只读诊断）
 *   POST /dsh-myxyz/api/diag           页面诊断快照落盘（开发用）
 *   GET  /dsh-myxyz/api/probe          页面是否需要跑一次诊断（开发用）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { PREFIX, readBody, readJson, sendJson, trusted, writeJson } from './http.js'
import { dataDir } from './paths.js'

/** 分离 helper 的绝对路径。 */
const HELPER_PATH = fileURLToPath(new URL('./restart-helper.cjs', import.meta.url))

/** 交接描述、日志与诊断的落盘目录。 */
export const STATE_DIR = join(dataDir(), 'restart')

/** 路由前缀（由 http.js 统一）。 */
export { PREFIX }

/**
 * 判断当前 host 是否跑在 Electron 桌面壳下，并取出重启所需的目标。
 * 判据全部来自进程本身：ELECTRON_RUN_AS_NODE=1、execPath 不是 node、
 * ppid 是主进程。任何一条不成立都返回 null，插件于是拒绝重启，绝不误杀。
 * @returns {{ mainPid: number, hostPid: number, exe: string } | null} 重启目标。
 */
export function desktopTarget() {
  if (process.env.ELECTRON_RUN_AS_NODE !== '1') return null
  const exe = process.execPath
  if (typeof exe !== 'string' || exe === '') return null
  const name = basename(exe).toLowerCase()
  if (name === 'node' || name === 'node.exe') return null
  const mainPid = process.ppid
  if (!Number.isInteger(mainPid) || mainPid <= 1) return null
  return { mainPid, hostPid: process.pid, exe }
}

/**
 * 在 host 上挂载「重新启动」的路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx - host 上下文。
 * @returns {() => void} 清理函数（由 ctx.effect 管理）。
 */
export function registerRestartRoutes(ctx) {
  const target = desktopTarget()
  let lastRestart = null

  /**
   * 执行一次重启：写交接描述、拉起分离 helper、立即回 202。
   * @param {boolean} dryRun - 只校验不执行。
   * @returns {{ ok: boolean, id?: string, reason?: string, target?: object, port?: number }} 结果。
   */
  function restart(dryRun) {
    if (target === null) return { ok: false, reason: 'not-desktop' }
    const port = ctx.webServer.port ?? 0
    if (lastRestart !== null && Date.now() - lastRestart.at < 15000) {
      return { ok: false, reason: 'already-restarting', id: lastRestart.id }
    }
    const id = randomUUID()
    const at = Date.now()
    const logPath = join(STATE_DIR, `restart-${new Date(at).toISOString().replaceAll(':', '-')}.log`)
    if (dryRun) return { ok: true, id, target, port }
    mkdirSync(STATE_DIR, { recursive: true })
    const opPath = join(STATE_DIR, `op-${id}.json`)
    writeJson(opPath, {
      id,
      at,
      mainPid: target.mainPid,
      hostPid: target.hostPid,
      exe: target.exe,
      port,
      logPath,
    })
    const child = spawn(process.execPath, [HELPER_PATH, opPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    child.unref()
    lastRestart = { id, at }
    ctx.logger?.info?.('dsh-myxyz: restart scheduled (main pid %d, helper pid %s)', target.mainPid, String(child.pid))
    return { ok: true, id, target, port }
  }

  /**
   * 路由处理器。
   * @param {import('node:http').IncomingMessage} req - 请求。
   * @param {import('node:http').ServerResponse} res - 响应。
   */
  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://x')
    if (!trusted(req)) {
      sendJson(res, 403, { ok: false, reason: 'forbidden' })
      return
    }
    if (url.pathname === `${PREFIX}/restart`) {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      const result = restart(url.searchParams.get('dryRun') === '1')
      sendJson(res, result.ok ? 202 : 409, result)
      return
    }
    if (url.pathname === `${PREFIX}/state`) {
      sendJson(res, 200, {
        ok: true,
        desktop: target !== null,
        target,
        port: ctx.webServer.port ?? null,
        lastRestart,
      })
      return
    }
    if (url.pathname === `${PREFIX}/probe`) {
      const flag = readJson(join(STATE_DIR, 'probe.json'))
      const run = typeof flag === 'object' && flag !== null && Number.isInteger(flag.run) ? flag.run : 0
      sendJson(res, 200, { run })
      return
    }
    if (url.pathname === `${PREFIX}/diag`) {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      try {
        const data = JSON.parse((await readBody(req)).toString('utf8'))
        const file = join(STATE_DIR, 'diag.json')
        mkdirSync(STATE_DIR, { recursive: true })
        writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
        sendJson(res, 200, { ok: true, file })
      } catch (error) {
        sendJson(res, 400, { ok: false, reason: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    sendJson(res, 404, { ok: false, reason: 'not-found' })
  }

  return ctx.webServer.register({
    kind: 'prefix',
    path: PREFIX,
    handler: handle,
    auth: 'required',
  })
}
