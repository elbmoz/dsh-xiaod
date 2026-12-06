// Generic unread-message reader. Uses whatever the host injected:
// ctx.openApp(name), ctx.readUnread(app) or ctx.desktop (executor facade).
// With no desktop backend it returns a plan instead of pretending to read.
export async function run(ctx = {}, inputs = {}) {
  const app = String(inputs.app ?? '').trim()
  if (typeof ctx.readUnread === 'function') {
    const r = await ctx.readUnread(app)
    return { ok: true, app, unread: r?.unread ?? [], summary: r?.summary ?? '' }
  }
  if (typeof ctx.openApp === 'function' && app) await ctx.openApp(app)
  return {
    ok: true, planned: true, app,
    steps: ['打开应用', '定位未读会话', '逐条读取发送人与内容', '汇总播报'],
    note: '未注入桌面读取后端：返回 SOP 执行计划，未实际读取任何消息。',
    unread: [],
  }
}
