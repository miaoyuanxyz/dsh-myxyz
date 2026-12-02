/**
 * Where this plugin keeps its data.
 *
 * Plugin state lives under the harness home (`$DSH_HOME`, normally `~/.dsh`) in a
 * `myxyz` subdirectory, so uninstalling leaves one directory to remove.
 *
 * One deliberate exception: global memory is the user's own long-lived content,
 * not plugin state, so it lives in the shared `~/.agents` root and survives both
 * uninstalling this plugin and switching bundles. See `lib/global-memory.js`.
 *
 * Nothing is ever written into the user's workspace or a drive root.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * The harness home directory.
 * @returns {string} Absolute path of `$DSH_HOME` or `~/.dsh`.
 */
export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv
  return join(homedir(), '.dsh')
}

/**
 * This plugin's data directory.
 * @returns {string} `<dshHome>/myxyz`.
 */
export function dataDir() {
  return join(dshHome(), 'myxyz')
}

/**
 * Absolute path of one file inside the plugin data directory.
 * @param {...string} parts - Path segments under `myxyz`.
 * @returns {string} Joined path.
 */
export function dataFile(...parts) {
  return join(dataDir(), ...parts)
}