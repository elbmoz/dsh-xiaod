import assert from 'node:assert/strict'
import test from 'node:test'
import { matchWake, normalizeSpeech } from '../lib/voice.js'

test('归一化把同音字折回小d', () => {
  assert.equal(normalizeSpeech('小 地，你好'), '小d你好')
  assert.equal(normalizeSpeech('晓迪'), '小d')
})

test('唤醒词加命令一次说完', () => {
  const result = matchWake('小D，打开记事本')
  assert.equal(result.kind, 'command')
  assert.equal(result.command, '打开记事本')
  assert.equal(result.wake, true)
})

test('只喊唤醒词进入待命', () => {
  assert.equal(matchWake('你好小D').kind, 'pending')
  assert.equal(matchWake('小地').kind, 'pending')
})

test('待命窗口里的下一句直接当命令', () => {
  const result = matchWake('看看任务跑得怎么样', { pendingUntil: Date.now() + 5000 })
  assert.equal(result.kind, 'command')
  assert.equal(result.command, '看看任务跑得怎么样')
})

test('待命窗口过期后忽略闲聊', () => {
  assert.equal(matchWake('看看任务跑得怎么样', { pendingUntil: Date.now() - 1000 }).kind, 'ignore')
  assert.equal(matchWake('今天天气不错').kind, 'ignore')
})

test('同音唤醒词也能触发', () => {
  const result = matchWake('小迪，帮我看看 Codex')
  assert.equal(result.kind, 'command')
  assert.equal(result.command, '帮我看看 Codex')
})

test('唤醒词和命令之间没有标点也能切开', () => {
  assert.equal(matchWake('小D打开记事本').command, '打开记事本')
  assert.equal(matchWake('嗨小D，现在几点了').command, '现在几点了')
  assert.equal(matchWake('小d，打开计算器').command, '打开计算器')
})

test('只喊唤醒词加标点仍然是待命', () => {
  assert.equal(matchWake('小D，').kind, 'pending')
  assert.equal(matchWake('小D！').kind, 'pending')
})

test('空输入与无关文本一律忽略', () => {
  assert.equal(matchWake('').kind, 'ignore')
  assert.equal(matchWake('   ').kind, 'ignore')
  assert.equal(matchWake('小明明在吗').kind, 'ignore')
  assert.equal(matchWake('打开记事本').kind, 'ignore')
})
