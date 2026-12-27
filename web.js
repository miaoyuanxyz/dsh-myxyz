/**
 * Web-surface half of dsh-myxyz.
 *
 * This is a second loader row from the same package. It is split out from
 * `index.js` for one reason: the routes below need `webServer`, which only
 * exists in profiles that serve a browser UI (`dsh-web-app`). Declaring it in
 * the core row would leave a headless, ACP or SDK profile waiting on a service
 * that never arrives, so the memory, letter, restart and proxy controls would
 * never be reachable either.
 *
 * Split this way, `index.js` activates on any `dsh-base` profile and
 * `web.js` adds the Settings back-end wherever a web server exists.
 */
import { registerRestartRoutes } from './lib/restart.js'
import { registerMemoryRoutes } from './lib/global-memory.js'
import { registerLetterRoutes } from './lib/letter.js'
import { registerGithubProxyControl } from './lib/github-proxy/control.js'

/** Routes need the web server; nothing else here does. */
export const inject = ['webServer']

/** Web-surface half of the bundle. */
export function apply(ctx) {
  ctx.effect(() => registerRestartRoutes(ctx), 'dsh-myxyz: restart routes')
  ctx.effect(() => registerMemoryRoutes(ctx), 'dsh-myxyz: memory routes')
  ctx.effect(() => registerLetterRoutes(ctx), 'dsh-myxyz: letter routes')
  ctx.effect(() => registerGithubProxyControl(ctx), 'dsh-myxyz: github proxy control routes')
}
