/**
 * 推理档位（reasoning effort）的读取与切换。
 *
 * 合并自市场插件 `dsh-auto-reasoning-effort` 的思路，但**不照抄它的做法**：
 * 它在 `agent/request` waterfall 里改写 reasoningEffort，而本机 DSH 0.2.2-rc.5 的
 * `dsh-agent-loop/src/agent.ts` 第 644-646 行已经加了守卫——
 * agent/request 返回的档位若与 step preparation 固定的 selection 不一致，直接抛错。
 * 那条路在本版本走不通，所以这里改成官方提示的正确方式：`agent.model.select()`，
 * 在 step preparation 之前把 selection 写进会话（`model/selection` 事件）。
 *
 * 与自动版的取舍：不做「正则判难度再自动改档」。理由：
 *  1) 判错档的代价不对称——把复杂核对判成 off，用户拿到的是浅答案且不会察觉；
 *  2) 本机模型路由（ark-agent-plan-cn / deepseek-v4.1-flash）是 anthropic-messages，
 *     可用档位由 pi-ai 目录决定，不能假定一定支持 max；
 *  3) 判断难度本来就是这张会话主体该干的事，不该藏进一个插件里。
 *
 * 所以这里只提供两个确定的能力：**查**（当前档位 + 本路由真正支持哪些档位）
 * 和**切**（当前会话的选择，落进会话记录，可被后续轮次复现）。
 */
import { defineToolLocal } from './define-tool.js'

/** 允许写入的档位。真正的合法性由模型的 reasoning.efforts 决定，这里只做早筛。 */
const LEVELS = ['off', 'low', 'high', 'max']

/** 读一次 agent 的当前选择，拿不到就返回 undefined。 */
function currentSelection(exec) {
  const agent = exec?.agent
  if (agent === undefined || agent?.model === undefined) return undefined
  return agent.model.current?.()
}

/**
 * 查这条路由声明了哪些档位。
 *
 * 必须用 `resolveModelInfo`（精确路由）而不是 `listModels`：后者在本机
 * 返回的条目里没有 reasoning 字段（2026-12-02 实测返回「未声明可选档位」，
 * 而同一个模型在 resolveModelInfo 路径上未必一致）。查询失败不抛——
 * 诊断信息拿不到，也不该挡住用户切档。
 */
async function probeEfforts(ctx, provider, model, signal) {
  const empty = { available: [], defaultEffort: undefined, probed: false }
  if (typeof ctx.llm?.resolveModelInfo !== 'function') return empty
  try {
    const info = await ctx.llm.resolveModelInfo(provider, model, signal)
    const reasoning = info?.reasoning
    if (reasoning === undefined) return { ...empty, probed: true }
    return {
      available: (reasoning.efforts ?? []).map((effort) => String(effort.id)),
      defaultEffort: reasoning.defaultEffort === undefined ? undefined : String(reasoning.defaultEffort),
      probed: true,
    }
  } catch {
    return empty
  }
}

/** 把一次查询/切换的结果说成一句人话。 */
function describe({ provider, model, before, after, available, defaultEffort, probed }) {
  const parts = [`${provider}/${model}`]
  parts.push(`当前档位：${after === undefined ? '未设置（跟随模型默认）' : after}`)
  if (before !== undefined && after !== undefined && before !== after) parts.push(`切换前：${before}`)
  if (available.length > 0) parts.push(`本路由可用：${available.join(' / ')}`)
  else if (probed) parts.push('本路由不声明推理档位（切换会导致请求失败）')
  else parts.push('档位未探测到（llm 服务不可用，切换能否生效未知）')
  if (defaultEffort !== undefined) parts.push(`模型默认：${defaultEffort}`)
  return parts.join('；')
}

/**
 * 注册 reasoning_effort 工具。
 * @param {object} ctx - Host 上下文（需要 tools 与 llm）。
 * @returns {() => void} 反注册函数。
 */
export function registerEffortTools(ctx) {
  const tool = defineToolLocal({
    name: 'reasoning_effort',
    description:
      '查看或切换**当前会话**的推理档位（off / high / max）。'
      + '不传 level 就是查看：返回当前档位、这条路由真正支持的档位、模型默认档位。'
      + '传了 level 就切换，写入会话记录，后续轮次沿用。'
      + '机械活（批量改名、读文件、跑命令）用 off 省时间；'
      + '判断类（数据核对、口径裁决、方案权衡、复杂排查）用 max。'
      + '切换只影响本会话的模型选择，不改变 provider/model，也不影响其它会话。',
    parameters: {
      level: {
        type: 'string',
        enum: LEVELS,
        description: '要切换到的档位；省略则只查询当前状态。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          provider: { type: 'string' },
          model: { type: 'string' },
          before: { type: 'string' },
          after: { type: 'string' },
          available: { type: 'array', items: { type: 'string' } },
          defaultEffort: { type: 'string' },
          changed: { type: 'boolean' },
          text: { type: 'string', required: true },
        },
      },
    },
    async execute(args, exec) {
      const selection = currentSelection(exec)
      if (selection === undefined) {
        throw new Error('当前没有可切换的会话模型（可能不在 agent 回合里，或会话还没选定 provider/model）')
      }

      const provider = String(selection.provider)
      const model = String(selection.model)
      const before = selection.reasoningEffort === undefined ? undefined : String(selection.reasoningEffort)
      const { available, defaultEffort, probed } = await probeEfforts(ctx, provider, model, exec?.signal)

      const level = args?.level
      if (level === undefined) {
        const text = describe({ provider, model, before: undefined, after: before, available, defaultEffort, probed })
        return {
          provider, model,
          ...before === undefined ? {} : { before },
          after: before ?? '',
          available,
          ...defaultEffort === undefined ? {} : { defaultEffort },
          changed: false,
          text,
        }
      }

      if (!LEVELS.includes(level)) {
        throw new Error(`不认识的档位 "${level}"；只接受 ${LEVELS.join(' / ')}`)
      }
      // 探测成功但档位表为空 = 这条路由不认推理档位；切换会让下一次请求抛
      // UNSUPPORTED_REASONING_EFFORT（dsh-llm/src/index.ts:937-943），
      // 所以直接拒绝，不把注定失败的选择写进会话记录。
      if (probed && available.length === 0) {
        throw new Error(`${provider}/${model} 不声明推理档位，切换会让下一次请求失败；保持现状即可（实际档位由模型自身决定）。`)
      }
      if (available.length > 0 && !available.includes(level)) {
        throw new Error(`这条路由不支持 "${level}"；可用：${available.join(' / ')}`)
      }

      exec.agent.model.select({ provider, model, reasoningEffort: level })
      const applied = currentSelection(exec)
      const after = applied?.reasoningEffort === undefined ? undefined : String(applied.reasoningEffort)
      const changed = before !== after
      const text = describe({ provider, model, before, after, available, defaultEffort, probed })
        + (changed ? '' : '（保持原状）')

      return {
        provider, model,
        ...before === undefined ? {} : { before },
        after: after ?? '',
        available,
        ...defaultEffort === undefined ? {} : { defaultEffort },
        changed,
        text,
      }
    },
  })

  return ctx.tools.register(tool)
}
