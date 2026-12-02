/**
 * 本地视觉：用 llama.cpp server 跑 Qwen3-VL-4B（GGUF），给纯文本模型提供读图能力。
 *
 * 设计目标：
 *  - 完全本地、离线：模型和运行时都在插件数据目录内，不往系统盘写大盘文件。
 *  - 零常驻成本：工具被调用时才确保 llama-server 在跑；进程复用，空闲不占 GPU。
 *  - 输出学 modlens：结构化证据（概述 / 元素 / 文字 / 不确定），并强制标注不确定项，
 *    减少小模型编造；同时保留 ocr / ui 两个专用模式。
 *
 * 运行时布局（默认 `<dshHome>/myxyz/vision/`，全部可用环境变量覆盖）：
 *   llama/llama-server(.exe)   llama.cpp 运行时（Vulkan 或任意官方 build）
 *   models/*.gguf              视觉模型 + mmproj 投影文件（自动识别文件名）
 *   llama/server.log           server 日志
 *
 * 2026-12-01 参数调优（本机 RTX 2070 SUPER 8GB 实测）：
 *  - `-c 4096` -> `-c 8192`：一张 2560x1440 截图就吃 3622 prompt tokens，
 *    4096 上下文只剩 88% 余量，一张稍大的图或更长的问题就会截断。
 *  - 加 `-np 1`：单用户场景只有一条请求线，默认 4 slot 纯属浪费。
 *  - 加 `--flash-attn on`：**实测在这张卡上无效**。Vulkan 后端在 Turing（RTX 20 系）
 *    上不支持 K/V 行的 flash attention，日志会打
 *    "Flash Attention over K/V rows not supported, set to disabled"，参数被静默忽略。
 *    保留它无害（换新卡或 llama.cpp 支持后自动受益），但**不要**指望它提速。
 *  - 三者里真正生效的是 `-c 8192` 和 `-np 1`；显存净增实测 4247MiB -> 4827MiB，
 *    8GB 卡上约剩 2.3GB 空闲（同时开 Chrome/微信会降到 1.3GB 左右）。
 *  - 请求体改成「图片在前、文字在后」：**这是收益最大的一项**。llama.cpp 的
 *    slot prompt cache 按前缀匹配，同一张图连续问不同问题时，图片那段 token
 *    完全相同，整段 KV 直接命中。实测 2560×1440（3626 prompt tokens）：
 *    文字在前时每问都重算 2.6s；图片在前时第 2 问起 prompt eval 降到 33ms，
 *    总耗时 2.85s -> 0.14s（约 20 倍）。OCR 精度无差异。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHome } from './paths.js'

const HERE = dirname(fileURLToPath(import.meta.url))
/**
 * Runtime directories. Everything defaults under `<dshHome>/myxyz/vision`
 * so the plugin never writes outside the harness home and never hardcodes a
 * machine-specific path; every value can be overridden by an environment
 * variable for users who keep their models elsewhere.
 */
const VISION_ROOT = process.env.VISION_ROOT || join(dshHome(), 'myxyz', 'vision')
const LLAMA_DIR = process.env.VISION_LLAMA_DIR || join(VISION_ROOT, 'llama')
const MODEL_DIR = process.env.VISION_MODEL_DIR || join(VISION_ROOT, 'models')
const SERVER_NAME = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
const SERVER_EXE = join(LLAMA_DIR, SERVER_NAME)
const LOG_FILE = join(LLAMA_DIR, 'server.log')
const PID_FILE = join(LLAMA_DIR, 'server.pid')
const HOST = '127.0.0.1'
const PORT = Number(process.env.VISION_PORT || 8092)
const BASE = `http://${HOST}:${PORT}`
const START_TIMEOUT_MS = 180_000
const REQUEST_TIMEOUT_MS = 180_000
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

/**
 * 每张图允许的最大视觉 token 数，交给 llama.cpp 的 mtmd 预处理做 smart resize。
 *
 * **这是精度最关键的一个参数，而且方向和直觉相反：给得越多反而越错。**
 * 实测同一张 1773×2364 照片问同样的三处小字（2026-12-01）：
 *   默认(4124 tok) → "停车场除外 / 请勿停车"     ❌
 *   2048          → "特种车除外"（漏字）          ⚠️
 *   2860          → "特种车辆除外 / 禁止停车"     ✅
 *   4096          → "停车场除外 / 请勿停车"       ❌
 * 也消除了 ocr 模式下连续输出几十行"看不清"的重复幻觉。
 * 阿里云官方文档同样指出"超高分辨率图像不会提升识别精度"。
 * 2860 ≈ 1500×2000，与模型训练分布接近。
 */
const IMAGE_MAX_TOKENS = Number(process.env.VISION_IMAGE_MAX_TOKENS || 2860)

/**
 * OCR 专用引擎：PaddleOCR **PP-OCRv6_small**（RapidOCR + ONNX Runtime，纯 CPU）。
 *
 * 为什么 ocr 模式不再用 Qwen3-VL-4B（2026-12-01 对比实测）：
 *   | 场景                     | Qwen3-VL-4B        | PP-OCRv6_small      |
 *   | 医院照片「特种车辆除外」   | 连跑3次只对1次/3.4s | **1次对/1.0s**      |
 *   | 腾讯云界面 2560×1440     | 5.4s，有漏字        | **2.18s，77 行全**  |
 *   | 微信截图 923×695         | 漏约四成           | **0.73s，50 行**    |
 *   | 显存占用                 | 4.8GB              | **0**（CPU）        |
 *
 * 原理差异是关键：VLM 猜「看到什么字」，专用 OCR 先**检测文字框**再逐框识别。
 * PP-OCRv6 检测 Hmean 86.2%，而 Qwen3-VL-235B 只有 38.3%——漏字问题的根源在检测。
 * 模型仅 30MB（det 9.5MB + rec 20.3MB + cls 0.6MB），随 rapidocr 一起装在独立 venv 内。
 *
 * 依赖：`rapidocr` + `onnxruntime` 装在独立 venv，不占 DSH 进程内存。
 */
const OCR_PYTHON = process.env.VISION_OCR_PYTHON
  || join(VISION_ROOT, 'ocr-env', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python')
const OCR_SCRIPT = join(HERE, 'paddle_ocr.py')
/** 'paddle'（默认，PP-OCRv6）或 'vl'（回退到 Qwen3-VL）。 */
const OCR_BACKEND = (process.env.VISION_OCR_BACKEND || 'paddle').toLowerCase()
const OCR_TIMEOUT_MS = Number(process.env.VISION_OCR_TIMEOUT || 120_000)

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
}

const MODES = {
  // 默认走简洁概括：实测输出长度几乎线性决定耗时（约 10.7ms/token），
  // 同一张图「详细描述」176 tok / 2.25s，「两三句概括」39 tok / 0.51s。
  describe: '用两三句话概括这张图：是什么类型的内容、画面主体是什么、什么环境或衣着。不要逐项枚举元素，除非用户明确要求细节。图中有明显文字就顺带提一句，不要逐字罗列。',
  // 需要细节时显式选 detail，代价是输出长、耗时约 4 倍。
  detail: '用中文详细描述这张图片：它是什么场景、有哪些主要元素（人物/物体/结构/颜色），图中有哪些文字请逐字列出。',
  // ocr 必须明示"小字、角落、牌子上"：实现了一次只列大招牌、漏掉警示牌和路锥。
  // 同时强调"画面里没有的文字不要写"——不强调时模型会给模糊的英文行编出
  // "JEEL&FELFED HOSPITAL" 这类不存在的名字。
  ocr: '转写这张图片里的所有可见文字，包括大招牌、小标牌、警示牌、路锥、角落和水印上的字。按位置分组列出，保持原有换行。画面里没有的文字绝对不要写，看不清的写"看不清"而不是猜。',
  ui: '这是一张软件界面截图。请逐项列出界面上的可交互元素（按钮、输入框、菜单、标签、图标）及其文字，并说明它们大致在画面的哪个位置（上/下/左/右/中部），最后用一句话说明当前页面在做什么。',
}

const REPORT_RULE = '不确定或看不清的地方，直接说“不确定”，不要猜测或编造。'

/** 分块模式下每块的附加约束：块边界可能切断文字，要求只看块内完整内容。 */
const TILE_RULE = '这是一张大图切出的一个局部。只转写/描述这个局部里能完整看到的内容；被切掉一半的字不要猜。'

/** 分块临时目录与目标尺寸参数。 */
const TILE_DIR = process.env.VISION_TILE_DIR || join(tmpdir(), 'dsh-myxyz-tiles')
/** 单块期望的长边像素：太小模型看不清，太大又超出视觉 token 预算。 */
const TILE_TARGET_EDGE = Number(process.env.VISION_TILE_EDGE || 1400)
/** 长边超过这个值的图，auto 才会判为"文字可能太密"并考虑切块。 */
const AUTO_TILE_MIN_EDGE = Number(process.env.VISION_TILE_MIN_EDGE || 700)
/** 相邻块重叠比例，避免恰好切断文字。 */
const TILE_OVERLAP = 0.08
/** 单块放大倍率上限，超过就只按 TILE_TARGET_EDGE 缩放到该尺寸。 */
const TILE_MAX_SCALE = 2.5
/** 最多切多少块，防止超大图把耗时拖到不可接受。 */
const TILE_MAX_COUNT = Number(process.env.VISION_TILE_MAX || 9)

/**
 * 空闲一段时间后结束 llama-server，把显存还回去；下次调用会自动重新拉起。
 * 可用 VISION_IDLE_MS 覆盖（默认 15 分钟），设 0 表示常驻。
 */
const IDLE_MS = Number(process.env.VISION_IDLE_MS ?? 15 * 60 * 1000)

/**
 * Find the model and its projector in `MODEL_DIR`.
 *
 * Users download these by hand or through the installer, so the names vary by
 * source and quantisation. Rather than hardcode one filename, pick the largest
 * `.gguf` that is not a projector as the model, and any `.gguf` with `mmproj` in
 * its name as the projector.
 *
 * The result is memoised on the directory's mtime, which changes when a file is
 * added or removed. Caching unconditionally would be wrong: a model installed
 * after the first call would never be seen, and `vision_read` would keep
 * reporting it as missing until the host restarted.
 * @returns {{ model: string, mmproj: string }} Absolute paths, or '' when absent.
 */
let modelCache = null
let modelCacheMtime = -1
function resolveModelFiles() {
  let mtime = -1
  try {
    mtime = statSync(MODEL_DIR).mtimeMs
  } catch {
    mtime = -1
  }
  if (modelCache !== null && modelCacheMtime === mtime) return modelCache
  const result = { model: '', mmproj: '' }
  try {
    const files = readdirSync(MODEL_DIR)
      .filter(name => name.toLowerCase().endsWith('.gguf'))
      .map(name => join(MODEL_DIR, name))
    const projectors = files.filter(file => /mmproj/iu.test(file))
    const plain = files.filter(file => !/mmproj/iu.test(file))
    if (projectors.length > 0) result.mmproj = projectors[0]
    if (plain.length > 0) {
      const qwen = plain.find(file => /qwen/iu.test(file))
      const pool = qwen === undefined ? plain : [qwen, ...plain]
      let best = ''
      let bestSize = -1
      for (const file of pool) {
        try {
          const size = statSync(file).size
          if (size > bestSize) {
            bestSize = size
            best = file
          }
        } catch {
          // A file that disappeared between readdir and stat is simply skipped.
        }
      }
      result.model = best
    }
  } catch {
    // Missing directory: reported as a missing model at start time.
  }
  modelCache = result
  modelCacheMtime = mtime
  return result
}

/**
 * Drop the memoised model lookup. Called after an install so a freshly
 * downloaded checkpoint is picked up without restarting the host.
 * @returns {void}
 */
export function invalidateModelCache() {
  modelCache = null
  modelCacheMtime = -1
}

/** 引擎定义（单引擎：Qwen3-VL-4B）。 */
const ENGINE = {
  key: 'vl',
  label: 'qwen3-vl-4b',
  base: BASE,
  get modelFile() { return resolveModelFiles().model },
  get mmprojFile() { return resolveModelFiles().mmproj },
  pidFile: PID_FILE,
  logFile: LOG_FILE,
  args: [
    '-ngl', '99',
    // 8192 而不是 4096：一张 1440p 截图就吃 3622 prompt tokens。
    '-c', '8192',
    // 单用户只跑一条请求线，默认多 slot 会拆分上下文还占显存。
    '-np', '1',
    // 显式传 on；本卡 Vulkan 不支持 K/V FA，会被强制 disabled（不影响正确性）。
    '--flash-attn', 'on',
    // 视觉 token 上限交给 mtmd 做 smart resize：给太多反而认错小字。
    '--image-max-tokens', String(IMAGE_MAX_TOKENS),
    '--host', HOST, '--port', String(PORT),
    '--jinja',
    '--alias', 'qwen3-vl-4b',
  ],
}

/** 启动中标记与空闲计时器。 */
let starting = null
let idleTimer = null

function killEngine() {
  try {
    const pid = Number(readFileSync(ENGINE.pidFile, 'utf8').trim())
    if (Number.isInteger(pid) && pid > 0) process.kill(pid)
  } catch {
    // 进程已不在，忽略
  }
}

function touchIdle() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  if (!(IDLE_MS > 0)) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    killEngine()
  }, IDLE_MS)
  if (typeof idleTimer.unref === 'function') idleTimer.unref()
}

/**
 * 注册 vision_read 工具。
 *
 * 注意：这里不 import `@deepseek-ai/dsh-tools` 的 defineTool。本包是 link 进来的目录，
 * 目录下没有 node_modules，ESM 解析不到 DSH 自带的那个包（`import()` 会 ERR_MODULE_NOT_FOUND
 * 并被 apply 的 try/catch 吞掉，表现就是工具根本不出现）。改为直接构造 register 接受的
 * 标准 JSON Schema 定义，语义等价：参数校验由 execute 自己做。
 *
 * @param {object} ctx - Cordis 插件上下文。
 * @returns {Promise<() => void>} 卸载时注销工具的 disposer。
 */
export async function registerVisionTools(ctx) {
  const disposer = ctx.tools.register({
    name: 'vision_read',
    description: '用本地 Qwen3-VL-4B 读取图片并返回文字证据（不经过云端、不需要当前模型支持图像输入）。适合识别照片内容、截图文字、界面元素。传入图片绝对路径或 http(s) 地址；相对路径按当前会话工作目录解析；question 可指定要回答的问题。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: '本地图片路径（png/jpg/jpeg/webp/bmp/gif；相对路径按会话工作目录解析），或 http(s) 图片地址。' },
        question: { type: 'string', description: '针对图片的具体问题；不传则按 mode 的默认提示词。问题越具体、要求越简短，回答越快。' },
        mode: { type: 'string', enum: ['describe', 'detail', 'ocr', 'ui'], description: 'describe（默认，两三句概括，最快）、detail（详细描述，约慢 4 倍）、ocr（纯文字转写，走 PP-OCRv6 专用 OCR，纯 CPU、最准、不占显存）、ui（界面元素清单）。' },
        maxTokens: { type: 'integer', description: '输出上限，默认 512，最大 4096。耗时约等于输出 token 数 × 10.7ms，所以压小它确实有效。仅 describe/detail/ui 生效，ocr 走专用引擎时无意义。' },
        tiles: { type: 'string', description: '分块识别：auto、数字（列数）、off（默认）。只对 Qwen3-VL 路径生效；ocr 走 PP-OCRv6 时自带文字检测，不需要。' },
        precise: { type: 'boolean', description: '仅 mode=ocr 生效。true 走 PP-OCRv6 高精度档（识别用 medium、保留原始分辨率），中文字更准但慢 2–3 倍：实测把「上海儿童民中e」修正为「上海儿童医学中心」，「白动禁用」修正为「自动禁用」。默认 false。' },
      },
      required: ['path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const target = typeof args.path === 'string' ? args.path.trim() : ''
      if (target === '') throw new Error('缺少 path：给一个图片路径或 http(s) 地址')

      const mode = typeof args.mode === 'string' && MODES[args.mode] ? args.mode : 'describe'
      const question = typeof args.question === 'string' && args.question.trim() !== ''
        ? args.question.trim()
        : MODES[mode]
      // 默认 512：耗时约等于输出 token × 10.7ms，压小上限能直接省时间。
      const maxTokens = Math.min(Math.max(Number(args.maxTokens ?? 512), 64), 4096)
      const tilesArg = typeof args.tiles === 'string' ? args.tiles.trim().toLowerCase() : 'off'

      // auto 只在 ui 模式生效：describe/detail 是看画面整体，切块反而把主体切碎、
      // 还多花 2 倍时间；ocr 已交给 PP-OCRv6（自带文字检测），不需要切。
      // 显式给数字时用户自己说了算，任何 Qwen3-VL 模式都切。
      const autoTiles = tilesArg === 'auto'
      const explicitTiles = /^\d+$/.test(tilesArg)
      const wantTiles = explicitTiles || (autoTiles && mode === 'ui')

      const image = await loadImage(ctx, exec, target)

      // ocr 模式优先走 PP-OCRv6（CPU，更准更快且不占显存）；不可用或失败时回退 Qwen3-VL。
      if (mode === 'ocr' && OCR_BACKEND === 'paddle' && paddleReady()) {
        try {
          const wantPrecise = args.precise === true
          const result = await runPaddleOcr(image.file, wantPrecise)
          if (image.temporary) { try { rmSync(image.file, { force: true }) } catch { /* 忽略 */ } }
          if (result.ok) {
            const meta = [
              `[图片] ${image.label} (${image.mime}, ${(image.bytes / 1024).toFixed(1)} KB)`,
              `[引擎] ${result.engine ?? 'PP-OCRv6'}（RapidOCR + ONNX Runtime，纯 CPU 不占显存）识别 ${result.lines.length} 行，耗时 ${result.elapsed.toFixed(1)}s`,
              `[提示] 置信度低于 ${LOW_SCORE} 的行已标注，可能是模糊字或被误识别的图标`,
            ].join('\n')
            const body = result.lines
              .map((line) => (line.score < LOW_SCORE ? `${line.text}   [低置信 ${line.score}]` : line.text))
              .join('\n')
            return { text: `${meta}\n---\n${body}` }
          }
          // 失败就落到下面的 VL 路径，不吞掉错误（VL 的提示词会带 REPORT_RULE）。
        } catch {
          // 任何异常都退回 VL，保证 ocr 模式不会因为 OCR 引擎故障而整体失败。
        }
      }

      await ensureServer()

      // 分块：把图切成带重叠的子块，逐块送模型，再按顺序拼接。
      // 实测依据（2026-12-01）：一张 923×695 的微信截图整图只拿到约 725 个图像
      // token，左侧会话列表漏掉约四成；切成 3 块（并适度放大）后基本完整。
      const layout = wantTiles
        ? planTiles(tilesArg, await probeSize(image.file))
        : undefined

      if (layout !== undefined && layout.tiles.length > 1) {
        const started = Date.now()
        const chunks = []
        for (const tile of layout.tiles) {
          const tileFile = await cutTile(image.file, tile, layout.scale)
          if (tileFile === undefined) continue
          const tileImage = readAsDataUrl(tileFile)
          const content = [
            { type: 'image_url', image_url: { url: tileImage } },
            { type: 'text', text: `${question}\n\n${TILE_RULE}\n\n${REPORT_RULE}` },
          ]
          const answer = await chat(content, maxTokens)
          touchIdle()
          const text = answer.text.trim()
          chunks.push(
            text === '' || /^(无文字|看不清|不确定)$/u.test(text)
              ? `【${tile.label}】无文字`
              : `【${tile.label}】\n${text}`,
          )
          try { rmSync(tileFile, { force: true }) } catch { /* 临时文件删不掉就算了 */ }
        }
        const elapsed = (Date.now() - started) / 1000
        if (image.temporary) { try { rmSync(image.file, { force: true }) } catch { /* 忽略 */ } }
        const meta = [
          `[图片] ${image.label} (${image.mime}, ${(image.bytes / 1024).toFixed(1)} KB, 原图 ${layout.imageWidth}×${layout.imageHeight})`,
          `[引擎] qwen3-vl-4b 本地推理，分块 ${layout.cols}列×${layout.rows}行 = ${layout.tiles.length} 块（放大 ${layout.scale}×），总耗时 ${elapsed.toFixed(1)}s`,
          `[显存] 服务空闲 ${Math.round(IDLE_MS / 60000)} 分钟后自动退出并归还显存；VISION_IDLE_MS=0 可改为常驻`,
        ].join('\n')
        return { text: `${meta}\n---\n${chunks.join('\n\n')}` }
      }

      // 图片放在文字前面：llama.cpp 的 slot prompt cache 是前缀匹配，
      // 同一张图连续问不同问题时，图片那段 token 完全相同 → 整段 KV 命中。
      // 实测（2560×1440，3626 prompt tokens）：text-first 每问都重算 2.6s，
      // image-first 第 2 问起 prompt eval 降到 33ms（约 80 倍），精度无差异。
      const content = [
        { type: 'image_url', image_url: { url: image.dataUrl } },
        { type: 'text', text: `${question}\n\n${REPORT_RULE}` },
      ]
      const answer = await chat(content, maxTokens)
      touchIdle()
      if (image.temporary) { try { rmSync(image.file, { force: true }) } catch { /* 忽略 */ } }

      const vision = answer.usage?.prompt_tokens
      const meta = [
        `[图片] ${image.label} (${image.mime}, ${(image.bytes / 1024).toFixed(1)} KB)`,
        `[引擎] qwen3-vl-4b（ctx 8192 / 单 slot / 视觉上限 ${IMAGE_MAX_TOKENS} tok）本地推理，耗时 ${(answer.elapsed / 1000).toFixed(1)}s${answer.usage ? `，prompt ${vision ?? '?'} tok，输出 ${answer.usage.completion_tokens ?? '?'} tok` : ''}`,
        `[显存] 服务空闲 ${Math.round(IDLE_MS / 60000)} 分钟后自动退出并归还显存；VISION_IDLE_MS=0 可改为常驻`,
      ].join('\n')
      return { text: `${meta}\n---\n${answer.text}` }
    },
    presentCall: () => ({ card: 'generic', title: 'Read image with local vision', kind: 'read' }),
  })

  return () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (typeof disposer === 'function') disposer()
  }
}

/**
 * 检查 server 是否健康。
 * @returns {Promise<boolean>} 200 且 status=ok 时为 true。
 */
async function healthy() {
  try {
    const res = await fetch(`${ENGINE.base}/health`, { signal: AbortSignal.timeout(2500) })
    if (!res.ok) return false
    const body = await res.json().catch(() => null)
    return body === null || body.status === 'ok' || body.status === undefined
  } catch {
    return false
  }
}

/** 启动 llama-server（分离进程，日志落盘），并等它把模型加载完。 */
async function startServer() {
  if (!existsSync(SERVER_EXE)) {
    throw new Error(`llama-server not found at ${SERVER_EXE}. Run the local-vision setup from Settings → Local vision, or set VISION_LLAMA_DIR to the directory that contains ${SERVER_NAME}.`)
  }
  const { model, mmproj } = resolveModelFiles()
  if (model === '' || mmproj === '') {
    throw new Error(`No Qwen vision model found in ${MODEL_DIR}. Put one .gguf model file and its mmproj .gguf in that directory, or set VISION_MODEL_DIR.`)
  }
  for (const file of [model, mmproj]) {
    if (!existsSync(file)) throw new Error(`Missing model file: ${file}`)
  }
  mkdirSync(LLAMA_DIR, { recursive: true })
  const log = openSync(ENGINE.logFile, 'a')
  const child = spawn(SERVER_EXE, [
    '-m', model,
    '--mmproj', mmproj,
    ...ENGINE.args,
  ], {
    cwd: LLAMA_DIR,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
  })
  child.unref()
  if (child.pid) writeFileSync(ENGINE.pidFile, String(child.pid), 'utf8')

  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 800))
    if (await healthy()) return
  }
  throw new Error(`本地视觉服务 180s 内没起来。日志尾部：\n${readLogTail()}`)
}

/** 确保 server 可用：健康就直接用，否则串行启动。 */
async function ensureServer() {
  if (await healthy()) {
    touchIdle()
    return
  }
  if (starting === null) {
    starting = startServer().finally(() => { starting = null })
  }
  await starting
  touchIdle()
}

function readLogTail() {
  try {
    const text = readFileSync(ENGINE.logFile, 'utf8')
    return text.split(/\r?\n/).slice(-30).join('\n')
  } catch {
    return '(读不到日志)'
  }
}

/** 读图片尺寸；ffprobe 不可用或读不出时返回 undefined。 */
async function probeSize(file) {
  return await new Promise((resolve) => {
    let done = false
    const finish = (value) => { if (!done) { done = true; resolve(value) } }
    try {
      const child = spawn('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0',
        // csv=p=0 输出形如 "923,695"；加表头或用 csv:s=x 都解析不了。
        '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      let out = ''
      child.stdout.on('data', (chunk) => { out += chunk })
      child.on('error', () => finish(undefined))
      child.on('close', () => {
        const m = out.trim().match(/^(\d+),(\d+)$/)
        finish(m ? { width: Number(m[1]), height: Number(m[2]) } : undefined)
      })
      const timer = setTimeout(() => { try { child.kill() } catch { /* 已退出 */ } ; finish(undefined) }, 8000)
      if (typeof timer.unref === 'function') timer.unref()
    } catch {
      finish(undefined)
    }
  })
}

/**
 * 计算分块方案。
 *
 * **auto 不能只看像素尺寸**：实测一张 923×695 的微信截图只触发 725 个图像 token
 * （视觉上限是 2860 的 25%），但与像素大小无关——整图送礼模型时它把图缩得太小，
 * 文字就糊成一团，左侧列表漏掉四成。像素级阈值会把这张图判成"不用切"，正是反例。
 *
 * 所以 auto 用「距离上一档更近」的保守切法：长边超过 AUTO_TILE_MIN_EDGE 才判为
 * 需要放大，块数按长边 / TILE_TARGET_EDGE 取整后再上调一档，确保小字图至少切 2 块。
 * 显式给数字时完全按用户指定。
 * @param {string} tilesArg - 'auto' 或数字（指定列数）。
 * @param {{width:number,height:number}|undefined} size - 原图尺寸。
 * @returns {{cols:number,rows:number,scale:number,imageWidth:number,imageHeight:number,tiles:Array}|undefined}}
 */
function planTiles(tilesArg, size) {
  if (size === undefined || size.width <= 0 || size.height <= 0) return undefined

  let cols
  let rows
  if (/^\d+$/.test(tilesArg)) {
    cols = Math.min(Math.max(Number(tilesArg), 1), TILE_MAX_COUNT)
    rows = Math.max(1, Math.round(cols * size.height / size.width))
  } else {
    // auto：按长边除以目标边长，向上取整；长边超过 AUTO_TILE_MIN_EDGE 时至少 2 列。
    const longEdge = Math.max(size.width, size.height)
    const ratio = longEdge / TILE_TARGET_EDGE
    // 向上取整到整数档：0.66 → 1，0.9 → 1，1.0 → 1，1.1 → 2。
    const steps = Math.max(1, Math.ceil(ratio))
    const wantTile = ratio >= 1 || (longEdge >= AUTO_TILE_MIN_EDGE && longEdge < TILE_TARGET_EDGE)
    const n = wantTile ? Math.max(2, steps) : 1
    if (n <= 1) return undefined
    // 按长宽比分配行列。
    if (size.width >= size.height) {
      cols = n
      rows = Math.max(1, Math.round(n * size.height / size.width))
    } else {
      rows = n
      cols = Math.max(1, Math.round(n * size.width / size.height))
    }
  }
  // 控制总块数：按面积比例一起降。
  while (cols * rows > TILE_MAX_COUNT && (cols > 1 || rows > 1)) {
    if (cols >= rows && cols > 1) cols -= 1
    else if (rows > 1) rows -= 1
    else break
  }
  if (cols === 1 && rows === 1) return undefined

  const tileW = Math.ceil(size.width / cols)
  const tileH = Math.ceil(size.height / rows)
  const overlapX = Math.round(tileW * TILE_OVERLAP)
  const overlapY = Math.round(tileH * TILE_OVERLAP)
  const scale = Math.min(TILE_MAX_SCALE, Math.max(1, TILE_TARGET_EDGE / Math.max(tileW, tileH)))

  const tiles = []
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = Math.max(0, c * tileW - overlapX)
      const y = Math.max(0, r * tileH - overlapY)
      const w = Math.min(size.width - x, tileW + overlapX * 2)
      const h = Math.min(size.height - y, tileH + overlapY * 2)
      tiles.push({ index: tiles.length, x, y, w, h, label: `第${r + 1}行第${c + 1}列` })
    }
  }
  return {
    cols, rows, scale, imageWidth: size.width, imageHeight: size.height, tiles,
  }
}

/**
 * 按分块方案裁出一块并放大，落成临时 JPEG。
 * @param {string} file - 原图路径。
 * @param {object} tile - planTiles 给出的一块。
 * @param {number} scale - 放大倍率。
 * @returns {Promise<string|undefined>} 临时文件路径。
 */
async function cutTile(file, tile, scale) {
  try {
    mkdirSync(TILE_DIR, { recursive: true })
  } catch {
    return undefined
  }
  const outSize = `${Math.round(tile.w * scale)}:${Math.round(tile.h * scale)}`
  const out = join(TILE_DIR, `t${Date.now()}-${tile.index}-${Math.random().toString(36).slice(2, 7)}.jpg`)
  const ok = await new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    try {
      const child = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', file,
        '-vf', `crop=${tile.w}:${tile.h}:${tile.x}:${tile.y},scale=${outSize}:flags=lanczos`,
        '-q:v', '3', out,
      ], { windowsHide: true, stdio: 'ignore' })
      child.on('error', () => finish(false))
      child.on('close', (code) => finish(code === 0 && existsSync(out)))
      const timer = setTimeout(() => { try { child.kill() } catch { /* 已退出 */ } ; finish(false) }, 20_000)
      if (typeof timer.unref === 'function') timer.unref()
    } catch {
      finish(false)
    }
  })
  return ok ? out : undefined
}

/** 把本地文件读成 data URL（分块模式下每块单独编码）。 */
function readAsDataUrl(file) {
  const buf = readFileSync(file)
  const mime = MIME[extname(file).toLowerCase()] ?? sniffMime(buf) ?? 'image/jpeg'
  return `data:${mime};base64,${buf.toString('base64')}`
}

/** 低置信度阈值：低于它的行在输出里加标注，避免把图标误识别当成正文。 */
const LOW_SCORE = Number(process.env.VISION_OCR_LOW_SCORE || 0.75)

/** PP-OCRv6 是否可用：Python 解释器和桥接脚本都要在。 */
function paddleReady() {
  return existsSync(OCR_PYTHON) && existsSync(OCR_SCRIPT)
}

/**
 * 调 PP-OCRv6 桥接脚本，返回识别到的行。
 * @param {string} file - 已解析到本地的图片路径（URL 图片已由 loadImage 落盘）。
 * @param {boolean} precise - true 走 rec=medium + 长边 3500（更准但慢 2–3 倍）。
 * @returns {Promise<{ok: boolean, lines: Array<{text: string, score: number}>, elapsed: number, engine?: string, error?: string}>}
 */
async function runPaddleOcr(file, precise) {
  return await new Promise((resolve) => {
    let done = false
    const finish = (value) => { if (!done) { done = true; resolve(value) } }
    const empty = (error) => finish({ ok: false, lines: [], elapsed: 0, error })

    try {
      const argv = [OCR_SCRIPT, file, '--json']
      if (precise) argv.push('--precise')
      const child = spawn(OCR_PYTHON, argv, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        // 强制 UTF-8，否则 Windows 控制台代码页会把中文 JSON 弄成乱码。
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      })
      let out = ''
      child.stdout.on('data', (chunk) => { out += chunk })
      child.on('error', () => empty('无法启动 Python（检查 VISION_OCR_PYTHON）'))
      child.on('close', () => {
        // 脚本只打印一行 JSON，前面可能混着 rapidocr 的日志。
        const jsonLine = out.split(/\r?\n/).find((line) => line.trim().startsWith('{'))
        if (jsonLine === undefined) return empty('桥接脚本没有输出 JSON')
        let parsed
        try {
          parsed = JSON.parse(jsonLine)
        } catch {
          return empty('桥接脚本输出无法解析')
        }
        if (!parsed.ok) return empty(parsed.error ?? '识别失败')
        return finish({
          ok: true,
          lines: Array.isArray(parsed.lines) ? parsed.lines : [],
          elapsed: Number(parsed.elapsed ?? 0),
          engine: typeof parsed.engine === 'string' ? parsed.engine : undefined,
        })
      })
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* 已退出 */ }
        empty('OCR 超时')
      }, OCR_TIMEOUT_MS)
      if (typeof timer.unref === 'function') timer.unref()
    } catch {
      empty('启动 OCR 子进程失败')
    }
  })
}

/** 会话工作目录：相对路径必须按它解析，而不是宿主进程的 cwd。 */
async function resolveCwd(ctx, exec) {
  try {
    const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
    const agent = exec?.agent
    if (workingDirectory !== undefined && agent !== undefined) {
      const cwd = await workingDirectory.ensure(agent, exec?.signal)
      if (typeof cwd === 'string' && cwd !== '') return cwd
    }
  } catch {
    // 服务不可用或没有会话时退回进程 cwd
  }
  return process.cwd()
}

const SIGNATURES = [
  { mime: 'image/png', test: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: 'image/jpeg', test: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', test: (b) => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  { mime: 'image/gif', test: (b) => b.length >= 6 && (b.toString('ascii', 0, 6) === 'GIF87a' || b.toString('ascii', 0, 6) === 'GIF89a') },
  { mime: 'image/bmp', test: (b) => b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d },
]

/**
 * 用文件头识别格式：扩展名缺失或写错时兜底，与内置 read_image 的做法一致。
 * @param {Buffer} buf - 文件字节。
 * @returns {string|undefined} 识别出的 MIME。
 */
function sniffMime(buf) {
  for (const sig of SIGNATURES) {
    if (sig.test(buf)) return sig.mime
  }
  return undefined
}

/**
 * 把本地路径或 http(s) URL 读成 data URL。
 *
 * 不再自己做 ffmpeg 缩图：llama.cpp 的 mtmd 预处理会按 `--image-max-tokens`
 * 做 smart resize（按 patch 对齐，比 ffmpeg 更贴近模型训练分布）。
 * 实测自己缩图反而因为尺寸不在最优区间而认错小字。
 * @param {object} ctx - 插件上下文（相对路径要靠它取会话工作目录）。
 * @param {object} exec - 工具执行上下文。
 * @param {string} pathOrUrl - 图片路径或地址。
 * @returns {Promise<{dataUrl: string, file: string, label: string, bytes: number, mime: string}>} 图片数据。
 */
async function loadImage(ctx, exec, pathOrUrl) {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    // 先探 content-length：超过上限直接拒，不白下载一遍。
    const head = await fetch(pathOrUrl, { method: 'HEAD', signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
    const declared = Number(head?.headers.get('content-length') ?? NaN)
    if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
      throw new Error(`图片 ${(declared / 1024 / 1024).toFixed(1)}MB 超过上限 ${MAX_IMAGE_BYTES / 1024 / 1024}MB，先压缩`)
    }
    const res = await fetch(pathOrUrl, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new Error(`下载图片失败：HTTP ${res.status}`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > MAX_IMAGE_BYTES) throw new Error(`图片超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB，先压缩`)
    const header = res.headers.get('content-type') || 'image/jpeg'
    const declaredMime = header.split(';')[0].trim().toLowerCase()
    const mime = MIME[`.${declaredMime.split('/')[1] ?? ''}`] !== undefined && declaredMime.startsWith('image/')
      ? declaredMime
      : (sniffMime(buf) ?? 'image/jpeg')
    // 落一个临时文件，分块模式要靠它裁切；用完由调用方删。
    try {
      mkdirSync(TILE_DIR, { recursive: true })
      const ext = extname(pathOrUrl.split('?')[0]).toLowerCase()
      const tmp = join(TILE_DIR, `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${MIME[ext] ? ext : '.img'}`)
      writeFileSync(tmp, buf)
      return {
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`, file: tmp, label: pathOrUrl, bytes: buf.length, mime, temporary: true,
      }
    } catch {
      // 落盘失败也不影响整图直读。
      return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, file: '', label: pathOrUrl, bytes: buf.length, mime }
    }
  }

  let file = isAbsolute(pathOrUrl) ? pathOrUrl : join(await resolveCwd(ctx, exec), pathOrUrl)
  if (!existsSync(file)) throw new Error(`找不到图片：${file}`)
  const st = statSync(file)
  if (!st.isFile()) throw new Error(`不是文件：${file}`)
  if (st.size > MAX_IMAGE_BYTES) {
    throw new Error(`图片 ${(st.size / 1024 / 1024).toFixed(1)}MB 超过上限，先压缩到 12MB 以内`)
  }
  const buf = readFileSync(file)
  // 扩展名只作声明，真实格式以文件头为准（无扩展名、扩展名写错都能救回来）。
  const byExtension = MIME[extname(file).toLowerCase()]
  const sniffed = sniffMime(buf)
  const mime = byExtension ?? sniffed
  if (mime === undefined) throw new Error(`不支持的图片格式：${extname(file) || '(无扩展名)'}，且文件头不是 PNG/JPEG/WebP/BMP/GIF`)
  if (byExtension !== undefined && sniffed !== undefined && byExtension !== sniffed) {
    throw new Error(`扩展名声明 ${byExtension}，但文件头是 ${sniffed}；按真实格式改名后再读`)
  }
  return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, file, label: file, bytes: buf.length, mime }
}

/**
 * 调本地 OpenAI 兼容接口。
 * @param {Array<object>} content - user 消息的 content 数组。
 * @param {number} maxTokens - 输出上限。
 * @returns {Promise<{text: string, elapsed: number, usage: object|null}>} 模型回答。
 */
async function chat(content, maxTokens) {
  const started = Date.now()
  const res = await fetch(`${ENGINE.base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: ENGINE.label,
      messages: [{ role: 'user', content }],
      max_tokens: maxTokens,
      temperature: 0.1,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const elapsed = Date.now() - started
  const text = await res.text()
  if (!res.ok) throw new Error(`本地视觉服务返回 ${res.status}：${text.slice(0, 500)}`)
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`本地视觉服务返回了非 JSON：${text.slice(0, 300)}`)
  }
  const answer = body?.choices?.[0]?.message?.content
  if (typeof answer !== 'string' || answer.trim() === '') {
    throw new Error(`本地视觉服务没有返回文本：${text.slice(0, 300)}`)
  }
  return { text: answer.trim(), elapsed, usage: body?.usage ?? null }
}
