// PowerShell bridge client. On Windows it talks to a long-lived bridge
// process (scripts/xiaod-bridge.ps1) over stdin/stdout JSON lines, so we do
// not pay a PowerShell cold start per action. On any other platform — or if
// the process dies — calls resolve to { ok:false, available:false } instead
// of throwing, so the plugin loads and tests pass everywhere.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../../scripts/xiaod-bridge.ps1', import.meta.url))

export class PowerShellBridge {
  constructor({ script = SCRIPT, platform = process.platform, spawnImpl = spawn } = {}) {
    this.script = script; this.platform = platform; this.spawnImpl = spawnImpl
    this.child = null; this.seq = 0; this.pending = new Map(); this.available = platform === 'win32'
  }
  get isAvailable() { return this.available }
  #ensure() {
    if (this.platform !== 'win32') return null
    if (this.child) return this.child
    try {
      const child = this.spawnImpl('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, '-Mode', 'serve'],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', line => {
        let msg; try { msg = JSON.parse(line) } catch { return }
        const waiter = this.pending.get(msg.id)
        if (waiter) { this.pending.delete(msg.id); waiter(msg) }
      })
      child.on('error', () => { this.child = null; this.available = false })
      child.on('close', () => { this.child = null; for (const w of this.pending.values()) w({ ok: false, error: 'bridge exited' }); this.pending.clear() })
      this.child = child
      return child
    } catch { this.available = false; return null }
  }
  async call(action, args = {}, { timeoutMs = 20000 } = {}) {
    const child = this.#ensure()
    if (!child) return { ok: false, available: false, error: 'PowerShell bridge unavailable (Windows only)' }
    const id = ++this.seq
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ ok: false, error: `bridge timeout: ${action}` }) }, timeoutMs)
      this.pending.set(id, msg => { clearTimeout(timer); resolve({ available: true, ...msg }) })
      try { child.stdin.write(JSON.stringify({ id, action, ...args }) + '\n') }
      catch (e) { clearTimeout(timer); this.pending.delete(id); resolve({ ok: false, error: String(e?.message ?? e) }) }
    })
  }
  stop() { try { this.child?.kill() } catch {} this.child = null }
}

/** In-memory bridge for tests / non-Windows development. */
export class FakeBridge {
  constructor(handler = null) { this.handler = handler; this.calls = []; this.available = true }
  get isAvailable() { return true }
  async call(action, args = {}) {
    this.calls.push({ action, args })
    if (this.handler) return this.handler(action, args)
    return { ok: true, action }
  }
  stop() {}
}
