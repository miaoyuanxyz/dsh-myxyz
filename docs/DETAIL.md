# dsh-myxyz — technical notes

What this bundle is, how each part works, and where its edges are. If you only
want to install it, read the README.

## 0.4.4 — smaller reliability polish

- A failed bundled-skill read is now cached and logged once, instead of being
  retried and re-reported on every skill listing. An aborted listing is not
  cached, so a later normal lookup can still load the skill.
- The Settings GitHub proxy row clears its delayed refresh timers when it
  unmounts and ignores late responses. This avoids polling after leaving the
  page; the row's layout and behaviour while mounted are unchanged.
- Package, locale and index descriptions now name all three bundled skills.
  No host routing or UI layout changed.

## 0.4.3 — bundled method skills and weighted experience

- `session-handoff` is synced to the weighted experience workflow: each entry
  carries a 1–5 weight and a real-use count, with `top`, `use`, `set`, `list`
  and `seed` provided by the bundled `scripts/experience.mjs`. Its local
  absolute paths and workspace-specific examples were replaced with
  skill-directory-relative instructions.
- Two self-contained method skills are now bundled: `context-budget` (long-task
  planning and output/token discipline) and `ponytail` (minimal complete
  changes, including its `references/` guides). Their local-machine and
  external-skill dependencies were removed.
- No host, web or UI behaviour changed beyond the bundled skill content.

## 0.4.2 — clearer install metadata

- The READMEs now show explicit `--profile web` and `--profile desktop`
  install commands, and call out the tested DSH `0.4.0-rc.1` baseline.
  No runtime behaviour changed; this keeps catalogue checkers and plugin
  marketplaces from misreading the install command.

## 0.4.1 — explicit route authentication

- Every HTTP route registered by the bundle now declares `auth: 'required'`
  on DSH's `webServer`. DSH 0.4.0-rc.1 already answered unauthenticated
  requests to these routes with 401; the explicit declaration keeps that
  contract even if the host default changes. The local `trusted()` loopback
  check remains as defence in depth.

## 0.4.0 — what changed

`dsh-myxyz` was trimmed to a single, coherent set of daily-driver features:

- **Kept and refreshed**
  - Global memory: two rule lists injected into every session, edited in
    Settings, stored in `~/.agents/global-memory.json`. Fresh installs seed
    from `lib/default-memory.json`, now synced to the current 7 + 2 rules.
  - The numeric shortcuts and the bundled `session-handoff` skill: `4` settles
    experience into the current workspace's `经验库.md`; `6` turns a proven
    flow into a workspace skill; `7` locates only relevant experience before
    chatting. The skill is the current 2026-12-24 version plus explicit 6/7
    sections; it replaces the old handoff-style copy.
  - Restart in the bottom-left account menu (Desktop shell only).
  - Sound and system-notification reminders (host decides, client plays).
- New in this release: a first-run letter, the GitHub-only proxy ported from
  the author's local kit, and fresh copy that leads with sound cues, the
  avatar-menu Restart and the headless-first starter rule.
- **Removed on purpose**
  - The Workspaces settings page and `lib/workspace-profile.js`.
  - Local vision / OCR (`lib/vision.js`, `lib/vision-install.js`,
    `lib/paddle_ocr.py`) and its settings page.
  - The nine Windows `desktop_*` tools (`lib/desktop.js`, `lib/desktop/`).
  - `web_search_multi` (`lib/search*.js`).
  - `reasoning_effort` (`lib/effort.js`).
  - Eight bundled skills: only `session-handoff` remains (the personal
    server/automation skills are gone from the package).
  - The chat style hacks: the tail-spacer rule and the Claude Style status
    colour swap.
- **Host requirement**: `engines.dsh` is now `^0.4.0-rc.1`.

## Shape of the package

```
index.js                       core host row: global-memory prompt, skill provider, sound, proxy
web.js                         web host row: memory, letter, restart, proxy-control routes
client.js                      browser half: restart menu, memory page, letter, proxy row, sound UI
cordis.patch.yml               inserts both host rows
lib/paths.js                   <dshHome>/myxyz data directory helpers
lib/global-memory.js           rules -> system prompt section + REST routes
lib/default-memory.json        starter rules used only when no user file exists
lib/restart.js                 restart route + detached helper
lib/restart-helper.cjs         stops only the Electron main process, then restarts cleanly
lib/notify-sound.js            host decision for done/question/approval/error cues
lib/letter.js                  first-run letter state + `/dsh-myxyz/api/letter`
lib/github-proxy/index.js      GitHub-only undici dispatcher + git config + helper lifecycle
lib/github-proxy/control.js    loopback control routes for browser acceleration
lib/github-proxy/paths.js      package payload vs per-user data paths
lib/github-proxy/bin/          helper executables, notices and licenses (no WARP identity)
lib/github-proxy/scripts/      browser-pac.ps1, autostart.ps1, stop.ps1
lib/github-proxy/warm-launcher.vbs  hidden login watchdog template
skills/session-handoff/        the 4 / 6 / 7 skill, weighted experience script and handoff template
skills/context-budget/         long-task planning and context/token discipline
skills/ponytail/               minimal-complete-change method (+ references/)
```

Plugin state lives under `<dshHome>/myxyz/`. The one deliberate exception is
**global memory**, which lives in `~/.agents/global-memory.json` so uninstalling
the plugin does not delete the user's own rules.

## Two host rows

| Row | `inject` | Provides |
|---|---|---|
| `dsh-myxyz` | `systemPrompt`, `tools`, `llm`, `skills` | memory prompt section, bundled skill, sound reminder host logic, GitHub-only proxy (Windows) |
| `dsh-myxyz/web` | `webServer` | memory, letter, restart, and proxy-control routes |

All four core services ship in `dsh-base`; `webServer` only exists in profiles
that serve a browser UI. Splitting the rows keeps a headless/ACP/SDK profile
from sitting forever at `pending (waiting for service: webServer)` — the old
single-row form was already fixed this way in 0.3.0 and the split is kept.

## Global memory

Two buckets, `must` and `forbidden`, stored in `~/.agents/global-memory.json`
(override with `MYXZ_GLOBAL_MEMORY`). The host registers a
`systemPrompt.section()` with `order: 400`, `interpolate: false` and a `text`
function, so the section is rebuilt on each model request and a save takes
effect on the next request — no restart. Limits: 2000 characters per rule and
100 rules per bucket; writes are atomic (temp file + rename).

On a fresh install the bundled default file seeds 7 + 2 rules. If the user
file already exists, the bundled seed is ignored. Saving writes the complete
set, so the bundled file is only a starting point. One of the 7 is a
headless-first browsing habit: browsers run headless by default, and the
assistant asks before attaching to the user's Chrome when a scan or a visible
result is needed. This is a prompt-level rule only; the package bundles no
browser automation tool or browser binary.

Routes: `GET/POST /dsh-myxyz/api/memory` (ops: `add` / `update` / `remove`),
loopback-only via `trusted()` (loopback peer + loopback Host, no forwarding
headers).

## Numeric shortcuts and `session-handoff`

The skill is registered through `ctx.skills.registerProvider` at rank 600 and
read straight from this package, so it never lands in `~/.dsh/skills`; a user's
own copy (rank 400–500 or workspace roots) overrides it.

- **`4`** (or “收尾” / “沉淀一下”): append/merge this conversation's durable
  lessons into the current workspace's `经验库.md` at the top; leave products in
  place and update existing project docs; do not create a handoff document or
  auto-promote to a global skill.
- **`6`**: turn only a step that actually ran cleanly into a workspace skill
  `.dsh/skills/<name>/SKILL.md`, with frontmatter, steps, commands and an
  acceptance check; merge into an existing same-topic skill instead of duplicating.
- **`7`**: locate only the `经验库.md` entries relevant to the current topic
  (headings/keywords), read those entries only, and report what was located
  before answering; never dump the whole file.

Only a message that is exactly one character triggers the shortcut. These are
skill instructions to the model, not a hard-coded key parser; the behaviour is
as reliable as the model following the loaded skill.

A separate default-memory rule carries the same 4/6/7 meaning, so a fresh
install behaves consistently.

## First-run letter

- Client: `LetterModal` is registered in the `shell.overlay` list slot under id
  `myxyz-letter` (order 50). It fetches `GET /dsh-myxyz/api/letter`; `show` is
  true when `dismissedVersion < LETTER_VERSION`.
- Clicking “我知道了” hides the modal for this page load and sends
  `POST /dsh-myxyz/api/letter` with the version. The host stores
  `{ dismissedVersion, dismissedAt }` in `<dshHome>/myxyz/letter.json` atomically.
- Bumping `LETTER_VERSION` in `lib/letter.js` shows the updated letter once
  more. A stale tab posting an old version gets `{ ok: true }` without
  overwriting the current state.
- The letter is an overlay only: it never enters the conversation, the system
  prompt, or token usage. It is visible only where a browser client runs.
- Copy lives in `client.js` (`LETTER_ZH`, `LETTER_EN`); state lives on the host.

## Restart

Kept from 0.3.0. `lib/restart.js` detects the Desktop shell
(`ELECTRON_RUN_AS_NODE=1`, a non-node executable, a real parent pid) and exposes
`POST /dsh-myxyz/api/restart`; the detached helper ends only the Electron main
process (no `/T`), letting the host child flush sessions before a clean
relaunch. The account-menu entry appears only after `/state` confirms
`desktop: true`, so a plain `dsh web` session never shows a dead button.
`STATE_DIR` is `<dshHome>/myxyz/restart`.

## Sound reminders

Kept from 0.3.0 (`lib/notify-sound.js`, adapted from
`dsh-notify-sound-plus` 2.1.0, MIT). The host listens to session events and
decides which sound to play; the client polls `/dsh-notify/state`, synthesises
tones and raises system notifications. Settings remain in
`~/.dsh/.dsh-notify-settings.json` and `~/.dsh/dsh-notify-audio`. The
left-bottom mute button is deliberately not registered.

## GitHub-only proxy (Windows)

Ported from the author's local kit 1.9.4. It is a DSH-internal, per-origin
routing layer plus an opt-in browser/OS layer.

### Runtime layout and payload

- The npm package ships the helper payload in `lib/github-proxy/bin/`
  (`GitHubProxyDsh.exe`, `warp-plus.exe`, dependency pin, notices/licenses)
  and `warm-launcher.vbs`. **It contains no `cache/`, `runtime/`, `logs/`, and
  no WARP identity.**
- On first use (or after a package version change), `ensurePayload()` copies
  the payload into `<dshHome>/myxyz/github-proxy/bin/` and installs
  `warm-launcher.vbs` next to that directory. The helper resolves its
  cache/runtime/logs relative to its own executable, so everything writable is
  under the user's data directory; upgrades replace read-only package files
  only and leave the WARP identity and logs intact.
- WARP identity (`bin/cache/primary/wgcf-identity.json`, containing the
  generated private key/token) is created by the helper on first run and stays
  local.

### DSH-internal routing (automatic)

- `startGithubProxy()` runs in the core host row on Windows. It reuses a live
  helper announced by `bin/runtime/dsh-state.flag` or starts it detached with
  `--dsh-proxy --dsh-persist --http-port <port> --socks-port <port>` (port
  31890/31891 preferred; a free loopback port is chosen if occupied).
- Once WARP is ready, it installs an `undici.Agent` factory as the process-wide
  dispatcher: the 11 GitHub suffixes and their subdomains get
  `ProxyAgent(http://127.0.0.1:<port>)`; every other origin gets a direct
  `Pool`. It also writes a DSH-only git config (`GIT_CONFIG_GLOBAL` for this
  process) that keeps credentials/identity, removes GitHub mirror rewrites,
  and adds per-URL proxy entries only for GitHub. The user's real `.gitconfig`
  is untouched.
- No `HTTP(S)_PROXY` environment variables are published. `gh` and `curl` stay
  direct unless the user adds a proxy to that command; SSH git is not covered.
- If a genuine external proxy is present in the launch environment, the module
  reports `policy: inherited` and does not override it. If helper/WARP is not
  ready, the dispatcher is removed (GitHub temporarily direct) and the monitor
  retries. Non-GitHub traffic never depends on the helper.
- Disposing the plugin removes the dispatcher and restores the previous
  `GIT_CONFIG_GLOBAL`, but leaves the warm helper running for the next start.

### Browser acceleration (opt-in)

- Settings → General adds one row (`GithubProxyRow`) that reads
  `GET /dsh-myxyz/api/github-proxy/status`.
- Clicking “Enable browser acceleration” runs
  `browser-pac.ps1 -Action enable -DataDir <data>` and then
  `autostart.ps1 -Action enable -DataDir <data>` (loopback-only
  `POST /dsh-myxyz/api/github-proxy/action`). This is the only path that touches
  OS-level settings:
  - WinINET `HKCU\...\Internet Settings\AutoConfigURL` points at
    `http://127.0.0.1:<port>/github-control.pac`; the PAC returns `DIRECT` for
    every non-GitHub URL. Original values are backed up in
    `browser-pac-backup.json`; the script only treats the current helper's PAC
    or the PAC recorded in this plugin's own `browser-pac.json` as its own and
    refuses to overwrite any other `AutoConfigURL` (including another local
    GitHub helper's PAC on a different port).
  - The Run value `DSH MyXYZ GitHub Proxy` launches `wscript.exe //B //Nologo
    <data>\warm-launcher.vbs`, which starts the helper hidden and stays as a
    watchdog. Separate from the author's local-kit value name, so both can
    coexist on one machine.
- The host keeps the PAC pointed at the current helper port every 30 s while
  `browser-pac.json` has `enabled: true`, and will not overwrite a foreign PAC.
- Clicking “Disable browser acceleration” restores the backed-up
  `AutoConfigURL` and removes the Run value and this plugin's watchdog.
- **Uninstall caveat**: the system PAC and Run value are user-level state and
  are not automatically removed by deleting the plugin directory. Turn the
  setting off first, then remove `<dshHome>/myxyz/github-proxy/`. `stop.ps1`
  exists in `lib/github-proxy/scripts/` for maintenance after the plugin is
  disabled.

### Scripts

- `browser-pac.ps1`: `status | enable | disable | sync`, all accept
  `-DataDir`; helper state is read from `<data>/state.json`.
- `autostart.ps1`: `status | enable | disable`, writes/removes the current-user
  Run value and starts/stops only this plugin's watchdog.
- `stop.ps1`: sends the helper stop event and stops this plugin's watchdog.
  Because `Local\GitHubProxyDshStop` is shared with the author's local-kit
  helper, do not run it on a machine where both copies are active unless you
  intend to stop both.

### Third-party licenses

- GitHub-Control helper (MIT): `lib/github-proxy/GITHUB-CONTROL-LICENSE`.
- warp-plus 1.2.6 (MIT): `lib/github-proxy/bin/licenses/warp-plus-LICENSE`;
  provenance and pinned hashes in `lib/github-proxy/bin/THIRD-PARTY-NOTICES.md`
  and `lib/github-proxy/bin/dependencies/warp-plus.txt`.

## Known limits

- GitHub-only proxy: Windows only. `gh`, `curl`, SSH-form git and applications
  that do not read WinINET PAC are not accelerated automatically. Firefox may
  or may not honour the system PAC depending on its own settings.
- The browser layer requires an explicit click in Settings → General; the
  DSH-internal routing does not touch OS settings.
- Helper/WARP cold start can take several seconds after a reboot; GitHub falls
  back to direct during that time.
- The letter, memory page, sound playback and proxy row require a browser
  client; restart requires the Desktop shell.
- Numeric shortcuts are model-executed skill instructions, not a deterministic
  command parser.
- The sound engine synthesises tones in the browser; audible output needs a
  working audio device and has not been verified by an automated headless check.
