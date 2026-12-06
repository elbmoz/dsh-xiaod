import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

// Tiny JSON config store: read once, patch + persist, tolerate corrupt files.
export class ConfigStore {
  constructor(file) { this.file = file; this.cache = null }
  get() {
    if (this.cache) return this.cache
    try {
      // Synchronous-free design is awkward for plugin apply(); use a cached
      // async load via load() and fall back to {} until it resolves.
      return this.cache ?? {}
    } catch { return {} }
  }
  async load() {
    try {
      const raw = await fs.readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      this.cache = parsed && typeof parsed === 'object' ? parsed : {}
    } catch { this.cache = {} }
    return this.cache
  }
  async patch(patchObj) {
    await this.load()
    const next = { ...this.cache }
    for (const [k, v] of Object.entries(patchObj ?? {})) {
      if (v === null) delete next[k]; else next[k] = v
    }
    this.cache = next
    try {
      await fs.mkdir(dirname(this.file), { recursive: true })
      await fs.writeFile(this.file, JSON.stringify(next, null, 2), 'utf8')
    } catch { /* persistence is best-effort; runtime config still applies */ }
    return next
  }
}
