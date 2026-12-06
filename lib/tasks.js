// 任务源适配：Codex 会话日志、WorkBuddy 进程/目录、DSH 自己的会话列表。
// 只读，不改任何外部应用的数据。
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
const TAIL_BYTES = 256 * 1024

/** 读取文件尾部若干字节并按行解析为 JSON 对象。 */
export async function readJsonLinesTail(file, maxBytes = TAIL_BYTES) {
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    const start = Math.max(0, stat.size - maxBytes)
    const length = stat.size - start
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, start)
    const text = buffer.toString('utf8')
    const lines = text.split(/\r?\n/)
    // 尾部读取可能截断第一行，丢掉它
    if (start > 0) lines.shift()
    const rows = []
    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try { rows.push(JSON.parse(trimmed)) } catch { /* 半行或非 JSON */ }
    }
    return rows
  } finally {
    await handle.close()
  }
}

/**
 * 从 Codex rollout 事件里判定任务状态。
 * 从尾部往前找第一个 task_complete / task_started：谁最新谁说了算。
 * @param {Array<object>} events
 * @returns {{status: string, startedAt: string|null, completedAt: string|null, error: string|null, lastText: string}}
 */
export function summarizeCodexEvents(events) {
  const result = { status: 'unknown', startedAt: null, completedAt: null, error: null, lastText: '' }
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    const payload = event?.payload
    if (event?.type !== 'event_msg' || payload === null || typeof payload !== 'object') continue
    if (payload.type === 'task_complete') {
      result.status = payload.error === undefined || payload.error === null ? 'completed' : 'failed'
      result.completedAt = payload.completed_at !== undefined && payload.completed_at !== null
        ? new Date(Number(payload.completed_at) * 1000).toISOString()
        : (event.timestamp ?? null)
      if (payload.error !== undefined && payload.error !== null) {
        result.error = String(payload.error.message ?? payload.error.code ?? payload.error)
      }
      return result
    }
    if (payload.type === 'task_started') {
      result.status = 'running'
      result.startedAt = payload.started_at !== undefined && payload.started_at !== null
        ? new Date(Number(payload.started_at) * 1000).toISOString()
        : (event.timestamp ?? null)
      return result
    }
  }
  return result
}

/** 递归找最近的 rollout 文件。 */
async function listRecentRollouts(root, limit) {
  const files = []
  async function walk(dir, depth) {
    if (depth > 4) return
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full, depth + 1)
      else if (entry.name.endsWith('.jsonl') && entry.name.startsWith('rollout-')) {
        try {
          const stat = await fs.stat(full)
          files.push({ path: full, mtime: stat.mtimeMs, size: stat.size })
        } catch { /* vanished */ }
      }
    }
  }
  await walk(root, 0)
  files.sort((a, b) => b.mtime - a.mtime)
  return files.slice(0, limit)
}

/** 读 Codex 的 thread 标题索引。 */
async function readCodexTitles(codexDir) {
  const map = new Map()
  try {
    const raw = await fs.readFile(join(codexDir, 'session_index.jsonl'), 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        const row = JSON.parse(line)
        if (typeof row.id === 'string') map.set(row.id, String(row.thread_name ?? ''))
      } catch { /* skip */ }
    }
  } catch { /* 没有索引也能工作 */ }
  return map
}

/** 读 rollout 头部的 session_meta，拿 cwd。 */
async function readCodexCwd(file) {
  const handle = await fs.open(file, 'r').catch(() => null)
  if (handle === null) return ''
  try {
    const buffer = Buffer.alloc(32 * 1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8')
    const firstLine = text.split(/\r?\n/, 1)[0]
    const meta = JSON.parse(firstLine)
    return String(meta?.payload?.cwd ?? '')
  } catch {
    return ''
  } finally {
    await handle.close()
  }
}

/**
 * 收集 Codex 最近的任务。
 * @param {{codexDir?: string, limit?: number}} options
 */
export async function collectCodexTasks(options = {}) {
  const codexDir = options.codexDir !== undefined && options.codexDir !== ''
    ? options.codexDir
    : join(homedir(), '.codex')
  const limit = options.limit ?? 5
  const root = join(codexDir, 'sessions')
  const titles = await readCodexTitles(codexDir)
  const files = await listRecentRollouts(root, limit)
  const tasks = []
  for (const file of files) {
    const events = await readJsonLinesTail(file.path)
    const summary = summarizeCodexEvents(events)
    const uuid = UUID_RE.exec(basename(file.path))
    const id = uuid === null ? basename(file.path, '.jsonl') : uuid[1]
    const cwd = await readCodexCwd(file.path)
    tasks.push({
      source: 'codex',
      id,
      title: titles.get(id) || (cwd === '' ? id : basename(cwd)),
      cwd,
      status: summary.status,
      startedAt: summary.startedAt,
      completedAt: summary.completedAt,
      error: summary.error,
      updatedAt: new Date(file.mtime).toISOString(),
      file: file.path,
    })
  }
  return tasks
}

/** WorkBuddy：当前只做进程级判断，配置了数据目录再补任务文件。 */
export async function collectWorkBuddyTasks(options = {}) {
  const running = await new Promise(resolve => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq WorkBuddy.exe', '/FO', 'CSV', '/NH'], { windowsHide: true }, (error, stdout) => {
      if (error !== null) { resolve(0); return }
      resolve((stdout.match(/WorkBuddy\.exe/gi) ?? []).length)
    })
  })
  const tasks = []
  const dir = options.workbuddyDir
  if (typeof dir === 'string' && dir !== '') {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries.slice(0, 20)) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const file = join(dir, entry.name)
        const stat = await fs.stat(file)
        tasks.push({
          source: 'workbuddy',
          id: entry.name,
          title: basename(entry.name, '.json'),
          status: running > 0 ? 'running' : 'idle',
          updatedAt: new Date(stat.mtimeMs).toISOString(),
          file,
        })
      }
    } catch { /* 目录不可读就只报进程数 */ }
  }
  return {
    processes: running,
    running: running > 0,
    tasks,
    note: running > 0 ? 'WorkBuddy 进程在运行' : 'WorkBuddy 未运行',
  }
}

/** DSH 自己的会话：直接读宿主内存里的列表。 */
export function collectDshTasks(sessions) {
  if (sessions === undefined || sessions === null) return []
  let rows = []
  try {
    rows = Array.from(sessions.list())
  } catch {
    return []
  }
  return rows
    .map(row => {
      const meta = row !== null && typeof row === 'object' && row.meta !== null && typeof row.meta === 'object' ? row.meta : {}
      const id = String(row?.id ?? '')
      const cwd = String(meta.cwd ?? row?.cwd ?? '')
      const folder = cwd === '' ? '' : basename(cwd)
      const title = String(meta.title ?? row?.displayTitle ?? row?.title ?? folder ?? '').trim() !== ''
        ? String(meta.title ?? row?.displayTitle ?? row?.title ?? folder)
        : `会话 ${id.slice(-6)}`
      const running = row?.running === true || meta.running === true || row?.status === 'running'
      return {
        source: 'dsh',
        id,
        title,
        cwd,
        status: running ? 'running' : 'active',
        updatedAt: row?.updatedAt ?? null,
      }
    })
    .filter(task => task.id !== '')
}

/** 所有任务源合并。 */
export async function collectTasks({ sessions, config }) {
  const [codex, workbuddy] = await Promise.all([
    collectCodexTasks({ codexDir: config?.codexDir, limit: 5 }).catch(() => []),
    collectWorkBuddyTasks({ workbuddyDir: config?.workbuddyDir }).catch(() => ({ processes: 0, running: false, tasks: [], note: '查询失败' })),
  ])
  const dsh = collectDshTasks(sessions)
  return {
    at: new Date().toISOString(),
    codex,
    workbuddy,
    dsh,
    running: [
      ...codex.filter(task => task.status === 'running'),
      ...dsh.filter(task => task.status === 'running'),
      ...workbuddy.tasks.filter(task => task.status === 'running'),
    ],
  }
}
