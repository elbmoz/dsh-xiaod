import { test } from 'node:test'
import assert from 'node:assert/strict'
import { route, splitSpokenDisplay } from '../lib/router.js'
import { HotwordCorrector } from '../lib/voice/hotwords.js'

const corrector = new HotwordCorrector()

test('L0: stop speaking is deterministic', () => {
  const r = route('停下')
  assert.equal(r.level, 'L0'); assert.equal(r.intent, 'stop_speaking')
})

test('L0: end conversation', () => {
  assert.equal(route('结束通话').intent, 'end_conversation')
})

test('L0: open app extracts target', () => {
  const r = route('打开记事本')
  assert.equal(r.level, 'L0'); assert.equal(r.intent, 'open_app'); assert.equal(r.target, '记事本')
  assert.equal(route('帮我打开微信').target, '微信')
})

test('L1: unread messages routes to skill, extracts app', () => {
  const r = route('微信谁给我发消息了')
  assert.equal(r.level, 'L1'); assert.equal(r.skill, 'read-unread-messages'); assert.equal(r.inputs.app, '微信')
  assert.equal(route('有没有未读消息').skill, 'read-unread-messages')
})

test('L1: project status by source and by project name', () => {
  const a = route('WorkBuddy 正在进行哪些项目，怎么样了')
  assert.equal(a.level, 'L1'); assert.equal(a.skill, 'check-project-status'); assert.equal(a.inputs.source, 'WorkBuddy')
  const b = route('口袋S 项目进行了哪些，怎么样了', { hotwordCorrector: corrector })
  assert.equal(b.skill, 'check-project-status'); assert.equal(b.inputs.project, '口袋S')
})

test('L1: open project routes to open-and-continue', () => {
  const r = route('打开口袋S项目')
  assert.equal(r.skill, 'open-and-continue')
})

test('L2: open dialogue falls through', () => {
  const r = route('你觉得今天天气适合跑步吗')
  assert.equal(r.level, 'L2'); assert.equal(r.intent, 'dialogue')
})

test('splitSpokenDisplay: spoken is short, display is full', () => {
  const full = '项目已经完成了。这是第二句细节，讲了很多实现过程。这是第三句，更多细节在这里继续展开说明。'
  const { spoken, display } = splitSpokenDisplay(full)
  assert.equal(display, full)
  assert.ok(spoken.length < full.length)
  assert.ok(spoken.startsWith('项目已经完成了'))
})

test('splitSpokenDisplay: explicit 口播 marker wins', () => {
  const { spoken } = splitSpokenDisplay('口播：已经打开微信了。\n---\n后面是完整记录……')
  assert.equal(spoken, '已经打开微信了。')
})
