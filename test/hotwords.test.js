import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HotwordCorrector, DEFAULT_HOTWORDS } from '../lib/voice/hotwords.js'

test('corrects workbody and 口袋s to canonical names', () => {
  const c = new HotwordCorrector()
  assert.equal(c.correctText('workbody 正在进行哪些项目'), 'WorkBuddy 正在进行哪些项目')
  assert.equal(c.correctText('口袋s项目怎么样了'), '口袋S项目怎么样了')
  assert.equal(c.correctText('小弟，打开威信'), '小D，打开微信')
})

test('reports applied corrections and leaves clean text untouched', () => {
  const c = new HotwordCorrector()
  const r = c.correct('看看 Codex 的任务')
  assert.equal(r.text, '看看 Codex 的任务')
  assert.deepEqual(r.corrections, [])
  assert.ok(c.correct('workbody').corrections.length === 1)
})

test('custom corrections are honoured and defaults include key names', () => {
  const c = new HotwordCorrector({ corrections: [['哈尼', 'Harness']] })
  assert.equal(c.correctText('哈尼里跑着'), 'Harness里跑着')
  for (const w of ['WorkBuddy', '口袋S', 'Codex', 'DSH']) assert.ok(DEFAULT_HOTWORDS.includes(w) || c.hotwords.includes(w))
})
