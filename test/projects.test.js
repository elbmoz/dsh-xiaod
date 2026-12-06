import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectProjects, findProject, summarizeProjects, summarizeRolloutEvents, getGitInfo } from '../lib/projects.js'

async function fixtureCodexDir() {
  const base = await fs.mkdtemp(join(tmpdir(), 'xiaod-codex-'))
  const projDir = '/work/pocket-s'
  const day = join(base, 'sessions', '2026', '12', '06')
  await fs.mkdir(day, { recursive: true })
  const lines = [
    JSON.stringify({ type: 'session_meta', payload: { cwd: projDir } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', started_at: 1765000000 } }),
  ]
  await fs.writeFile(join(day, 'rollout-2026-12-06T10-00-00-11111111-2222-3333-4444-555555555555.jsonl'), lines.join('\n') + '\n')
  const done = join(base, 'sessions', '2026', '12', '05')
  await fs.mkdir(done, { recursive: true })
  await fs.writeFile(join(done, 'rollout-2026-12-05T09-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl'), [
    JSON.stringify({ type: 'session_meta', payload: { cwd: '/work/other-app' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', completed_at: 1764900000 } }),
  ].join('\n') + '\n')
  return base
}

const fakeSessions = { list: () => [{ id: 'sess-abcdef', meta: { cwd: '/work/pocket-s', title: '口袋S 开发', running: true } }] }

test('summarizeRolloutEvents: latest event wins', () => {
  const ev = [
    { type: 'event_msg', payload: { type: 'task_started', started_at: 100 } },
    { type: 'event_msg', payload: { type: 'task_complete', completed_at: 200 } },
  ]
  assert.equal(summarizeRolloutEvents(ev).status, 'completed')
  assert.equal(summarizeRolloutEvents([ev[0]]).status, 'running')
  assert.equal(summarizeRolloutEvents([]).status, 'unknown')
})

test('collectProjects aggregates codex + dsh, applies aliases, timestamps present', async () => {
  const codexDir = await fixtureCodexDir()
  const idx = await collectProjects({ sessions: fakeSessions, codexDir, aliases: { '口袋S': 'pocket' }, workbuddyProcesses: 3, now: () => '2026-12-06T00:00:00.000Z' })
  assert.equal(idx.at, '2026-12-06T00:00:00.000Z')
  assert.equal(idx.workbuddy.processes, 3)
  const pocket = findProject(idx, '口袋S')
  assert.equal(pocket.length, 1)
  assert.ok(pocket[0].sources.includes('codex') && pocket[0].sources.includes('dsh'))
  assert.equal(pocket[0].status, 'running')
  assert.ok(pocket[0].updatedAt)
  assert.ok(idx.runningCount >= 1)
  const summary = summarizeProjects(idx, '口袋S')
  assert.ok(summary.includes('进行中'))
  assert.equal(findProject(idx, '不存在的项目xyz').length, 0)
})

test('getGitInfo returns null for non-git / missing dirs instead of throwing', async () => {
  assert.equal(await getGitInfo('/definitely/not/a/real/dir-xyz'), null)
  assert.equal(await getGitInfo(''), null)
})
