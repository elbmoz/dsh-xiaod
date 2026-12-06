import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanForSpeech } from '../lib/speech.js'

test('代码块替换成一句提示', () => {
  const text = cleanForSpeech('改好了：\n```js\nconsole.log(1)\n```\n可以跑了')
  assert.equal(text.includes('```'), false)
  assert.equal(text.includes('代码已放在会话里'), true)
})

test('去掉 Markdown 标记与列表符号', () => {
  const text = cleanForSpeech('## 结果\n- **完成**了\n- 还有 `两` 步')
  assert.equal(text.includes('#'), false)
  assert.equal(text.includes('**'), false)
  assert.equal(text.includes('- '), false)
  assert.equal(text.includes('两'), true)
})

test('超长文本按句截断并加省略号', () => {
  const text = cleanForSpeech('第一句话。第二句话。第三句话。', 8)
  assert.equal(text.endsWith('……'), true)
  assert.equal(text.length <= 12, true)
})
