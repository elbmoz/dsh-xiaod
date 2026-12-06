// 桌面操作：窗口枚举、启动应用、UI 自动化，全部经 PowerShell 桥执行。
import { runPowerShell } from './bridge.js'

export class Desktop {
  constructor({ aliases, logger }) {
    this.aliases = aliases !== null && typeof aliases === 'object' ? aliases : {}
    this.logger = logger
  }

  resolveTarget(target) {
    const value = String(target ?? '').trim()
    if (value === '') return ''
    return this.aliases[value] ?? value
  }

  async windows(filter = '') {
    return runPowerShell('windows', { filter }, { timeoutMs: 15000 })
  }

  async open({ target, args = '', workdir = '' }) {
    const resolved = this.resolveTarget(target)
    if (resolved === '') return { ok: false, error: 'target 为空' }
    return runPowerShell('open', { target: resolved, args, workdir }, { timeoutMs: 20000 })
  }

  async uia(payload) {
    return runPowerShell('uia', payload, { timeoutMs: 25000 })
  }
}
