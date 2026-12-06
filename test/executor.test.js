import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DesktopExecutor } from '../lib/desktop/executor.js'
import { PowerShellBridge, FakeBridge } from '../lib/desktop/bridge.js'
import { DesktopActions } from '../lib/desktop/actions.js'

function fakeDesktop({ failFirst = 0, verifyOk = true } = {}) {
  let calls = 0
  return {
    calls: () => calls,
    async snapshot() { return { windows: [{ title: 'App' }] } },
    async act(action) { calls++; if (calls <= failFirst) return { ok: false, error: 'not ready' }; return { ok: true, action } },
    verifyResult: verifyOk,
  }
}

test('executor: observe-act-verify happy path logs steps', async () => {
  const d = fakeDesktop()
  const ex = new DesktopExecutor({ snapshot: d.snapshot, act: d.act })
  const r = await ex.run([{ action: 'open', args: { target: 'x' }, verify: async snap => !!snap.windows.length }])
  assert.equal(r.ok, true)
  assert.equal(r.log.length, 1); assert.equal(r.log[0].verified, true)
})

test('executor: retries a failing action then succeeds', async () => {
  const d = fakeDesktop({ failFirst: 1 })
  const ex = new DesktopExecutor({ snapshot: d.snapshot, act: d.act })
  const r = await ex.run([{ action: 'open', args: {}, retries: 2 }])
  assert.equal(r.ok, true); assert.equal(r.log[0].attempts, 2)
})

test('executor: fallback strategy is used when primary keeps failing verify', async () => {
  const d = {
    async snapshot() { return {} },
    async act(action) { return action === 'click' ? { ok: true, via: 'coords' } : { ok: true, via: 'uia' } },
  }
  const ex = new DesktopExecutor(d)
  let n = 0
  const r = await ex.run([{ action: 'click-uia', args: {}, retries: 0, verify: async () => ++n > 1, fallback: { action: 'click', args: { x: 1, y: 2 } } }])
  assert.equal(r.ok, true); assert.equal(r.log[0].usedFallback, true)
})

test('executor: abort signal stops the plan; hard failure reports failedStep', async () => {
  const d = fakeDesktop()
  const ex = new DesktopExecutor({ snapshot: d.snapshot, act: d.act })
  const ac = new AbortController(); ac.abort()
  const r = await ex.run([{ action: 'open', args: {} }], { signal: ac.signal })
  assert.equal(r.ok, false)
  const bad = new DesktopExecutor({ snapshot: async () => ({}), act: async () => ({ ok: false, error: 'nope' }) })
  const r2 = await bad.run([{ action: 'open', args: {}, retries: 0 }])
  assert.equal(r2.ok, false); assert.equal(r2.failedStep, 0)
})

test('bridge: non-Windows bridge call degrades gracefully, FakeBridge works', async () => {
  const b = new PowerShellBridge({ platform: 'linux' })
  const r = await b.call('windows', {})
  assert.equal(r.ok, false); assert.equal(r.available, false)
  const fake = new FakeBridge(async action => ({ ok: true, echo: action }))
  const actions = new DesktopActions(fake, { aliases: { '记事本': 'notepad' } })
  assert.equal(actions.resolveTarget('记事本'), 'notepad')
  assert.equal((await actions.open('记事本')).echo, 'open')
  assert.equal(fake.calls[0].args.target, 'notepad')
})
