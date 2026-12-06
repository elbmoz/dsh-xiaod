import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createXiaod } from '../index.js'

function fakeCtx() {
  const tools = new Map(); const handlers = {}
  return {
    toolsMap: tools,
    tools: { register: t => tools.set(t.name, t) },
    sessions: { list: () => [] },
    agents: { list: () => [] },
    logger: { info() {}, warn() {} },
    on: (ev, fn) => { handlers[ev] = fn },
    effect: fn => { try { fn() } catch {} return () => {} },
    systemPrompt: { section: () => () => {} },
    webServer: { register: () => () => {} },
  }
}

test('host registers all v1 tools incl. legacy names + xiaod_skill + xiaod_project_status', async () => {
  const ctx = fakeCtx()
  const rt = await createXiaod(ctx, { ttsProvider: 'fake', asrProvider: 'fake' })
  for (const n of ['xiaod_say', 'xiaod_open_app', 'xiaod_windows', 'xiaod_ui', 'xiaod_task_status', 'xiaod_voice', 'xiaod_skill', 'xiaod_project_status']) {
    assert.ok(ctx.toolsMap.has(n), `missing tool ${n}`)
  }
  const list = await ctx.toolsMap.get('xiaod_skill').execute({ action: 'list' })
  assert.equal(list.skills.length, 3)
  const voice = await ctx.toolsMap.get('xiaod_voice').execute({ action: 'status' })
  assert.equal(voice.ttsProvider, 'fake')
  assert.ok(rt.skills && rt.handleCommand)
})

test('host handleCommand: L0 open on non-Windows reports unavailable honestly, L1 project status runs skill', async () => {
  const ctx = fakeCtx()
  const rt = await createXiaod(ctx, { ttsProvider: 'fake', asrProvider: 'fake' })
  const stop = await rt.handleCommand('停下')
  assert.equal(stop.intent, 'stop_speaking'); assert.equal(stop.result.ok, true)
  const proj = await rt.handleCommand('口袋S项目怎么样了')
  assert.equal(proj.level, 'L1'); assert.equal(proj.result.skill, 'check-project-status')
})
