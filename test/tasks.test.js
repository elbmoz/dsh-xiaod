import assert from 'node:assert/strict'
import test from 'node:test'
import { summarizeCodexEvents } from '../lib/tasks.js'

const started = { type: 'event_msg', timestamp: '2026-12-06T10:00:00.000Z', payload: { type: 'task_started', started_at: 1796550000 } }
const completed = { type: 'event_msg', timestamp: '2026-12-06T10:05:00.000Z', payload: { type: 'task_complete', completed_at: 1796550300 } }
const failed = { type: 'event_msg', timestamp: '2026-12-06T10:06:00.000Z', payload: { type: 'task_complete', completed_at: 1796550360, error: { message: 'usage limit' } } }

test('最后一条是 task_started 时算进行中', () => {
  const result = summarizeCodexEvents([started])
  assert.equal(result.status, 'running')
  assert.equal(result.startedAt !== null, true)
})

test('最后一条是 task_complete 时算完成', () => {
  const result = summarizeCodexEvents([started, completed])
  assert.equal(result.status, 'completed')
  assert.equal(result.completedAt !== null, true)
})

test('带 error 的完成算失败', () => {
  const result = summarizeCodexEvents([started, failed])
  assert.equal(result.status, 'failed')
  assert.equal(result.error, 'usage limit')
})

test('新的 task_started 覆盖旧完成', () => {
  const secondStart = { type: 'event_msg', timestamp: '2026-12-06T10:10:00.000Z', payload: { type: 'task_started', started_at: 1796550600 } }
  assert.equal(summarizeCodexEvents([started, completed, secondStart]).status, 'running')
})

test('没有任务事件时状态未知', () => {
  assert.equal(summarizeCodexEvents([{ type: 'response_item', payload: {} }]).status, 'unknown')
})
