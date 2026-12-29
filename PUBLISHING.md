# Publishing

How to make this plugin installable and keep its market listing accurate.

## 1. Repository and package

- Repository: `https://github.com/miaoyuanxyz/dsh-myxyz`
- npm package: `dsh-myxyz`
- The repository needs the `dsh-plugin` topic.
- `package.json` declares `dsh.bundle` and `dsh.client`.

Build a local tarball to inspect what ships:

```bash
npm pack
```

The GitHub proxy payload includes two Windows executables and their third-party
notices. The package must never include a WARP identity cache (`wgcf-identity.json`),
runtime logs or `dsh` data directories. All of those live under
`<dshHome>/myxyz/github-proxy/` at runtime.

## 2. Pre-publish checks

- `node --check` every `.js` / `.cjs` file; parse every `.json` file.
- Load the package in an isolated profile against the target DSH version
  (`--dump-config`; both loader rows must compose, no `incompatible-version`).
- On Windows, exercise the first-run letter once (shown, dismissed, state file),
  the memory page save, the restart entry (Desktop shell), and the proxy
  status row. Do not enable system-level browser acceleration on a shared
  machine without intending to change its WinINET PAC and Run key.
- Confirm the published claims against the source; the plugin no longer carries
  workspaces, OCR, desktop tools, multi-engine search or personal skills.

## 3. Market entries

`market-entry.yml` is a reference copy of the awesome-dsh-plugin entry
(`data/plugins/miaoyuanxyz__dsh-myxyz.yml`). When the description, category,
icon or repository URL changes, update that entry via a pull request. Once
listed, the market follows npm `latest` automatically for version updates.

## 4. What a reviewer reads

Keep the description literal:

- Global memory uses `~/.agents/global-memory.json`; it is prompt-level rules,
  not a memory database or automatic summarizer.
- The numeric shortcuts are implemented by the bundled `session-handoff`
  skill; they are not hard-coded UI commands.
- The same bundle ships two self-contained method skills, `context-budget`
  and `ponytail`; they register through DSH's skill provider and do not write
  into a user's `~/.dsh/skills` directory.
- The GitHub-only proxy is **Windows-only**. DSH-internal routing is automatic;
  browser acceleration is opt-in and changes the current user's WinINET PAC
  and Run key. Do not describe it as a global VPN or as working on macOS/Linux.
- The package does not contain WARP credentials or an identity cache.
- Third-party components remain MIT with notices included.
