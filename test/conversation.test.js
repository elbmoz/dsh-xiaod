import assert from 'node:assert/strict'
import test from 'node:test'
import { VoiceService, isEchoOfSpoken, isExitPhrase, similarity } from '../lib/voice.js'

const makeVoice = () => {
  const events = []
  const voice = new VoiceService({ wakeWord: '小D', onEvent: event => events.push(event) })
  return { voice, events }
}
const line = (text, extra = {}) => JSON.stringify({ type: 'result', text, confidence: 0.9, grammar: '', ...extra })

test('唤醒后进入通话窗口', () => {
  const { voice, events } = makeVoice()
  voice.consume(line('小D', { grammar: 'xiaod-wake' }))
  assert.equal(events.at(-1).type, 'wake')
  assert.equal(voice.conversationActive, true)
})

test('通话窗口里不带唤醒词也当命令', () => {
  const { voice, events } = makeVoice()
  voice.consume(line('小D', { grammar: 'xiaod-wake' }))
  voice.consume(line('打开记事本'))
  const last = events.at(-1)
  assert.equal(last.type, 'command')
  assert.equal(last.text, '打开记事本')
  assert.equal(last.conversation, true)
})

test('没进通话窗口时，闲聊不算命令', () => {
  const { voice, events } = makeVoice()
  voice.consume(line('打开记事本'))
  assert.equal(events.some(event => event.type === 'command'), false)
})

test('说结束通话就退出通话窗口', () => {
  const { voice, events } = makeVoice()
  voice.consume(line('小D', { grammar: 'xiaod-wake' }))
  voice.consume(line('结束通话'))
  assert.equal(voice.conversationActive, false)
  assert.equal(events.at(-1).type, 'conversation')
  assert.equal(events.at(-1).active, false)
})

test('部分识别结果透给浮球，出结果后清空', () => {
  const { voice, events } = makeVoice()
  voice.consume(JSON.stringify({ type: 'hypothesis', text: '打开记' }))
  assert.deepEqual(events.at(-1), { type: 'partial', text: '打开记' })
  voice.consume(line('打开记事本'))
  assert.equal(voice.status().partial, '')
})

test('唤醒后说唤醒词也能带命令', () => {
  const { voice, events } = makeVoice()
  voice.consume(line('小D，看看任务'))
  const last = events.at(-1)
  assert.equal(last.type, 'command')
  assert.equal(last.text, '看看任务')
})

test('退出词识别', () => {
  assert.equal(isExitPhrase('结束通话。'), true)
  assert.equal(isExitPhrase('再见'), true)
  assert.equal(isExitPhrase('打开记事本'), false)
})

test('回声判定：自己的话被麦克风吃回去', () => {
  assert.equal(isEchoOfSpoken('现在打开记事本', '现在打开记事本，已经好了'), true)
  assert.equal(isEchoOfSpoken('打开记事本', '现在打开记事本，已经好了'), true)
  assert.equal(isEchoOfSpoken('帮我看下磁盘空间', '现在打开记事本，已经好了'), false)
})

test('相似度：空串为 0，同义标点视为相同', () => {
  assert.equal(similarity('', '你好'), 0)
  assert.equal(similarity('你好', '你好。'), 1)
})
