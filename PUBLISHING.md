# Publishing

How to get this plugin installable by other people and listed in the market.
Nothing here is automatic; every step is a command you run or a page you click.

## 1. Push the repository

The plugin is not installable by anyone until it exists at a URL. Local commits
are not publication.

```bash
cd E:/Work/dsh-myxyz
git remote add origin https://github.com/miaoyuan666/dsh-myxyz.git
git push -u origin main
```

Then, on the repository page: **Settings → Topics → add `dsh-plugin`**. The
catalog requires that topic; without it the submission is rejected.

## 2. Wait a day

The catalog's CI checks that the repository is at least **1 day old** when the
pull request runs. A repo created and submitted within the same hour fails with
a red X and no reviewer involved. Pushing today and submitting tomorrow is the
normal path; resubmitting later carries no penalty.

## 3. Optional but recommended: a prebuilt tarball

Marketplaces prefer a prebuilt package over building from source, and a release
asset also gives users a stable download:

```bash
cd E:/Work/dsh-myxyz
npm pack                                  # produces dsh-myxyz-0.1.0.tgz
```

Attach `dsh-myxyz-0.1.0.tgz` to a GitHub Release tagged `v0.1.0`, then point the
catalog entry at it. Two rules matter:

- the asset name must **not** carry a version if you use
  `releases/latest/download/...` — that path resolves `latest` at request time
  but takes the filename literally, so a versioned name works today and 404s on
  the next release;
- or pin the tag and keep the version in the filename, which is the normal
  convention and never rots.

Nothing here requires npm. Publishing to npm only adds a download count.

## 4. Submit the catalog entry

The market list lives in
[`awesome-dsh-plugin/awesome-dsh-plugin`](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin),
**not** in the market app's own repository. One file per plugin:

```
data/plugins/miaoyuan666__dsh-myxyz.yml
```

The payload is in `market-entry.yml` in this repository — copy those lines
(without this repo's comment header) into the new file. The filename must equal
the slug the `url` produces, which is why it is `miaoyuan666__dsh-myxyz.yml`.

Then open a pull request against that repository. One entry is enough; a PR may
carry at most three.

### What CI checks

| Check | Requirement |
|---|---|
| filename | equals the slug from `url` |
| `url` | `https://github.com/owner/repo` shape |
| `category` | one of the documented values |
| `description.en` | present, non-empty, single line |
| `icon` / `tarball` | GitHub-hosted, correct file type |
| repository | declares `dsh.bundle` in `package.json` |
| repository age | at least 1 day old |

`package.json` here already declares both `dsh.bundle` and `dsh.client`.

## 5. What a reviewer reads (CI cannot check this)

A maintainer opens the repository and checks the entry's claims against the
code. Keep the description literal:

- do not claim browser automation (it is not bundled — see `docs/DETAIL.md`)
- do not claim macOS or Linux desktop control (Windows only)
- do not claim the vision model ships with the plugin (it is downloaded by the
  installer)
- numbers, if any, must match reality

Overstating is the usual reason an otherwise fine plugin is sent back.

## 6. After the PR

- A maintainer may apply `held: author` and ask for a change. Push to the same
  branch and leave one comment; do not open a new PR.
- Once merged, the README is regenerated automatically — do not edit it by hand.
- The list only filters by repository state; entries whose repo is archived or
  dormant get removed after review.

## Local pre-check

To run the catalog's own validation before submitting:

```bash
git clone https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
cd awesome-dsh-plugin
npm ci
node scripts/generate-readme.mjs    # exits non-zero and names the problem
```