// 语音输出：SAPI 合成，串行排队，长回复压缩成可听的摘要。
import { runPowerShell } from './bridge.js'

const MAX_SAY_CHARS = 600

/** 去掉 Markdown 噪音，只留适合朗读的句子。 */
export function cleanForSpeech(text, maxChars = MAX_SAY_CHARS) {
  if (typeof text !== 'string') return ''
  let value = text
    .replace(/```[\s\S]*?```/g, '（代码已放在会话里）')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]*/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/^\s*[-+*]\s+/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
  if (value.length > maxChars) {
    const cut = value.slice(0, maxChars)
    const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('\n'))
    value = `${(stop > maxChars * 0.5 ? cut.slice(0, stop + 1) : cut).trim()}……`
  }
  return value
}

export class Speech {
  constructor({ voiceName, maxChars, logger }) {
    this.voiceName = voiceName ?? ''
    this.maxChars = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : MAX_SAY_CHARS
    this.logger = logger
    this.chain = Promise.resolve()
    this.last = { text: '', at: 0, ok: false }
    this.muted = false
    this.pending = false
    this.current = null
    this.cancelled = false
    this.spoken = ''
  }

  setMuted(muted) {
    this.muted = muted === true
  }

  get speaking() {
    return this.pending === true
  }

  /** 正在念（或刚念完）的文本，用来判断麦克风收到的这句是不是自己的回声。 */
  get lastSpoken() {
    return this.spoken
  }

  /** 打断当前朗读：杀掉那个 powershell 进程，SAPI 立刻停。 */
  cancel() {
    const child = this.current
    if (child === null || child === undefined) return false
    this.cancelled = true
    this.current = null
    try { child.kill() } catch { /* already gone */ }
    return true
  }

  speak(text) {
    const value = cleanForSpeech(text, this.maxChars)
    if (this.muted || value === '') return Promise.resolve({ ok: false, skipped: true })
    this.pending = true
    this.cancelled = false
    this.spoken = value
    const run = async () => {
      const result = await runPowerShell('speak', { text: value, voice: this.voiceName }, {
        timeoutMs: 120000,
        onSpawn: child => { this.current = child },
      })
      this.current = null
      this.last = { text: value, at: Date.now(), ok: result.ok === true }
      if (result.ok !== true && this.cancelled !== true) {
        this.logger?.warn?.(new Error(`小D 朗读失败：${result.error ?? '未知错误'}`))
      }
      return { ...result, cancelled: this.cancelled === true }
    }
    this.chain = this.chain.then(run, run).finally(() => { this.pending = false })
    return this.chain
  }
}
