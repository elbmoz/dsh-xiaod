// Action primitives: the only verbs the executor / skills may use.
// Every primitive goes through the bridge and returns a plain result object;
// none of them throws for ordinary failure.
export class DesktopActions {
  constructor(bridge, { aliases = {} } = {}) { this.bridge = bridge; this.aliases = aliases }
  resolveTarget(target) {
    const v = String(target ?? '').trim()
    return v ? (this.aliases[v] ?? v) : ''
  }
  async open(target, { args = '', workdir = '' } = {}) {
    const resolved = this.resolveTarget(target)
    if (!resolved) return { ok: false, error: 'target 为空' }
    return this.bridge.call('open', { target: resolved, args, workdir }, { timeoutMs: 20000 })
  }
  async windows(filter = '') { return this.bridge.call('windows', { filter }) }
  async focus(window) { return this.bridge.call('uia', { window, action: 'activate' }) }
  async click({ window, name = '', automationId = '', controlType = '', x, y } = {}) {
    return this.bridge.call('uia', { window: window ?? '', action: 'click', name, automationId, controlType, x: x ?? -1, y: y ?? -1 })
  }
  async setText({ window, name = '', automationId = '', text = '' } = {}) {
    return this.bridge.call('uia', { window: window ?? '', action: 'set_text', name, automationId, text })
  }
  async keys({ window, keys = '' } = {}) { return this.bridge.call('uia', { window: window ?? '', action: 'keys', keys }) }
  async paste({ window, text = '' } = {}) { return this.bridge.call('uia', { window: window ?? '', action: 'paste', text }) }
  async tree({ window, limit = 30 } = {}) { return this.bridge.call('uia', { window: window ?? '', action: 'tree', limit }) }

  /** Poll a check function until it passes or the timeout elapses. */
  async waitFor(check, { timeoutMs = 8000, intervalMs = 250 } = {}) {
    const deadline = Date.now() + timeoutMs
    let last
    for (;;) {
      last = await check()
      if (last) return { ok: true, value: last }
      if (Date.now() >= deadline) return { ok: false, error: 'wait_for timeout', value: last }
      await new Promise(r => setTimeout(r, intervalMs))
    }
  }
  /** Verify = read state back and let the caller judge it. */
  async verify(check) { const v = await check(); return { ok: !!v, value: v } }
}
