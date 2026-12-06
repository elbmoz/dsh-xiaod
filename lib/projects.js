// Project status index: aggregates the sources that actually know what is
// running — Codex rollout logs, DSH sessions, the WorkBuddy process — plus
// optional git state per project directory. Everything is read-only and
// defensive: a missing source yields an empty contribution, never a throw.
// Every card carries timestamps so answers can say *when* something moved.
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

const TAIL_BYTES = 256 * 1024

export async function readTailLines(file, maxBytes = TAIL_BYTES) {
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    const start = Math.max(0, stat.size - maxBytes)
    const buf = Buffer.alloc(stat.size - start)
    await handle.read(buf, 0, buf.length, start)
    const lines = buf.toString('utf8').split(/\r?\n/)
    if (start > 0) lines.shift()
    return lines
  } finally { await handle.close() }
}

export function summarizeRolloutEvents(events) {
  const out = { status: 'unknown', startedAt: null, completedAt: null, error: null }
  for (let i = events.length - 1; i >= 0; i--) {
    const p = events[i]?.payload
    if (events[i]?.type !== 'event_msg' || !p || typeof p !== 'object') continue
    if (p.type === 'task_complete') {
      out.status = p.error ? 'failed' : 'completed'
      out.completedAt = p.completed_at ? new Date(Number(p.completed_at) * 1000).toISOString() : (events[i].timestamp ?? null)
      if (p.error) out.error = String(p.error.message ?? p.error.code ?? p.error)
      return out
    }
    if (p.type === 'task_started') {
      out.status = 'running'
      out.startedAt = p.started_at ? new Date(Number(p.started_at) * 1000).toISOString() : (events[i].timestamp ?? null)
      return out
    }
  }
  return out
}

async function listRollouts(root, limit = 20) {
  const files = []
  async function walk(dir, depth) {
    if (depth > 4) return
    let entries; try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full, depth + 1)
      else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) {
        try { const s = await fs.stat(full); files.push({ path: full, mtime: s.mtimeMs }) } catch {}
      }
    }
  }
  await walk(root, 0)
  return files.sort((a, b) => b.mtime - a.mtime).slice(0, limit)
}

export async function collectCodexTasks({ codexDir, limit = 10 } = {}) {
  const root = join(codexDir || join(homedir(), '.codex'), 'sessions')
  const tasks = []
  for (const f of await listRollouts(root, limit)) {
    let cwd = '', events = []
    try {
      const lines = await readTailLines(f.path)
      events = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
      const head = await fs.open(f.path, 'r')
      try { const b = Buffer.alloc(32768); const { bytesRead } = await head.read(b, 0, b.length, 0); cwd = String(JSON.parse(b.subarray(0, bytesRead).toString('utf8').split(/\r?\n/, 1)[0])?.payload?.cwd ?? '') } catch {} finally { await head.close() }
    } catch { continue }
    const s = summarizeRolloutEvents(events)
    tasks.push({ source: 'codex', cwd, title: cwd ? basename(cwd) : 'codex', status: s.status, startedAt: s.startedAt, completedAt: s.completedAt, error: s.error, updatedAt: new Date(f.mtime).toISOString() })
  }
  return tasks
}

export function collectDshTasks(sessions) {
  if (!sessions) return []
  let rows = []
  try { rows = Array.from(sessions.list()) } catch { return [] }
  return rows.map(row => {
    const meta = row?.meta && typeof row.meta === 'object' ? row.meta : {}
    const cwd = String(meta.cwd ?? row?.cwd ?? '')
    const title = String(meta.title ?? row?.displayTitle ?? row?.title ?? (cwd ? basename(cwd) : '')).trim()
    return { source: 'dsh', id: String(row?.id ?? ''), cwd, title: title || `会话 ${String(row?.id ?? '').slice(-6)}`, status: (row?.running === true || meta.running === true) ? 'running' : 'active', updatedAt: row?.updatedAt ?? null }
  }).filter(t => t.id)
}

export async function countWorkBuddyProcesses({ platform = process.platform, execImpl = null } = {}) {
  if (platform !== 'win32') return 0
  const run = execImpl ?? ((file, args) => new Promise(res => execFile(file, args, { windowsHide: true }, (e, out) => res(e ? '' : String(out)))))
  try { const out = await run('tasklist', ['/FI', 'IMAGENAME eq WorkBuddy.exe', '/FO', 'CSV', '/NH']); return (out.match(/WorkBuddy\.exe/gi) ?? []).length } catch { return 0 }
}

/** git log -1 + dirty count for a directory; null for non-git / any failure. */
export async function getGitInfo(cwd, { execImpl = null, timeoutMs = 4000 } = {}) {
  if (!cwd) return null
  const run = execImpl ?? ((args) => new Promise(res => execFile('git', args, { cwd, timeout: timeoutMs }, (e, out) => res(e ? null : String(out)))))
  try {
    const log = await run(['log', '-1', '--format=%h%x09%cI%x09%s'])
    if (!log) return null
    const [hash, date, ...subject] = log.trim().split('\t')
    const status = await run(['status', '--porcelain'])
    return { hash, lastCommitAt: date ?? null, subject: subject.join('\t'), dirtyFiles: status ? status.split(/\r?\n/).filter(Boolean).length : 0 }
  } catch { return null }
}

/**
 * Build project cards grouped by working directory.
 * aliases: { '口袋S': 'pocket-s' } — alias name -> keyword matched against cwd/title.
 */
export async function collectProjects({ sessions = null, codexDir = '', aliases = {}, withGit = false, workbuddyProcesses = null, now = () => new Date().toISOString() } = {}) {
  const [codex, wbCount] = await Promise.all([
    collectCodexTasks({ codexDir }).catch(() => []),
    workbuddyProcesses !== null ? Promise.resolve(workbuddyProcesses) : countWorkBuddyProcesses().catch(() => 0),
  ])
  const dsh = collectDshTasks(sessions)
  const byKey = new Map()
  const cardFor = (cwd, title) => {
    const key = cwd || title || 'unknown'
    if (!byKey.has(key)) byKey.set(key, { name: title || (cwd ? basename(cwd) : key), cwd: cwd || '', aliases: [], sources: [], status: 'idle', updatedAt: null, tasks: [], git: null })
    return byKey.get(key)
  }
  for (const t of [...codex, ...dsh]) {
    const card = cardFor(t.cwd, t.title)
    card.tasks.push(t)
    if (!card.sources.includes(t.source)) card.sources.push(t.source)
    if (t.status === 'running') card.status = 'running'
    else if (card.status !== 'running' && t.status === 'failed') card.status = 'failed'
    else if (card.status === 'idle' && t.status) card.status = t.status
    if (t.updatedAt && (!card.updatedAt || t.updatedAt > card.updatedAt)) card.updatedAt = t.updatedAt
  }
  const cards = [...byKey.values()]
  for (const card of cards) {
    for (const [alias, keyword] of Object.entries(aliases ?? {})) {
      const hay = `${card.cwd} ${card.name}`.toLowerCase()
      if (keyword && hay.includes(String(keyword).toLowerCase())) card.aliases.push(alias)
    }
    if (withGit && card.cwd) card.git = await getGitInfo(card.cwd).catch(() => null)
  }
  return {
    at: now(),
    projects: cards.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))),
    workbuddy: { processes: wbCount, running: wbCount > 0 },
    runningCount: cards.filter(c => c.status === 'running').length,
  }
}

export function findProject(index, query) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return index.projects
  return index.projects.filter(p =>
    p.name.toLowerCase().includes(q) || p.cwd.toLowerCase().includes(q) ||
    p.aliases.some(a => a.toLowerCase() === q || q.includes(a.toLowerCase())))
}

export function summarizeProjects(index, query = '') {
  const cards = findProject(index, query)
  if (!cards.length) return query ? `没有找到和「${query}」相关的项目记录。` : '目前没有发现任何项目记录。'
  return cards.map(c => {
    const alias = c.aliases.length ? `（${c.aliases.join('/')}）` : ''
    const state = c.status === 'running' ? '进行中' : c.status === 'completed' ? '已完成' : c.status === 'failed' ? '有失败' : c.status === 'active' ? '在线' : '空闲'
    const git = c.git ? `，最近提交 ${c.git.hash} ${c.git.subject}${c.git.dirtyFiles ? `，${c.git.dirtyFiles} 个文件未提交` : ''}` : ''
    const when = c.updatedAt ? `，更新于 ${c.updatedAt}` : ''
    return `${c.name}${alias}｜${state}｜来源 ${c.sources.join('+')}${when}${git}`
  }).join('\n') + (index.workbuddy ? `\nWorkBuddy 进程：${index.workbuddy.processes} 个` : '')
}
