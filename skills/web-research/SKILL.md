---
name: web-research
description: Research discipline for looking things up online. Use when asked to search the web, check a version, verify a fact, identify a project or plugin, or find a solution. Core rules: local facts before web facts, prefer the project's own source over articles, pin versions and exact phrases, require two independent sources plus one actual test before calling something confirmed.
---

# Web research

## 1. Pick the channel before typing a query

The table below is what actually worked from a mainland-China network with no
GitHub API credentials. Your network may differ — treat "blocked" as "blocked
for that setup", not as a law.

| Need | Channel that worked | Avoid |
|---|---|---|
| A raw GitHub file | a GitHub proxy in front of `raw.githubusercontent.com`, or `web_fetch` on the blob page | assuming `raw.githubusercontent.com` or a JS CDN resolves |
| A whole GitHub repo | the repo tarball (`codeload` through the same proxy), extracted locally | walking the tree file by file |
| package metadata | the npm mirror first, the official registry as a fallback | guessing a version from a README |
| Web search (tool) | `web_search_multi` — two markets concurrently, deduplicated, citable | one market only |
| Page text | `web_fetch` | scraping HTML by hand |
| A page behind a login | ask the user to open it in their own browser and copy the content | pretending a headless fetch succeeded |

**Read order: local source > official docs > project README/SPEC > community posts.**
For anything about DeepSeek Harness itself, the installed source is authoritative
and immune to version drift. Read it before believing a blog post.

## 2. Reading the installed Harness source

In a Desktop install the packages live inside `app.asar`. Most tools cannot list
files there, but a plain file read can open an exact path. When you need to
enumerate, extract once:

```bash
npx @electron/asar extract "<path to app.asar>" <output dir>
```

Then grep the extracted tree for the exact symbol, guard or config field you are
chasing. Do this instead of answering from memory when the question is "what does
this version actually do".

## 3. Search discipline

1. **Fan out queries**: 3–6 at once, mixed Chinese and English, beats asking five
   times in a row.
2. **Keep the markets separate**: authoritative technical answers usually live in
   en-US; policy, versions and local pitfalls often only appear in zh-CN.
3. **Pin versions and exact phrases**: `"0.2.2-rc.5"` or `site:github.com <topic>`
   filter far better than a generic sentence.
4. **Fetch the tarball, do not guess paths**: guessing a file path inside a repo
   mostly produces 404s.
5. **Two independent sources plus one test.** Memory and articles both rot. A log
   can be wrong, and a path mentioned in a note may no longer exist.
6. **Separate "the docs say" from "this machine does".** A documented capability
   is a claim about the code, not about the route or version you are running.

## 4. Stop and ask the user when

- The page needs a login or a QR scan.
- The target is a private network address that you cannot reach from here.
- The API costs money per call.
- Sources contradict each other and no test can settle it. Show the contradiction
  rather than picking the convenient side and writing on.

## 5. Known blind spots (say so honestly)

- Without GitHub API access you cannot read issues, PRs or discussions; you only
  see what search surfaces.
- If several engines are blocked, coverage rests on one engine's two markets and
  long-tail English results may be thin.
- Academic databases have no special channel; fetch a specific URL directly.
- Anti-bot pages will break `web_fetch`. Say the page could not be read instead of
  reconstructing what it probably said.