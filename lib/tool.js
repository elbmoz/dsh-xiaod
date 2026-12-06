// 本地工具定义：把简洁参数描述转成注册表要的 JSON Schema。
// 不依赖 @deepseek-ai/dsh-tools（profile 里的插件解析不到安装目录的包）。
function convert(node) {
  if (node === null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(convert)
  const out = {}
  if (node.type === 'object' && node.properties !== undefined) {
    out.type = 'object'
    out.properties = {}
    for (const [key, value] of Object.entries(node.properties)) out.properties[key] = convert(value)
    const required = Object.entries(node.properties)
      .filter(([, value]) => value !== null && typeof value === 'object' && value.required === true)
      .map(([key]) => key)
    if (required.length > 0) out.required = required
    out.additionalProperties = node.additionalProperties === true
    if (typeof node.description === 'string') out.description = node.description
    return out
  }
  if (node.type === 'array' && node.items !== undefined) {
    out.type = 'array'
    out.items = convert(node.items)
    if (typeof node.description === 'string') out.description = node.description
    return out
  }
  out.type = node.type ?? 'string'
  if (Array.isArray(node.enum)) out.enum = node.enum
  if (typeof node.description === 'string') out.description = node.description
  return out
}

/**
 * 注册表可直接消费的工具定义。
 * @param {object} options name/description/parameters/output/execute
 */
export function defineTool(options) {
  const parameters = convert({ type: 'object', properties: options.parameters ?? {}, additionalProperties: false })
  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: convert(options.output.schema),
      render: options.output.render,
    },
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    execute: options.execute,
  }
}
