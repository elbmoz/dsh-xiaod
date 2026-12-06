// Mutating skill — the runtime confirm gate runs before this is called.
// Uses ctx.openApp(name) and ctx.fillText({window, text}) when injected.
export async function run(ctx = {}, inputs = {}) {
  const target = String(inputs.app ?? inputs.project ?? '').trim()
  const prompt = String(inputs.prompt ?? '')
  const done = []
  if (target && typeof ctx.openApp === 'function') { await ctx.openApp(target); done.push(`已打开 ${target}`) }
  if (prompt && typeof ctx.fillText === 'function') {
    const r = await ctx.fillText({ window: target, text: prompt })
    if (r?.ok === false) return { ok: false, error: r.error ?? '填入失败', done }
    done.push('已填入文本')
  }
  if (!done.length) return { ok: true, planned: true, target, steps: ['打开目标', '等待窗口', '填入文本', '回读验证'], note: '未注入桌面后端：返回执行计划，未实际操作电脑。' }
  return { ok: true, target, done }
}
