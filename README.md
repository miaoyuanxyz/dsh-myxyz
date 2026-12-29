# dsh-myxyz

**A pocketful of daily wins for DeepSeek Harness: it chimes when it's done, restarts from your avatar, browses headless-first, and remembers what you'd hate to lose.**

Stop stacking tiny plugins. Install dsh-myxyz once and a few daily chores are already handled:

- **Sound cues: a little “ding” when the work is done.** Distinct sounds and system notifications for a finished answer, a question waiting for you, an approval request, or an error. Preview them, switch modes, mute them — without a mute horn cluttering the composer. Go make tea; it will call you when the results are ready.
- **Quick Restart: one click under your avatar.** Changed a setting or a plugin? Open the bottom-left account menu and hit “Restart”. It reloads itself — no window hunting, no shortcut to memorise.
- **Headless by default, quietly getting things done.** The starter memory carries a simple habit: run browsers headless; when it needs you to scan a code or see the result, ask first and attach to the Chrome you're already using instead of opening a new window. Pair it with your own browser skill and it works while you sip your tea. (The plugin does not bundle a browser automation tool — this is a default behaviour rule.)
- **Type `4`. Keep what you learned.** End a conversation by sending just **`4`**. DSH folds this session's worth-keeping lessons, traps and reusable commands into the current workspace's `经验库.md`. Later, send `7` to chat with the relevant experience already located; send `6` to turn a proven flow into a repeatable skill. One task, one workspace, and the experience stays where it belongs.
- **Global memory, one page, every session.** Two lists — *Must do* and *Must not do* — are injected into every workspace and every session. Save and it takes effect on your very next message; no restart. Fresh installs ship with a starter set; the first edit writes the whole set to your own file.
- **GitHub without the headache (Windows).** A bundled GitHub-only proxy: only GitHub domains go through WARP; everything else goes direct. No global proxy, no hosts edits, no certificates. DSH's own GitHub traffic is accelerated automatically; to accelerate GitHub in your browser too, flip on **GitHub-only proxy** under Settings → General (it sets a GitHub-only system PAC and a current-user login autostart, and turns both off again when disabled).

Enabled? You also get **a short letter from the author** — an overlay, not a chat message and not a prompt; dismissed once and out of the way.

## Up and running in three minutes

| I want to… | Do this |
|---|---|
| Set long-lived rules for the assistant | Settings → **Global memory** → add under Must do / Must not do |
| Keep this session's experience | Send **just `4`** |
| Turn a proven flow into a skill | Send **just `6`** |
| Chat with this workspace's experience | Send **just `7`** |
| Reload the plugin or settings | Account menu at the bottom left → **Restart** |
| Adjust reminders | Settings → General → **Sound reminders** |
| Accelerate GitHub in the browser too | Settings → General → **GitHub-only proxy** → “Enable browser acceleration” |

## Numeric shortcuts

| Send only this character | What happens |
|---|---|
| `4` | Fold this conversation's lessons, traps and preferences into the current workspace's `经验库.md`; merge by topic, no handoff doc, never auto-promoted to global |
| `6` | Extract the workflow that actually ran cleanly into replayable steps; only when it is worth reusing does it become a workspace skill in `.dsh/skills/<name>/SKILL.md` |
| `7` | Chat with experience: locate only the relevant entries in this workspace's `经验库.md` for the current topic, without reading the whole file |

Only a message that is **exactly** that one digit triggers them: `4.`, `第 4 点` and `66` do not. The shortcuts are carried out by the bundled `session-handoff` skill — not a hard-coded key handler — so DSH follows the workflow above.

The bundle also ships two self-contained method skills: `context-budget` (long-task planning and context/token discipline) and `ponytail` (minimal complete changes, with its three reference guides). The bundled `session-handoff` keeps a lightweight 1–5 weight and real-use count with each experience entry; its `7` lookup ranks by weight.

## GitHub-only proxy (Windows)

- **Inside DSH, automatic.** Model calls, `web_fetch`, Node's global `fetch` and git send only GitHub domains to a local loopback helper; every other host uses a direct pool and never touches the helper.
- **Browser, opt-in.** Only after you click “Enable browser acceleration” does the plugin set a GitHub-only system PAC and a current-user login autostart. Turning it off restores the previous values.
- **GitHub only:** `github.com`, `githubusercontent.com`, `githubassets.com`, `github.io`, `github.dev`, `github.blog`, `githubapp.com`, `githubcopilot.com`, `githubstatus.com`, `ghcr.io`, `git.io` and their subdomains.
- **No global side effects:** no `HTTP(S)_PROXY` in the environment, no `hosts` edit, no certificate install, no admin rights. `gh` and `curl` stay direct by default.
- The first start waits a few seconds for WARP to warm up; GitHub falls back to direct during that time and nothing else is affected.

## Install

From the plugin market, or:

```bash
dsh plugin --profile web add dsh-myxyz
```

For the desktop app's own profile, use:

```bash
dsh plugin --profile desktop add dsh-myxyz
```

Or use **Plugins → Add plugin** and point it at this directory.

Requires DeepSeek Harness `^0.4.0-rc.1` (tested on 0.4.0-rc.1).

- Settings pages, the letter and sound playback need a browser-capable profile (Desktop or `dsh web`).
- **Restart** appears only inside the Desktop (Electron) shell.
- The GitHub-only proxy is Windows-only; other platforms skip it without affecting anything else.
- Do not enable it alongside another plugin that registers the same tools or writes the same global-memory file (`~/.agents/global-memory.json`).

## Boundaries and honest notes

- **Global memory** lives in `~/.agents/global-memory.json`; uninstalling the plugin never deletes rules you wrote. The bundled starter set is only a seed when no file exists; the first edit writes the full set to your file.
- **Plugin state** (letter acknowledgement, proxy config and logs, restart handoff records) lives under `<dshHome>/myxyz/`.
- **Workspace experience** is plain Markdown in your workspace, read and updated by DSH according to the bundled skill. Removing the plugin leaves it untouched.
- **GitHub proxy** generates its own WARP identity cache containing a machine-local private key; it stays under `<dshHome>/myxyz/github-proxy/` and is never shipped in the package. Before uninstalling, turn off “GitHub-only proxy” in Settings → General and remove `<dshHome>/myxyz/github-proxy/`; removing the plugin alone does not undo the system PAC or the login entry.
- Third-party licenses and notices for GitHub-Control and warp-plus (MIT) ship with the package under `lib/github-proxy/`.

## License

MIT. `lib/notify-sound.js` is adapted from `dsh-notify-sound-plus` (MIT); see `LICENSE`. Third-party notices for the GitHub proxy are in `lib/github-proxy/GITHUB-CONTROL-LICENSE`, `lib/github-proxy/bin/THIRD-PARTY-NOTICES.md` and `lib/github-proxy/bin/licenses/warp-plus-LICENSE`.

## Listing authorization

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
