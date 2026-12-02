/**
 * Web-surface half of dsh-myxyz.
 *
 * This is a second loader row from the same package. It is split out from
 * `index.js` for one reason: the routes below need `webServer`, which only
 * exists in profiles that serve a browser UI (`dsh-web-app`). Declaring it in
 * the core row would leave a headless, ACP or SDK profile waiting on a service
 * that never arrives, so the tools would never register there either.
 *
 * Split this way, `index.js` activates on any `dsh-base` profile and
 * `web.js` adds the Settings back-end wherever a web server exists.
 */
import { registerRestartRoutes } from './lib/restart.js'
import { registerMemoryRoutes } from './lib/global-memory.js'
import { registerWorkspaceRoutes } from './lib/workspace-profile.js'
import { registerVisionRoutes } from './lib/vision-install.js'

/** Routes need the web server; nothing else here does. */
export const inject = ['webServer']

/** Web-surface half of the bundle. */
export function apply(ctx) {
  ctx.effect(() => registerRestartRoutes(ctx), 'dsh-myxyz: restart routes')
  ctx.effect(() => registerMemoryRoutes(ctx), 'dsh-myxyz: global memory routes')
  ctx.effect(() => registerWorkspaceRoutes(ctx), 'dsh-myxyz: workspace routes')
  ctx.effect(() => registerVisionRoutes(ctx), 'dsh-myxyz: vision install routes')
}