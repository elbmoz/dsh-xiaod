import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SentenceSegmenter, splitSentences } from '../lib/voice/segmenter.js'
import { cleanForSpeech, FakeTtsProvider, StreamingSpeaker } from '../lib/voice/tts.js'

test('segmenter emits sentences as chunks arrive, keeps partial buffered', () => {
  const s = new SentenceSegmenter()
  assert.deepEqual(s.push('项目还在'), [])
  assert.deepEqual(s.push('跑，已经十二分钟。下一'), ['项目还在跑，已经十二分钟。'])
  assert.deepEqual(s.push('步在跑测试！'), ['下一步在跑测试！'])
  assert.deepEqual(s.flush(), [])
})

test('segmenter flush returns trailing partial', () => {
  const s = new SentenceSegmenter()
  s.push('没有句号的尾巴')
  assert.deepEqual(s.flush(), ['没有句号的尾巴'])
})

test('splitSentences handles mixed punctuation and quotes', () => {
  assert.deepEqual(splitSentences('他说“好了。”然后走了？是的！'), ['他说“好了。”', '然后走了？', '是的！'])
})

test('cleanForSpeech strips markdown and code blocks', () => {
  const out = cleanForSpeech('# 标题\n这是 **重点**，代码 ```js\nx()\n``` 在屏幕上。')
  assert.ok(!out.includes('#') && !out.includes('**') && !out.includes('x()'))
  assert.ok(out.includes('重点'))
})

test('StreamingSpeaker speaks sentence by sentence and cancel voids queue', async () => {
  const tts = new FakeTtsProvider()
  const sp = new StreamingSpeaker({ tts })
  sp.pushChunk('第一句。第二')
  sp.pushChunk('句还没完')
  sp.flush()
  await sp.drain()
  assert.deepEqual(tts.spoken, ['第一句。', '第二句还没完'])
  // A sentence still queued behind an in-flight one must be voided by cancel.
  let release
  const slow = { spoken: [], cancelled: 0, speak(t) { this.spoken.push(t); return new Promise(r => { release = r }) }, cancel() { this.cancelled++; release?.(); return true } }
  const sp2 = new StreamingSpeaker({ tts: slow })
  sp2.enqueue('正在念的句子。')
  sp2.enqueue('排队中的句子，不该被念。')
  sp2.cancel()
  await sp2.drain()
  assert.deepEqual(slow.spoken, ['正在念的句子。'])
  assert.ok(slow.cancelled >= 1)
})
