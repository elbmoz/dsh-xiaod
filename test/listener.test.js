import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  VoiceListener, normalizeSpeech, matchWake, isExitPhrase, similarity, isEchoOfSpoken,
} from '../lib/voice/listener.js'

test('normalizeSpeech: strips punctuation and folds wake-word homophones', () => {
  assert.equal(normalizeSpeech('小弟，你好！'), '小d你好')
  assert.equal(normalizeSpeech('小 迪。'), '小d')
  assert.equal(normalizeSpeech('晓地'), '小d')
  assert.equal(normalizeSpeech('打开记事本'), '打开记事本')
  assert.equal(normalizeSpeech(''), '')
  assert.equal(normalizeSpeech(null), '')
})

test('matchWake: pure wake -> pending, wake+command -> command, no wake -> ignore', () => {
  assert.equal(matchWake('小D', {}).kind, 'pending')
  assert.equal(matchWake('小弟', {}).kind, 'pending')
  assert.equal(matchWake('你好小D', {}).kind, 'pending')
  const withCmd = matchWake('小D，打开记事本', {})
  assert.equal(withCmd.kind, 'command')
  assert.equal(withCmd.command, '打开记事本')
  assert.equal(matchWake('今天天气不错', {}).kind, 'ignore')
  assert.equal(matchWake('', {}).kind, 'ignore')
})

test('matchWake: inside the 12s pending window the next utterance is the command', () => {
  const now = Date.now()
  const r = matchWake('打开记事本', { pendingUntil: now + 12000, now })
  assert.equal(r.kind, 'command')
  assert.equal(r.command, '打开记事本')
  const expired = matchWake('打开记事本', { pendingUntil: now - 1, now })
  assert.equal(expired.kind, 'ignore')
})

test('isExitPhrase recognizes conversation exit phrases', () => {
  assert.equal(isExitPhrase('结束通话'), true)
  assert.equal(isExitPhrase('退下'), true)
  assert.equal(isExitPhrase('再见'), true)
  assert.equal(isExitPhrase('打开记事本'), false)
})

test('echo判定: similarity and isEchoOfSpoken', () => {
  assert.equal(similarity('你好世界', '你好世界'), 1)
  assert.equal(similarity('', '你好'), 0)
  assert.ok(similarity('已经打开记事本了', '已经打开记事本') >= 0.5)
  assert.equal(isEchoOfSpoken('已经打开记事本了', '已经打开记事本'), true)
  assert.equal(isEchoOfSpoken('帮我查一下项目状态', '已经打开记事本'), false)
  assert.equal(isEchoOfSpoken('随便一句', ''), false)
})

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.killed = false
  child.kill = () => { child.killed = true }
  return child
}

function collect() {
  const events = []
  return { events, onEvent: ev => events.push(ev) }
}

test('VoiceListener chain: ready -> wake -> command in conversation -> exit phrase closes', () => {
  const { events, onEvent } = collect()
  const child = fakeChild()
  const listener = new VoiceListener({ spawnFn: () => child, onEvent, restartDelayMs: 10 })
  listener.start()
  assert.equal(listener.desired, true)

  listener.consume('{"type":"ready","recognizer":"MS-2052-80-DESK","voice":"Microsoft Huihui Desktop"}')
  assert.equal(listener.status().listening, true)
  assert.equal(listener.status().recognizer, 'MS-2052-80-DESK')

  listener.consume('{"type":"hypothesis","text":"小","confidence":0.5}')
  assert.equal(listener.status().partial, '小')
  assert.ok(events.some(e => e.type === 'partial'))

  listener.consume('{"type":"result","text":"小弟","confidence":0.9,"grammar":""}')
  assert.ok(events.some(e => e.type === 'wake'), 'pure wake word should wake')
  assert.equal(listener.conversationActive, true)

  listener.consume('{"type":"result","text":"打开记事本","confidence":0.95,"grammar":""}')
  const cmd = events.find(e => e.type === 'command')
  assert.ok(cmd, 'utterance inside conversation window should be a command')
  assert.equal(cmd.text, '打开记事本')
  assert.equal(cmd.conversation, true)

  listener.consume('{"type":"result","text":"结束通话","confidence":0.95,"grammar":""}')
  assert.equal(listener.conversationActive, false)
  assert.ok(events.some(e => e.type === 'conversation' && e.active === false))

  // Back to wake-only mode: a bare command without the wake word is ignored.
  const before = events.filter(e => e.type === 'command').length
  listener.consume('{"type":"result","text":"打开记事本","confidence":0.95,"grammar":""}')
  assert.equal(events.filter(e => e.type === 'command').length, before)
  assert.ok(events.some(e => e.type === 'transcript' && e.ignored === true))

  listener.stop()
  assert.equal(child.killed, true)
  assert.equal(listener.status().listening, false)
})

test('VoiceListener: wake grammar hit wakes regardless of dictated text', () => {
  const { events, onEvent } = collect()
  const listener = new VoiceListener({ spawnFn: () => fakeChild(), onEvent })
  listener.consume(JSON.stringify({ type: 'result', text: '小的', confidence: 0.8, grammar: 'xiaod-wake' }))
  assert.ok(events.some(e => e.type === 'wake'))
  assert.equal(listener.conversationActive, true)
  listener.endConversation()
})

test('VoiceListener: wake+command in one utterance, low confidence dropped, feedText debug entry', () => {
  const { events, onEvent } = collect()
  const listener = new VoiceListener({ spawnFn: () => fakeChild(), onEvent })
  listener.consume('{"type":"result","text":"小D，看看项目怎么样了","confidence":0.9,"grammar":""}')
  const cmd = events.find(e => e.type === 'command')
  assert.ok(cmd)
  assert.equal(cmd.text, '看看项目怎么样了')
  assert.equal(cmd.wake, true)

  const n = events.length
  listener.consume('{"type":"result","text":"小D","confidence":0.1,"grammar":""}')
  assert.equal(events.length, n, 'low-confidence results are dropped')

  listener.endConversation()
  events.length = 0
  listener.feedText('小弟')
  assert.ok(events.some(e => e.type === 'wake'), 'feedText should drive the same pipeline')
  listener.feedText('结束通话')
  assert.equal(listener.conversationActive, false)
})
