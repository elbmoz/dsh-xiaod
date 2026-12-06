import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { parseFrontmatter, loadSkills, matchSkills, SkillRuntime } from '../lib/skills/runtime.js'

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url))

test('parseFrontmatter parses scalars, lists and body', () => {
  const { meta, body } = parseFrontmatter('---\nname: demo\ndescription: 测试\nsafety: mutating\ntriggers:\n  - 你好\n  - 开始\ninputs: [app, project]\n---\n# 正文\n内容')
  assert.equal(meta.name, 'demo'); assert.equal(meta.safety, 'mutating')
  assert.deepEqual(meta.triggers, ['你好', '开始'])
  assert.deepEqual(meta.inputs, ['app', 'project'])
  assert.ok(body.includes('正文'))
})

test('loads the 3 starter skills with correct safety levels', async () => {
  const skills = await loadSkills(SKILLS_DIR)
  assert.deepEqual(skills.map(s => s.id), ['check-project-status', 'open-and-continue', 'read-unread-messages'])
  const byId = Object.fromEntries(skills.map(s => [s.id, s]))
  assert.equal(byId['read-unread-messages'].safety, 'readonly')
  assert.equal(byId['open-and-continue'].safety, 'mutating')
  assert.ok(byId['read-unread-messages'].steps.length >= 3)
  assert.equal(typeof byId['check-project-status'].run, 'function')
})

test('matchSkills ranks trigger hits', async () => {
  const skills = await loadSkills(SKILLS_DIR)
  const m = matchSkills(skills, '谁发的消息，看看未读消息')
  assert.equal(m[0].skill.id, 'read-unread-messages')
  assert.ok(m[0].score >= 10)
  assert.deepEqual(matchSkills(skills, '今天星期几'), [])
})

test('runtime: mutating skill requires confirm, readonly runs', async () => {
  const rt = await SkillRuntime.load(SKILLS_DIR)
  const blocked = await rt.run('open-and-continue', { project: '口袋S' }, {})
  assert.equal(blocked.ok, false); assert.equal(blocked.needsConfirm, true)
  const allowed = await rt.run('open-and-continue', { project: '口袋S' }, {}, { confirm: true })
  assert.equal(allowed.ok, true)
  const status = await rt.run('check-project-status', { project: '口袋S' }, { getProjectStatus: async () => ({ summary: '口袋S 进行中', projects: [{ name: 'pocket-s' }] }) })
  assert.equal(status.ok, true); assert.ok(status.summary.includes('口袋S'))
  assert.equal(rt.list().length, 3)
  assert.equal((await rt.run('nope', {}, {})).ok, false)
})
