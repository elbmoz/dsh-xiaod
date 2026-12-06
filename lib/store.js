// 插件自己的配置持久化：DSH 数据目录下的 xiaod.config.json。
// 只存偏好（唤醒词、音色、任务源目录），不存任何凭据。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export class ConfigStore {
  constructor(file) {
    this.file = file
    this.state = this.load()
  }

  load() {
    try {
      const raw = readFileSync(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      return parsed !== null && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  get() {
    return { ...this.state }
  }

  patch(patch) {
    if (patch === null || typeof patch !== 'object') return this.get()
    const next = { ...this.state }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      if (value === null) { delete next[key]; continue }
      next[key] = value
    }
    this.state = next
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    } catch {
      // 写入失败不阻断运行，内存里的值仍然生效
    }
    return this.get()
  }
}
