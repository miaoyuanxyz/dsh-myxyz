/**
 * 本地版 defineTool：把 DSH 的参数 DSL 转成标准 JSON Schema。
 *
 * 为什么要自己写：`@deepseek-ai/dsh-tools` 的 defineTool 只能从 DSH 安装目录解析，
 * 而本包是 link 进来的独立目录，没有 node_modules，`import()` 会 ERR_MODULE_NOT_FOUND。
 * 直接把未转换的 DSL 交给 `ctx.tools.register` 又会被 `assertSupportedJsonSchema`
 * 拒绝（DSH 的 DSL 把 `required: true` 写在属性上，标准 JSON Schema 要求父级数组），
 * 结果是工具静默消失。这里只做那一层转换，语义与官方 defineTool 一致。
 *
 * 支持的 DSL 写法（本包实际用到的）：
 *   { type: 'string' | 'number' | 'integer' | 'boolean', description?, enum?, required? }
 *   { type: 'array', items: <spec> }
 *   { type: 'object', additionalProperties?, properties: { key: <spec> }, required? }
 *   { type: 'string', required: true }                         // 属性级 required
 *   { type: 'object', properties: { text: { type: 'string', required: true } } }  // 输出级
 */

/**
 * 递归转换一个 schema 节点：子属性的 `required: true` 提升为父节点 `required` 数组，
 * 并从子属性上移除（标准 JSON Schema 不接受布尔型 required）。
 * @param {unknown} spec - DSL 节点。
 * @returns {unknown} 标准 JSON Schema 节点。
 */
function convertSpec(spec) {
  if (spec === null || typeof spec !== 'object') return spec
  const out = { ...spec }

  if (out.properties !== null && typeof out.properties === 'object' && !Array.isArray(out.properties)) {
    const properties = {}
    const required = []
    for (const [key, value] of Object.entries(out.properties)) {
      properties[key] = convertSpec(value)
      if (value !== null && typeof value === 'object' && value.required === true) required.push(key)
    }
    out.properties = properties
    if (required.length > 0) out.required = required
  }

  if (out.items !== null && typeof out.items === 'object' && !Array.isArray(out.items)) {
    out.items = convertSpec(out.items)
  }

  if (typeof out.required === 'boolean') delete out.required
  return out
}

/**
 * 参数表（`{ key: <spec> }`）→ 标准 JSON Schema 对象。
 * @param {object | undefined} params - 工具参数 DSL。
 * @returns {object} JSON Schema。
 */
function buildParameters(params) {
  const properties = {}
  const required = []
  for (const [key, value] of Object.entries(params ?? {})) {
    properties[key] = convertSpec(value)
    if (value !== null && typeof value === 'object' && value.required === true) required.push(key)
  }
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length > 0 ? { required } : {}),
  }
}

/**
 * 与 `@deepseek-ai/dsh-tools` 的 defineTool 等价的最小实现。
 * @param {object} options - name / description / parameters / output / execute / presentCall。
 * @returns {object} `ctx.tools.register` 可直接接受的工具定义。
 */
export function defineToolLocal(options) {
  const parameters = buildParameters(options.parameters)
  const outputSchema = convertSpec(options.output?.schema ?? { type: 'object', additionalProperties: false, properties: {} })
  const render = options.output?.render ?? ((_args, value) => [{ type: 'text', text: String(value?.text ?? '') }])
  const declareRequired = parameters.required ?? []
  const userExecute = options.execute

  const tool = {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: outputSchema,
      render: (args, value) => render(args, value),
    },
    async execute(args, exec) {
      const given = args ?? {}
      const missing = declareRequired.filter((key) => given[key] === undefined)
      if (missing.length > 0) throw new Error(`invalid arguments: ${missing.join(', ')} is required`)
      return userExecute(given, exec)
    },
  }
  if (typeof options.presentCall === 'function') tool.presentCall = (args) => options.presentCall(args)
  return tool
}