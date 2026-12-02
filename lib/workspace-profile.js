/**
 * Workspace profiles: one persona and one experience log per workspace.
 *
 * DeepSeek Harness already loads `<workspace>/AGENTS.md` into the system prompt
 * and scans `<workspace>/.dsh/skills` for workspace-scoped skills. What it does
 * not do is help you *create and keep* those files. That is what this module
 * adds: a Settings page that lists every registered workspace, shows whether it
 * has a persona, an experience log and its own skills, and scaffolds or edits
 * them in place.
 *
 * Every workspace therefore ends up with its own:
 *  - `AGENTS.md`   the persona, responsibilities, red lines and local workflow
 *  - `经验库.md`    facts and traps learned in this workspace only
 *  - `交接-*.md`    one-page handoff notes for a specific project
 *  - `.dsh/skills/<name>/SKILL.md`  skills that exist nowhere else
 *
 * Security: every path is resolved and then compared against the registered
 * workspace list, so the HTTP routes cannot be used to read or write arbitrary
 * files on the machine. Only file names in {@link WRITABLE} are writable.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { readBody, sendJson, trusted } from './http.js'

/** Route prefix for this feature. */
export const WORKSPACE_PREFIX = '/dsh-myxyz/api/workspaces'

/** File names the editor may write. Everything else is read-only or refused. */
const PERSONA_FILE = 'AGENTS.md'
const EXPERIENCE_FILE = '经验库.md'
const HANDOFF_PATTERN = /^交接-.{1,40}-\d{8}\.md$/u
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Largest document the editor will load or save (characters). */
const MAX_DOC = 256 * 1024

/**
 * Today in the user's own timezone.
 *
 * `toISOString()` is UTC: at 00:30 in UTC+8 it still reports yesterday, which
 * puts a handoff note under the wrong date and makes "the newest 交接-*.md"
 * point at the wrong file. Local calendar fields avoid that.
 * @returns {{ iso: string, stamp: string }} `YYYY-MM-DD` and `YYYYMMDD`.
 */
function localDate() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  const iso = `${now.getFullYear()}-${month}-${day}`
  return { iso, stamp: `${now.getFullYear()}${month}${day}` }
}

/**
 * Canonicalize a path, falling back to the input when it does not exist yet.
 * @param {string} path - Raw path.
 * @returns {string} Canonical path when resolvable.
 */
function canonical(path) {
  try {
    return realpathSync.native(path)
  } catch {
    try {
      return realpathSync(path)
    } catch {
      return path
    }
  }
}

/**
 * The registered workspaces as plain objects.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {Promise<{ id: string, title: string, path: string, status: string }[]>} Workspaces.
 */
async function listWorkspaces(ctx) {
  const registry = readRegistry(ctx)
  if (registry === null) return []
  const rows = []
  for (const workspace of registry.list()) {
    let status = 'ok'
    try {
      status = await workspace.status()
    } catch {
      status = 'unknown'
    }
    rows.push({
      id: String(workspace.id),
      title: typeof workspace.title === 'string' ? workspace.title : workspace.path,
      path: workspace.path,
      status,
    })
  }
  return rows
}

/**
 * Reach the workspace registry without making it a hard dependency.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {{ list: () => Iterable<object> } | null} Registry or null.
 */
function readRegistry(ctx) {
  try {
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
    if (registry !== null && typeof registry === 'object' && typeof registry.list === 'function') {
      return /** @type {{ list: () => Iterable<object> }} */ (registry)
    }
  } catch {
    // Service not composed in this profile; the page shows an empty list.
  }
  return null
}

/**
 * Most recently modified handoff notes in a workspace.
 * @param {string} root - Workspace directory.
 * @returns {{ name: string, mtime: number }[]} Handoff files, newest first.
 */
function listHandoffs(root) {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isFile() && HANDOFF_PATTERN.test(entry.name))
      .map(entry => ({ name: entry.name, mtime: statSync(join(root, entry.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 12)
  } catch {
    return []
  }
}

/**
 * Workspace-scoped skills currently on disk.
 * @param {string} root - Workspace directory.
 * @returns {{ name: string, description: string }[]} Skills.
 */
function listSkills(root) {
  const dir = join(root, '.dsh', 'skills')
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map((entry) => {
        const file = join(dir, entry.name, 'SKILL.md')
        let description = ''
        try {
          const raw = readFileSync(file, 'utf8')
          const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(raw)
          if (match !== null) {
            const line = /^description:\s*(.+)$/mu.exec(match[1])
            if (line !== null) description = line[1].replace(/^['"]|['"]$/g, '').trim()
          }
        } catch {
          // A skill directory without SKILL.md is not a skill yet.
        }
        return { name: entry.name, description }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return []
  }
}

/**
 * Read a document if it exists.
 * @param {string} path - File path.
 * @returns {{ exists: boolean, content: string, size: number }} Document state.
 */
function readDoc(path) {
  try {
    const size = statSync(path).size
    if (size > MAX_DOC) return { exists: true, content: '', size }
    return { exists: true, content: readFileSync(path, 'utf8'), size }
  } catch {
    return { exists: false, content: '', size: 0 }
  }
}

/**
 * Everything the Settings page needs for one workspace.
 * @param {string} root - Workspace directory.
 * @returns {object} State.
 */
function describe(root) {
  const persona = readDoc(join(root, PERSONA_FILE))
  const experience = readDoc(join(root, EXPERIENCE_FILE))
  return {
    path: root,
    persona: { exists: persona.exists, size: persona.size },
    experience: { exists: experience.exists, size: experience.size },
    skills: listSkills(root),
    handoffs: listHandoffs(root),
  }
}

/**
 * Make sure a directory exists.
 * @param {string} dir - Directory path.
 * @returns {void}
 */
function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

/**
 * Write a file only when it does not exist yet.
 * @param {string} path - Target file.
 * @param {string} content - Content.
 * @returns {boolean} Whether the file was created.
 */
function createIfAbsent(path, content) {
  if (existsSync(path)) return false
  ensureDir(dirname(path))
  writeFileSync(path, content, 'utf8')
  return true
}

/**
 * Persona skeleton for a new workspace.
 * @param {string} title - Workspace title.
 * @returns {string} Markdown.
 */
function personaTemplate(title) {
  return `# ${title}

## 我是谁

这个工作区的人格与主责，用三五句话写清楚。不同工作区互不干扰：
这里定的身份、红线、目录习惯，只在本目录生效。

- 主责：
- 不做：

## 开场

1. 读 \`经验库.md\` 头部约 80 行（最新条目在最上面）。
2. 读最新的 \`交接-*.md\`，确认这个项目上次停在哪里。
3. 用户没有明确要求回忆时，不要主动翻历史。

## 目录

| 目录 | 放什么 |
|---|---|
| ． | 只放本文件、\`经验库.md\`、\`交接-*.md\` |
| 项目目录 | 每个项目一个文件夹，产物放里面 |

## 流程

- 动手前先复述「我要做什么」，标出补全的假设。
- 宣布「能用 / 修好」之前必须有实测证据；没验证就说不确定。
- 破坏性操作前先备份，并核对绝对路径。

## 汇报

默认 3–8 行，只给结论和下一步；要细节时再展开。
`
}

/**
 * Experience log skeleton for a new workspace.
 * @param {string} title - Workspace title.
 * @returns {string} Markdown.
 */
function experienceTemplate(title) {
  const today = localDate().iso
  return `# ${title} · 工作区经验库

> 只存这个工作区的事实、路径和坑，不往别的文件夹带。
> 新条目写在最上面；一条不超过 5 行，同主题并进已有条目。

---

## ${today} · 初始化

- 这个文件由 dsh-myxyz 创建，用来积累只属于本工作区的经验。
- 记什么：难题的解法（结论 + 可直接粘贴的命令）、问过用户的偏好、搞砸的教训。
- 不记什么：普通操作流水、目标/已完成清单。
`
}

/**
 * Handoff skeleton for one project.
 * @param {string} title - Workspace title.
 * @param {string} project - Project name.
 * @returns {string} Markdown.
 */
function handoffTemplate(title, project) {
  const today = localDate().iso
  return `# 交接 · ${project}

> ${title} · ${today} · 一页纸，写给下一个接手这个项目的人（也可能是未来的你）。

## 做完没有

-

## 还差什么

-

## 关键路径与坑

-

## 下次开场

\`\`\`text
接着 ${project}：先读本文件，再按「还差什么」继续。
\`\`\`
`
}

/**
 * Skill skeleton for a workspace-scoped skill.
 * @param {string} name - Skill name (kebab-case).
 * @param {string} description - One-line description.
 * @returns {string} Markdown with frontmatter.
 */
function skillTemplate(name, description) {
  return `---
name: ${name}
description: ${description}
---

# ${name}

## 什么时候用

（写清楚触发条件。这句话决定模型会不会在正确的时机想起它。）

## 怎么做

1.
2.

## 注意

-
`
}

/**
 * Refuse anything that is not a registered workspace.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {unknown} requested - Path from the request.
 * @returns {Promise<{ ok: true, path: string, title: string } | { ok: false, reason: string }>} Result.
 */
async function resolveWorkspace(ctx, requested) {
  if (typeof requested !== 'string' || requested.trim() === '') return { ok: false, reason: 'missing-path' }
  const target = canonical(requested.trim())
  const workspaces = await listWorkspaces(ctx)
  const hit = workspaces.find(workspace => canonical(workspace.path) === target)
  if (hit === undefined) return { ok: false, reason: 'not-a-workspace' }
  return { ok: true, path: hit.path, title: hit.title }
}

/**
 * Apply one write operation.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {Record<string, unknown>} body - Request body.
 * @returns {Promise<{ ok: true, state: object } | { ok: false, reason: string }>} Result.
 */
async function mutate(ctx, body) {
  const resolved = await resolveWorkspace(ctx, body.path)
  if (!resolved.ok) return resolved
  const root = resolved.path
  const op = body.op

  if (op === 'init') {
    const created = []
    if (createIfAbsent(join(root, PERSONA_FILE), personaTemplate(resolved.title))) created.push(PERSONA_FILE)
    if (createIfAbsent(join(root, EXPERIENCE_FILE), experienceTemplate(resolved.title))) created.push(EXPERIENCE_FILE)
    ensureDir(join(root, '.dsh', 'skills'))
    return { ok: true, state: { ...describe(root), title: resolved.title, created } }
  }

  if (op === 'handoff') {
    const project = typeof body.project === 'string' ? body.project.trim() : ''
    if (project === '' || project.length > 40 || /[\\/:*?"<>|]/u.test(project)) {
      return { ok: false, reason: 'invalid-project' }
    }
    const today = localDate().stamp
    const file = `交接-${project}-${today}.md`
    const created = createIfAbsent(join(root, file), handoffTemplate(resolved.title, project))
    return { ok: true, state: { ...describe(root), title: resolved.title, created: created ? [file] : [] } }
  }

  if (op === 'save') {
    const file = body.file
    if (typeof file !== 'string') return { ok: false, reason: 'missing-file' }
    const allowed = file === PERSONA_FILE || file === EXPERIENCE_FILE || HANDOFF_PATTERN.test(file)
    if (!allowed) return { ok: false, reason: 'not-writable' }
    const content = typeof body.content === 'string' ? body.content : ''
    if (content.length > MAX_DOC) return { ok: false, reason: 'too-large' }
    writeFileSync(join(root, file), content, 'utf8')
    return { ok: true, state: { ...describe(root), title: resolved.title } }
  }

  if (op === 'newskill') {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!SKILL_NAME_PATTERN.test(name)) return { ok: false, reason: 'invalid-skill-name' }
    const description = typeof body.description === 'string' && body.description.trim() !== ''
      ? body.description.trim().replace(/\s+/gu, ' ')
      : `Workspace skill: ${name}`
    const dir = join(root, '.dsh', 'skills', name)
    ensureDir(dir)
    const created = createIfAbsent(join(dir, 'SKILL.md'), skillTemplate(name, description))
    return { ok: true, state: { ...describe(root), title: resolved.title, created: created ? [name] : [] } }
  }

  return { ok: false, reason: 'invalid-op' }
}

/**
 * Mount the workspace routes.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @returns {() => void} Disposer.
 */
export function registerWorkspaceRoutes(ctx) {
  /**
   * Route handler.
   * @param {import('node:http').IncomingMessage} req - Request.
   * @param {import('node:http').ServerResponse} res - Response.
   * @param {string[]} segments - Extra path segments after the prefix.
   * @returns {Promise<void>} Done.
   */
  async function handle(req, res) {
    if (!trusted(req)) {
      sendJson(res, 403, { ok: false, reason: 'forbidden' })
      return
    }

    if (req.method === 'GET') {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const requested = url.searchParams.get('path')
        const file = url.searchParams.get('file')

        // Single-document read: the editor asks for one file at a time.
        if (requested !== null && file !== null) {
          const doc = await readWorkspaceDoc(ctx, requested, file)
          sendJson(res, doc.ok ? 200 : 404, doc)
          return
        }

        // Single-workspace detail.
        if (requested !== null) {
          const resolved = await resolveWorkspace(ctx, requested)
          if (!resolved.ok) {
            sendJson(res, 404, resolved)
            return
          }
          sendJson(res, 200, { ok: true, title: resolved.title, ...describe(resolved.path) })
          return
        }

        const workspaces = await listWorkspaces(ctx)
        const enriched = workspaces.map(workspace => {
          const detail = describe(workspace.path)
          return {
            ...workspace,
            hasPersona: detail.persona.exists,
            hasExperience: detail.experience.exists,
            skillCount: detail.skills.length,
            handoffCount: detail.handoffs.length,
          }
        })
        sendJson(res, 200, { ok: true, workspaces: enriched })
      } catch (error) {
        sendJson(res, 500, { ok: false, reason: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, POST' })
      res.end()
      return
    }

    try {
      const raw = (await readBody(req)).toString('utf8')
      const body = JSON.parse(raw === '' ? '{}' : raw)
      if (typeof body !== 'object' || body === null) throw new Error('invalid body')
      const result = await mutate(ctx, body)
      sendJson(res, result.ok ? 200 : 400, result)
    } catch (error) {
      sendJson(res, 400, { ok: false, reason: error instanceof Error ? error.message : String(error) })
    }
  }

  return ctx.webServer.register({
    kind: 'prefix',
    path: WORKSPACE_PREFIX,
    handler: handle,
  })
}

/**
 * Read one workspace document through the same allow-list the editor uses.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {unknown} requested - Workspace path.
 * @param {unknown} file - Document name.
 * @returns {Promise<{ ok: true, content: string } | { ok: false, reason: string }>} Result.
 */
export async function readWorkspaceDoc(ctx, requested, file) {
  const resolved = await resolveWorkspace(ctx, requested)
  if (!resolved.ok) return resolved
  if (typeof file !== 'string') return { ok: false, reason: 'missing-file' }
  const allowed = file === PERSONA_FILE || file === EXPERIENCE_FILE || HANDOFF_PATTERN.test(file)
  if (!allowed) return { ok: false, reason: 'not-readable' }
  const doc = readDoc(join(resolved.path, file))
  if (!doc.exists) return { ok: false, reason: 'not-found' }
  return { ok: true, content: doc.content }
}

/** Exported for tests and for the client's documentation strings. */
export const FILES = {
  persona: PERSONA_FILE,
  experience: EXPERIENCE_FILE,
  skillsDir: ['.dsh', 'skills'].join(sep),
}