/**
 * Filesystem layout for the bundled GitHub-only proxy.
 *
 * The executables ship inside the npm package (read-only after install), while
 * everything they write — WARP identity cache, logs, runtime flags, generated
 * git config and backups — lives under `<dshHome>/myxyz/github-proxy/`. A
 * plugin upgrade therefore never replaces the helper, and the package itself
 * never carries a user's WARP identity.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataDir } from '../paths.js'

/** This module's directory (`<package>/lib/github-proxy`). */
export const MODULE_DIR = dirname(fileURLToPath(import.meta.url))

/** Executables and notices shipped inside the package. */
export const PACKAGE_BIN_DIR = join(MODULE_DIR, 'bin')
export const PACKAGE_LAUNCHER = join(MODULE_DIR, 'warm-launcher.vbs')

/** Runtime data root (`<dshHome>/myxyz/github-proxy`). */
export const DATA_DIR = join(dataDir(), 'github-proxy')
/** Where the payload is deployed on first use. */
export const BIN_DIR = join(DATA_DIR, 'bin')
export const EXE_PATH = join(BIN_DIR, 'GitHubProxyDsh.exe')
export const WARP_EXE_PATH = join(BIN_DIR, 'warp-plus.exe')
export const LAUNCHER_PATH = join(DATA_DIR, 'warm-launcher.vbs')

export const DAEMON_STATE_PATH = join(BIN_DIR, 'runtime', 'dsh-state.flag')
export const DAEMON_LOG_PATH = join(BIN_DIR, 'logs', 'dsh-proxy.log')
export const PLUGIN_STATE_PATH = join(DATA_DIR, 'state.json')
export const PLUGIN_LOG_PATH = join(DATA_DIR, 'plugin.log')
export const DSH_GITCONFIG_PATH = join(DATA_DIR, 'gitconfig-dsh')
export const BROWSER_PAC_CONFIG_PATH = join(DATA_DIR, 'browser-pac.json')
export const BROWSER_PAC_BACKUP_PATH = join(DATA_DIR, 'browser-pac-backup.json')
export const AUTOSTART_BACKUP_PATH = join(DATA_DIR, 'autostart-backup.json')

export const BROWSER_PAC_SCRIPT_PATH = join(MODULE_DIR, 'scripts', 'browser-pac.ps1')
export const AUTOSTART_SCRIPT_PATH = join(MODULE_DIR, 'scripts', 'autostart.ps1')
export const STOP_SCRIPT_PATH = join(MODULE_DIR, 'scripts', 'stop.ps1')

/** Windows PowerShell 5.1 — present on every supported Windows install. */
export const POWERSHELL_EXE = join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)

/** Current-user Run value used by the login watchdog. */
export const RUN_VALUE_NAME = 'DSH MyXYZ GitHub Proxy'
