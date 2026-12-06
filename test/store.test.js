import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ConfigStore } from '../lib/store.js'

const freshFile = () => join(mkdtempSync(join(tmpdir(), 'xiaod-store-')), 'nested', 'xiaod.config.json')

test('补丁落盘，新实例能读回', () => {
  const file = freshFile()
  const store = new ConfigStore(file)
  assert.deepEqual(store.get(), {})
  store.patch({ wakeWord: '小D', aliases: { 记事本: 'notepad' } })
  const again = new ConfigStore(file)
  assert.equal(again.get().wakeWord, '小D')
  assert.deepEqual(again.get().aliases, { 记事本: 'notepad' })
})

test('null 删键，undefined 跳过', () => {
  const store = new ConfigStore(freshFile())
  store.patch({ wakeWord: '小D', speakReplies: true })
  store.patch({ speakReplies: null, requireConfirm: undefined })
  assert.equal('speakReplies' in store.get(), false)
  assert.equal('requireConfirm' in store.get(), false)
  assert.equal(store.get().wakeWord, '小D')
})

test('坏 JSON 回落成空配置，不抛', () => {
  const file = freshFile()
  new ConfigStore(file).patch({ wakeWord: '小D' })
  writeFileSync(file, '{ 这不是 json', 'utf8')
  assert.deepEqual(new ConfigStore(file).get(), {})
})

test('非对象补丁原样返回当前值', () => {
  const store = new ConfigStore(freshFile())
  store.patch({ wakeWord: '小D' })
  assert.equal(store.patch(null).wakeWord, '小D')
  assert.equal(store.patch('oops').wakeWord, '小D')
})
