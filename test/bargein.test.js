import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BargeInController, isBackchannel } from '../lib/voice/bargein.js'

test('backchannel while speaking yields instead of cancelling', () => {
  const c = new BargeInController()
  c.startListening(); c.startThinking(); c.startSpeaking()
  const epoch = c.epoch
  const d = c.onUserSpeech('嗯', { confidence: 0.9 })
  assert.equal(d.action, 'yield')
  assert.equal(c.epoch, epoch) // turn NOT cancelled
  assert.equal(c.state, 'speaking')
  assert.equal(c.yielding, true)
})

test('substantive speech while speaking is a barge-in and bumps epoch', () => {
  const c = new BargeInController()
  c.startListening(); c.startSpeaking()
  const d = c.onUserSpeech('先别念了，去看看微信', { confidence: 0.9 })
  assert.equal(d.action, 'barge-in')
  assert.equal(c.epoch, 1)
  assert.equal(c.state, 'listening')
})

test('low confidence while speaking is ignored as likely echo', () => {
  const c = new BargeInController()
  c.startListening(); c.startSpeaking()
  assert.equal(c.onUserSpeech('项目还在跑已经十二分钟', { confidence: 0.2 }).action, 'ignore')
  assert.equal(c.state, 'speaking')
})

test('normal turn when listening is a command; endConversation resets to idle', () => {
  const c = new BargeInController()
  c.startListening()
  assert.equal(c.onUserSpeech('打开记事本').action, 'command')
  c.endConversation()
  assert.equal(c.state, 'idle')
  assert.equal(isBackchannel('好的'), true)
  assert.equal(isBackchannel('打开微信'), false)
})
