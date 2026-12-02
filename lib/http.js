/**
 * 本插件各 host 路由共用的小工具：请求可信判定、JSON 读写、请求体与响应。
 *
 * 这些函数原先内联在 restart.js 里；2026-11-29 加入「全局记忆」路由时抽出来，
 * 避免两处各写一份、日后判定规则走样。
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** 本插件所有 host 路由的前缀。 */
export const PREFIX = '/dsh-myxyz/api'

/** 允许的最大请求体。 */
export const MAX_BODY = 512 * 1024

/**
 * TCP 对端是否就是本机。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @returns {boolean} 回环对端时为 true。
 */
export function loopbackPeer(req) {
  const address = req.socket.remoteAddress
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/**
 * Host 头是否指向回环地址（含 IPv6 字面量写法）。
 * @param {string | undefined} host - Host 头。
 * @returns {boolean} 回环名字时为 true。
 */
export function isLoopbackHost(host) {
  if (typeof host !== 'string' || host === '') return false
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
}

/**
 * 请求是否可以信任：只有本机、没有代理痕迹、Host 是回环名字。
 * 桌面壳把页面的 fetch 从 dsh-app:// 转发到本端口，这种请求没有 Origin，
 * 所以不按 Origin 判定。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @returns {boolean} 可信时为 true。
 */
export function trusted(req) {
  if (!loopbackPeer(req)) return false
  if (req.headers.forwarded !== undefined
    || req.headers['x-forwarded-for'] !== undefined
    || req.headers['x-real-ip'] !== undefined) return false
  return isLoopbackHost(req.headers.host)
}

/**
 * 读取一个 JSON 文件。
 * @param {string} path - 文件路径。
 * @returns {unknown} 解析结果，读不到或解析失败时为 undefined。
 */
export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * 原子写一个 JSON 文件：先写临时文件再改名，避免读到写了一半的内容。
 * @param {string} path - 文件路径。
 * @param {unknown} value - 要写入的值。
 */
export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, path)
}

/**
 * 读取请求体。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @returns {Promise<Buffer>} 请求体。
 */
export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { resolve(Buffer.concat(chunks)) })
    req.on('error', reject)
  })
}

/**
 * 回一个 JSON 响应。
 * @param {import('node:http').ServerResponse} res - 响应。
 * @param {number} status - 状态码。
 * @param {unknown} body - 响应体。
 */
export function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}