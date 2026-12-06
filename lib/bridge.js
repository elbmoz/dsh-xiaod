// Windows PowerShell 桥：一次调用 = 一个 powershell.exe 进程。
// 参数走 UTF-8 JSON 文件，避免中文经过命令行代码页时被破坏。
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../scripts/xiaod.ps1', import.meta.url))

/**
 * 运行一个 PowerShell 动作并返回它最后一行 JSON。
 * @param {string} action probe|speak|windows|open|uia
 * @param {object} payload 传给脚本的参数对象
 * @param {{timeoutMs?: number}} [options]
 */
export function runPowerShell(action, payload = {}, options = {}) {
  const timeoutMs = options.timeoutMs ?? 20000
  const dir = mkdtempSync(join(tmpdir(), 'xiaod-'))
  const file = join(dir, 'payload.json')
  writeFileSync(file, JSON.stringify(payload ?? {}), 'utf8')
  return new Promise(resolve => {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', SCRIPT, '-Action', action, '-PayloadFile', file,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    // 允许调用方拿到进程句柄，用来中途打断（比如朗读时被用户插话）
    if (typeof options.onSpawn === 'function') {
      try { options.onSpawn(child) } catch { /* 回调不该影响执行 */ }
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* temp dir */ }
      resolve(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already gone */ }
      finish({ ok: false, error: `PowerShell ${action} 超时（${timeoutMs}ms）`, stdout: stdout.slice(-2000) })
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => finish({ ok: false, error: error.message }))
    child.on('close', code => {
      const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      let parsed
      for (let index = lines.length - 1; index >= 0; index--) {
        try { parsed = JSON.parse(lines[index]); break } catch { /* not json */ }
      }
      if (parsed === undefined) {
        finish({ ok: false, error: `PowerShell ${action} 没有返回 JSON`, code, stderr: stderr.slice(-2000), stdout: stdout.slice(-2000) })
        return
      }
      if (parsed.ok !== true && parsed.error !== undefined && parsed.error !== '') {
        finish({ ...parsed, ok: false, code })
        return
      }
      finish({ ...parsed, ok: parsed.ok !== false })
    })
  })
}
