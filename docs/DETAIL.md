# dsh-myxyz — technical notes

What this bundle is, how each part works, and where its edges are. If you only
want to install it, read `README.md`.

## 2026-12-20 — what changed

- Synced the bundled default global-memory rules with the active, trimmed
  usage set: 9 rules (7 must + 2 forbidden), replacing the 20-rule set
  (16 + 4). Existing user files still win; only fresh installs see the seed.
- Rebuilt `web_search_multi` as a multi-source search tool (same orchestration
  currently used by the author's local kit):
  - five keyless AI sources queried concurrently — Exa (MCP), Tavily,
    Keenable, Firecrawl and AnySearch;
  - Bing RSS for each market plus a filler-word-free short query, and Baidu
    for Chinese queries; 360/So.com is only tried when every main source is empty;
  - URL-normalised dedupe and weighted RRF fusion; literal relevance filtering
    applies only to scraped SERP sources, never to AI sources;
  - per-source diagnostics (`providers`: hit count, elapsed ms, error reason)
    and a `source` parameter for vertical npm (npmmirror) or GitHub searches;
  - new modules `lib/search-keyless.js` (keyless providers + npm/GitHub) and
    the rewritten `lib/search-engines.js` (Bing RSS / Baidu / relevance).
- Refreshed the bundled `web-research` skill to the five-source channel table
  and today's retrieval discipline; updated `playwright-cli` to verify
  screenshots with native image reading first, OCR only when text is needed.
- Added the ninth bundled skill: `dsh-plugin-release` (the one-command release
  workflow distilled from the author's own publishing runs).
- Not ported: the author's machine-specific removals of `desktop_*` and the
  Qwen3-VL local-vision installer. Official Computer Use and model-native image
  input cover those in a current host, but this bundle's Windows desktop tools
  and optional local vision remain useful to text-only models and older hosts.

## 0.2.0 — what changed

- Requires DSH `^0.3.0-rc.1` (0.1.0 declared `>=0.2.2-0 <0.3.0-0` and is
  refused by 0.3.x hosts). Verified against a live 0.3.0-rc.1 desktop install.
- Bundled defaults for global memory: `lib/default-memory.json` seeds the 20
  rules (16 must + 4 forbidden) on a fresh install; an existing
  `~/.agents/global-memory.json` always wins. See *Global memory* below.
- Search upgraded to three engines (2026-12-14 field-tested): Bing zh-CN +
  en-US concurrently, plus Baidu for Chinese queries with So.com as backup,
  with a relevance filter that drops filler/fallback pages Bing returns for
  obscure terms. The engine layer moved to `lib/search-engines.js`.
- `desktop_*` prefers PowerShell 7 (`pwsh.exe`) when installed, falling back
  to Windows PowerShell 5.1; the worker was verified against both hosts.
- The bundled skill set grew from 2 to 8: `web-research`,
  `session-handoff`, `context-budget`, `ponytail`, `playwright-cli`,
  `server-ssh`, `douyin-open-cli`, `qinglong-script-flow`.

## Shape of the package

```
index.js              core host row: prompt sections, tools, bundled skills
web.js                web host row: the Settings back-end routes
client.js             browser half: Settings pages, chat tweaks, account-menu entry
cordis.patch.yml      inserts both host rows into the profile
lib/paths.js               where this plugin is allowed to write
lib/global-memory.js       rules → one system-prompt section + REST routes
lib/workspace-profile.js   per-workspace persona / experience / skills
lib/vision-install.js      mirror-ranked installer + readiness + setup prompt
lib/vision.js              vision_read tool over a local llama.cpp server
lib/paddle_ocr.py          OCR bridge (RapidOCR / PP-OCRv6)
lib/desktop.js             desktop_* tools (Windows UI Automation)
lib/desktop/*.ps1          the PowerShell worker that does the actual work
lib/effort.js              reasoning_effort tool
lib/search.js              web_search_multi orchestration (AI sources + Bing/Baidu, RRF fusion)
lib/search-keyless.js      Exa / Tavily / Keenable / Firecrawl / AnySearch + npm / GitHub
lib/search-engines.js      Bing RSS / Baidu / So.com engine layer + relevance filter
lib/default-memory.json     bundled default rules for fresh installs
lib/notify-sound.js        sound + system-notification reminders
lib/define-tool.js         parameter-DSL → JSON Schema, so no dependency on dsh-tools
lib/http.js                loopback-only trust check + JSON helpers for every route
lib/restart.js             restart route + detached helper
skills/<name>/SKILL.md     nine bundled skills (see README)
```

Plugin state lives under `<dshHome>/myxyz/`: the vision download scratch space,
the restart handoff record. Nothing is written into a workspace unless you press
a button in the Workspaces page.

The one deliberate exception is **global memory**, which lives in
`~/.agents/global-memory.json` — outside this plugin's data directory. Rules are
the user's long-lived asset, not plugin state: keeping them there means
uninstalling the plugin does not delete hand-written rules, and a user moving
from another bundle that wrote the same path keeps them instead of silently
starting empty. An earlier build of this bundle used the per-plugin path; it is
still read as a fallback when the shared file does not exist, and the first edit
migrates the data over.

## Two host rows, and why

The bundle inserts two loader rows rather than one:

| Row | `inject` | Provides |
|---|---|---|
| `dsh-myxyz` | `systemPrompt`, `tools`, `llm`, `skills` | tools, memory prompt section, bundled skills |
| `dsh-myxyz/web` | `webServer` | memory / workspace / installer routes |

All four services in the core row ship in `dsh-base`; `webServer` only exists in
profiles that serve a browser UI. Declaring it in a single row made a headless,
ACP or SDK profile sit at `pending (waiting for service: webServer)` forever —
observed directly with `dsh --profile <p> --dump-config` — which meant an
automation-only user got none of the tools either. Splitting the rows means the
core activates everywhere and the web row simply stays out of the way when there
is no web server.

`notify-sound` stays in the core row because it declares its own dependency
through `root.inject(['webServer'], …)`, so it degrades to inert rather than
blocking activation.

## Global memory

Two buckets, `must` and `forbidden`, stored in `~/.agents/global-memory.json`
(override with `MYXZ_GLOBAL_MEMORY`). The host registers one
`systemPrompt.section()` with `order: 400`, `interpolate: false` and a `text`
function. Because the text is a function, it is rebuilt on every model request
and re-reads the file (cached by mtime), so a save takes effect on the next
request without restarting anything.

Limits: 2000 characters per rule, 100 rules per bucket, duplicates rejected.
Writes are atomic (temp file + rename), so a crash cannot leave a file that
parses into an empty rule set.

The section is intentionally blunt: it tells the model these rules outrank
workspace documents. That is the point of a global rule, but it also means an
overly broad rule will override a workspace-specific one.

## Workspace profiles

DeepSeek Harness already loads `<workspace>/AGENTS.md` into the system prompt and
scans `<workspace>/.dsh/skills` for workspace-scoped skills. This plugin does not
duplicate that mechanism; it scaffolds and edits the files:

| File | Purpose |
|---|---|
| `AGENTS.md` | persona, responsibilities, red lines, local workflow |
| `经验库.md` | facts and traps learned in this workspace only |
| `交接-<project>-<YYYYMMDD>.md` | one-page handoff for a project |
| `.dsh/skills/<name>/SKILL.md` | skills that exist in this workspace only |

The Settings page lists workspaces from `ctx.workspaceRegistry`, which means only
workspaces the harness already knows about appear — the HTTP routes resolve a
requested path and compare it against that list before touching anything, so the
routes cannot read or write arbitrary files. Only the four names above are
writable.

Templates are opinionated on purpose: a workspace should start with a persona that
says what belongs in this folder, an experience log that says what to record, and
a handoff note that says what the next session needs. Edit them freely — they are
ordinary Markdown once created.

## Bundled skills

`web-research` and `session-handoff` are registered through
`ctx.skills.registerProvider` at rank 600 and read straight from this package,
so they never land in `~/.dsh/skills`. Rank 600 is below every user root, which
means a user copy with the same name always wins.

## Desktop tools

Nine tools: `desktop_windows`, `desktop_snapshot`, `desktop_screenshot`,
`desktop_click`, `desktop_type`, `desktop_key`, `desktop_scroll`, `desktop_drag`,
`desktop_wait`. Each call spawns the in-box Windows PowerShell 5.1 once and passes
a base64 JSON payload; `lib/desktop/worker.ps1` dispatches on the action and
`lib/desktop/common.ps1` holds the UI Automation, screenshot, mouse and keyboard
helpers.

Register only on Windows: on any other platform the module returns an empty
disposer, because nine tools that fail on first use are worse than none.

Things that will bite anyone editing the worker:

- Both `.ps1` files must be **UTF-8 with BOM and ASCII-only**. PowerShell 5.1
  reads BOM-less files as the system code page and a single non-ASCII glyph
  breaks parsing.
- Keyboard and mouse input go through `SendInput` with a C# static factory.
  Do not assign nested struct fields from PowerShell — the write lands on a copy
  and the event ships empty.
- CJK text needs `KEYEVENTF_UNICODE`; `SendKeys` cannot type it.
- Calls are serialised: two parallel calls would fight over the foreground window.
- Screenshots default to the OS temp directory.

## Local vision

`vision_read(path, question?, mode?, maxTokens?, tiles?, precise?)` talks to a
local `llama-server` over its OpenAI-compatible `/v1` endpoint.

Defaults: `<dshHome>/myxyz/vision/llama` for the runtime and
`<dshHome>/myxyz/vision/models` for the checkpoint. `VISION_LLAMA_DIR`,
`VISION_MODEL_DIR` and `VISION_OCR_PYTHON` override them. Model files are
discovered rather than named: the largest non-`mmproj` `.gguf` is the model and
any `.gguf` whose name contains `mmproj` is the projector.

Design choices that are not arbitrary:

- **Images go before text in the request body.** llama.cpp's slot prompt cache
  matches on prefix, so asking a second question about the same image hits the
  whole image KV block instead of recomputing it.
- **`--image-max-tokens` is a ceiling, not a floor.** More visual tokens is not
  more accurate; past roughly 2860 the model starts misreading small text and
  can loop on "cannot read".
- **`mode=ocr` prefers a real OCR engine.** RapidOCR/PP-OCRv6 detects text boxes
  first and recognises second; a vision-language model guesses at both. When the
  OCR environment is missing the tool falls back to the model.
- **`precise=true` is slower and better on small Chinese text, worse on English.**
  Low-confidence lines are marked so they are not quoted as fact.

Model files are discovered by scanning `VISION_MODEL_DIR`, memoised on the
directory's mtime. Memoising unconditionally was a bug: a checkpoint downloaded
after the first call stayed invisible and `vision_read` kept reporting it missing
until the host restarted.

### The installer

`lib/vision-install.js` is written in Node rather than as a shell script because
the harness host *is* Node — the one runtime guaranteed to exist on every
platform this bundle can load on. One implementation covers Windows, macOS and
Linux, progress streams straight into the UI, and there is no execution-policy or
`chmod` step for the user to trip over.

**Build resolution.** llama.cpp publishes binaries under a nightly tag that the
stable release points at through a `nightly-tag.txt` asset. The installer reads
that live, so it follows upstream instead of pinning a build that will eventually
be deleted. A pinned table (`PINNED_RUNTIME`) is the fallback for networks that
cannot reach the GitHub API, and the log says which path was taken.

**Mirror selection is measured, not assumed.** This went through two wrong
answers before the current one, both disproved on the same machine within an
hour:

| Approach | Measured result |
|---|---|
| direct GitHub first, no gate | 39 MB took 713 s (~55 KB/s) — works, slow |
| proxy first (proxy measured 570 KB/s a day earlier) | proxy had fallen to 3.9 KB/s; the install would have taken ~2.8 h |
| absolute speed floor (40 KB/s) | **both** mirrors rejected → install failed outright |
| **sample every mirror, keep the fastest** | current design |

A fixed order is wrong because proxy throughput swings by more than an order of
magnitude day to day. A fixed floor is worse, because it turns a slow network
into a failed install — and the one successful 39 MB run averaged 55 KB/s, which
a 40 KB/s floor would have rejected on a slightly worse day.

So each candidate is sampled for `PROBE_MS` (6 s) and ranked by measured
throughput; a mirror already above `GOOD_SPEED_BPS` (1 MB/s) short-circuits the
rest. Probing costs no bytes: every sample appends to the same `.part` file that
the winning mirror then resumes from. The full download afterwards has only a
stall watchdog (30 s without a byte), never a speed floor, so a slow-but-alive
mirror is allowed to finish.

**Integrity.** Every file is checked against size and SHA-256. The digests for
the pinned runtime come from GitHub's release API (`digest` field); the model
digests were read from the ModelScope repo listing. Verification runs *inside*
the mirror loop, and a digest mismatch deletes both the file and its `.part` —
resuming onto bytes that already failed a hash would only produce the same
failure at the end of a much longer download.

Routing binaries through a third-party proxy is acceptable only because of that
verification: a tampered mirror cannot produce a body matching GitHub's own
digest.

**Resume.** A `Range` header is sent on every request including the first, which
is also the workaround for ModelScope answering a plain GET with HTTP 200 and a
zero-length body. Interrupted downloads keep their `.part` file, verified by
cancelling at 96 MB and restarting: the log reported `续传：已有 92.0 MB` and
continued from there rather than from zero.

**Archive layout.** Release archives differ in whether binaries sit at the root
or under `build/bin`, and `vision_read` expects a flat directory, so
`flattenRuntime` walks the extracted tree for `llama-server`, then moves that
directory's contents up. Extraction uses `tar`, which handles both `.tar.gz` and
`.zip` on Windows 10 1803+; `Expand-Archive` is the fallback for older installs.

**Measured throughput** (mainland-China network, 2026-12-02): ModelScope
3.7 MB/s for the model, GitHub direct ~95 KB/s and `gh-proxy.com` ~3.9 KB/s for
the runtime. The 2.8 GB model is the fast part; the 39 MB runtime is the slow
one, which is the opposite of what the sizes suggest.

## Sound and restart

`lib/notify-sound.js` is adapted from `dsh-notify-sound-plus` (MIT) and keeps its
routes (`/dsh-notify/*`) and settings files, so an existing configuration keeps
working. The left-bottom mute button is deliberately not registered.

The decision runs on the host, driven by `session/event`:

| Event | Sound |
|---|---|
| `turn/end` with `reason.kind === 'completed'` | `default:done` |
| `approval/asked` | approval sound |
| `turn/end` with `reason.kind === 'error'` | error sound |
| `turn/end` with `aborted` / `interrupted` / `forked` / `blocked` | silent — the user pressed stop, not the model |
| muted | silent |

Verified by driving `turn/end` through the real listener: a completed turn set
`sound: "default:done"` and incremented `seq`; an aborted turn left `seq`
unchanged; a mute request suppressed the next one. Playback itself is the
client's job — it polls `/dsh-notify/state` and synthesises the tone in the
browser — so speaker output needs a browser to verify, which is why this is
stated as a host-side decision rather than an audible result.

`lib/restart.js` only acts under the desktop shell: it detects
`ELECTRON_RUN_AS_NODE=1`, a non-node `execPath` and a real parent pid. It writes a
handoff description and spawns a detached helper that stops only the Electron main
process, so the host child can flush sessions before the replacement starts. The
account-menu entry is only injected after `/state` confirms `desktop: true`, so a
plain `dsh web` session never shows a button that cannot work.

## Browser automation is not bundled, by measurement

An MCP row for Playwright was deliberately left out, and this is a tested
conclusion rather than an omission:

- The row needs an absolute path to the MCP server script. Hardcoding
  `C:\Program Files\nodejs\node.exe` and a global npm path — the approach an
  earlier local bundle used — cannot work on another machine.
- Registering the MCP client from code is not possible here either: importing
  `@deepseek-ai/dsh-mcp-client` from a plugin fails with
  `ERR_MODULE_NOT_FOUND`, because the bundle has no `node_modules` and DSH
  packages resolve from the installation.
- `command: npx` is not portable: with no shell, Windows returns `ENOENT` for
  `npx` and `EINVAL` for `npx.cmd`. Only `process.execPath` spawns reliably.
- The official `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` bundle
  does not exist in this DSH build, so there is no one-click substitute.

What does work is the desktop tools plus a manual row. Users who want browser
automation can add this to their profile patch with their own absolute paths:

```yaml
- insert:
    - id: playwright-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: playwright
        transport: stdio
        command: 'C:\Program Files\nodejs\node.exe'
        args:
          - 'C:\Users\<you>\AppData\Roaming\npm\node_modules\@playwright\mcp\cli.js'
          - '--headless'
          - '--browser'
          - 'chrome'
        failOnStartupError: false
```

`npm i -g @playwright/mcp` provides the script (0.0.86 verified on npm). For
reading a page rather than driving one, `web_fetch` already covers the common
case.

## Known limits

- Desktop tools are Windows-only, and Chromium/Electron windows expose almost no
  UI Automation tree unless accessibility is enabled — use a screenshot and
  coordinates there.
- Local vision quality is bounded by the model you install. A 4B checkpoint reads
  signage and screenshots well and cannot be trusted for every small glyph: in
  testing it read a path containing `myxyz-ui` as `myxyz-uf`, and the same class
  of misread happens on licence plates, serial numbers and small labels.
- The Workspaces page only lists registered workspaces.
- `desktop_*` runs on the host, outside the file sandbox. That is inherent to
  desktop control, not an oversight.
- Browser automation is not included; see the section above for the manual recipe.
