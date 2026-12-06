// Uses ctx.getProjectStatus(query) injected by the host (lib/projects.js).
export async function run(ctx = {}, inputs = {}) {
  const query = String(inputs.project ?? inputs.source ?? '').trim()
  if (typeof ctx.getProjectStatus === 'function') {
    const r = await ctx.getProjectStatus(query)
    return { ok: true, query, summary: typeof r === 'string' ? r : (r?.summary ?? ''), projects: r?.projects ?? [] }
  }
  return { ok: true, planned: true, query, steps: ['解析别名', '读取项目索引', '带时间戳汇总'], note: '未注入项目索引后端：返回执行计划。', projects: [] }
}
