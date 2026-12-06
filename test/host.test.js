// 宿主冒烟：不连真实 DSH，用最小 ctx 把插件装起来，验证注册面与 HTTP 契约。
// 覆盖两处容易回归的行为：心跳不开朗读闸门、工具集不能少。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'xiaod-host-'))
const { apply, name, inject } = await import('../index.js')

function createContext() {
  const tools = new Map()
  const sections = []
  const routes = []
  const listeners = []
  const delivered = []
  const session = { id: 'session-test', meta: {} }
  const agent = { session, followup: async message => { delivered.push(message) } }
  const ctx = {
    tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    webServer: { register: route => { routes.push(route); return () => {} } },
    systemPrompt: { section: options => { sections.push(options); return () => {} } },
    effect: (fn, label) => {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
    on: (event, handler) => { listeners.push({ event, handler }); return () => {} },
    logger: { info: () => {}, warn: () => {} },
    sessions: { list: () => [] },
    agents: { list: () => [{ agent }] },
  }
  return { ctx, tools, sections, routes, listeners, delivered }
}

const { ctx, tools, sections, routes, delivered } = createContext()
apply(ctx, {
  autoStart: false,
  speakReplies: false,
  codexDir: join(process.env.DSH_HOME, 'missing-codex'),
})

const handler = routes[0]?.handler

async function call(method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  req.method = method
  req.url = url
  const res = { status: 0, headers: {}, body: '' }
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers }
  res.end = chunk => { res.body = String(chunk ?? '') }
  await handler(req, res)
  return { status: res.status, json: JSON.parse(res.body) }
}

test('插件声明与注册面齐全', () => {
  assert.equal(name, 'xiaod')
  assert.equal(inject.includes('tools'), true)
  assert.deepEqual(
    [...tools.keys()].sort(),
    ['xiaod_open_app', 'xiaod_say', 'xiaod_task_status', 'xiaod_ui', 'xiaod_voice', 'xiaod_windows'],
  )
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/xiaod/api')
  assert.equal(sections[0].name, 'xiaod:voice-persona')
  assert.equal(sections[0].text.includes('【语音】'), true)
})

test('GET /state 返回语音与设置快照', async () => {
  const { status, json } = await call('GET', '/xiaod/api/state')
  assert.equal(status, 200)
  assert.equal(json.voice.listening, false)
  assert.equal(json.settings.wakeWord, '小D')
  assert.equal(json.settings.requireConfirm, false)
  assert.equal(typeof json.seq, 'number')
})

test('GET /events 初始为空', async () => {
  const { json } = await call('GET', '/xiaod/api/events?after=0')
  assert.equal(json.seq, 0)
  assert.deepEqual(json.events, [])
})

test('POST /active 只改投递目标，不打开朗读闸门', async () => {
  const { status, json } = await call('POST', '/xiaod/api/active', { sessionId: 'session-a' })
  assert.equal(status, 200)
  assert.equal(json.preferredSessionId, 'session-a')
  // 闸门开着的话，用户在界面里打字的那一轮也会被念出来。
  assert.equal(json.activeSessionId, null)
})

test('POST /command 记录最近一次指令并进入事件流', async () => {
  await call('POST', '/xiaod/api/command', { text: '看看任务跑得怎么样' })
  const state = await call('GET', '/xiaod/api/state')
  assert.equal(state.json.lastCommand.text, '看看任务跑得怎么样')
  const events = await call('GET', '/xiaod/api/events?after=0')
  assert.equal(events.json.seq > 0, true)
  assert.equal(events.json.events.some(event => event.type === 'command'), true)
})

test('POST /command 空文本返回 400', async () => {
  const { status } = await call('POST', '/xiaod/api/command', { text: '   ' })
  assert.equal(status, 400)
})

test('POST /command 真的把话投进当前会话', async () => {
  const before = delivered.length
  await call('POST', '/xiaod/api/command', { text: '看看磁盘' })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(delivered.length, before + 1)
  assert.equal(delivered.at(-1).content[0].text, '【语音】看看磁盘')
})

test('POST /speak stop 打断当前朗读', async () => {
  const { status, json } = await call('POST', '/xiaod/api/speak', { stop: true })
  assert.equal(status, 200)
  assert.equal(json.ok, true)
})

test('未知路由返回 404', async () => {
  const { status } = await call('GET', '/xiaod/api/nope')
  assert.equal(status, 404)
})
