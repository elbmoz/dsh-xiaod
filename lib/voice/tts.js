// TTS providers + a sentence-level streaming speaker.
//
// Production default is Edge TTS (natural zh voices) reached through a
// configurable external command or HTTP endpoint; SAPI is kept ONLY as an
// offline fallback. The StreamingSpeaker never waits for a full reply: it
// segments the LLM stream and speaks sentence by sentence, and cancel()
// bumps an epoch so queued sentences are voided instantly (barge-in).
import { execFile } from 'node:child_process'
import { SentenceSegmenter } from './segmenter.js'

export class TtsProvider {
  get name() { return 'base' }
  async speak(_text) { return { ok: false, unavailable: true, error: 'not implemented' } }
  cancel() { return false }
}

export class FakeTtsProvider extends TtsProvider {
  constructor() { super(); this.spoken = []; this.cancelled = 0 }
  get name() { return 'fake' }
  async speak(text) { this.spoken.push(String(text)); return { ok: true, chars: String(text).length } }
  cancel() { this.cancelled++; return true }
}

/** Edge TTS via a configurable local command (e.g. edge-tts CLI) writing/playing audio. */
export class EdgeTtsProvider extends TtsProvider {
  constructor({ command = 'edge-tts', voice = 'zh-CN-XiaoxiaoNeural', rate = '+0%', timeoutMs = 30000 } = {}) {
    super(); this.command = command; this.voice = voice; this.rate = rate; this.timeoutMs = timeoutMs; this.current = null
  }
  get name() { return 'edge' }
  async speak(text) {
    if (!this.command) return { ok: false, unavailable: true, error: 'no edge-tts command configured' }
    return new Promise(resolve => {
      const child = execFile(this.command, ['--voice', this.voice, '--rate', this.rate, '--text', String(text)],
        { timeout: this.timeoutMs }, err => {
          this.current = null
          if (err) resolve({ ok: false, unavailable: err.code === 'ENOENT', error: String(err.message ?? err) })
          else resolve({ ok: true, chars: String(text).length })
        })
      this.current = child
    })
  }
  cancel() { const c = this.current; this.current = null; try { c?.kill() } catch {} return !!c }
}

/** SAPI fallback: delegates to the PowerShell bridge `speak` action. */
export class SapiTtsProvider extends TtsProvider {
  constructor({ bridge = null, voice = '' } = {}) { super(); this.bridge = bridge; this.voice = voice }
  get name() { return 'sapi-fallback' }
  async speak(text) {
    if (!this.bridge) return { ok: false, unavailable: true, error: 'no bridge' }
    const r = await this.bridge.call('speak', { text: String(text), voice: this.voice })
    return r?.ok ? { ok: true, chars: String(text).length } : { ok: false, unavailable: r?.available === false, error: r?.error ?? 'speak failed' }
  }
  cancel() { try { this.bridge?.call('speak-stop', {}) } catch {} return true }
}

export function createTtsProvider(config = {}, bridge = null) {
  if (config.ttsProvider === 'fake') return new FakeTtsProvider()
  if (config.ttsProvider === 'sapi') return new SapiTtsProvider({ bridge, voice: config.voiceName ?? '' })
  return new EdgeTtsProvider(config.edgeTts ?? {})
}

/** Strip markdown / code so spoken text sounds like speech, not markup. */
export function cleanForSpeech(text, maxChars = 300) {
  if (typeof text !== 'string') return ''
  let v = text
    .replace(/```[\s\S]*?```/g, '（代码在屏幕上）')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]*/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/^\s*[-+*]\s+/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
  if (v.length > maxChars) {
    const cut = v.slice(0, maxChars)
    const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('！'), cut.lastIndexOf('？'))
    v = (stop > maxChars * 0.5 ? cut.slice(0, stop + 1) : cut).trim()
  }
  return v
}

export class StreamingSpeaker {
  constructor({ tts, maxChars = 300, onEvent = () => {} } = {}) {
    this.tts = tts; this.maxChars = maxChars; this.onEvent = onEvent
    this.segmenter = new SentenceSegmenter()
    this.queue = []; this.epoch = 0; this.running = false; this.currentText = ''
  }
  get speaking() { return this.running || this.queue.length > 0 }
  get lastSpoken() { return this.currentText }

  pushChunk(chunk) { for (const s of this.segmenter.push(String(chunk ?? ''))) this.enqueue(s) }
  flush() { for (const s of this.segmenter.flush()) this.enqueue(s) }
  enqueue(sentence) {
    const clean = cleanForSpeech(sentence, this.maxChars)
    if (!clean) return
    this.queue.push({ text: clean, epoch: this.epoch })
    void this.#pump()
  }
  say(text) { this.enqueue(text); return this.drain() }
  async #pump() {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.length) {
        const item = this.queue.shift()
        if (item.epoch !== this.epoch) continue
        this.currentText = item.text
        this.onEvent({ type: 'speaking', on: true, text: item.text })
        await this.tts.speak(item.text)
        this.onEvent({ type: 'speaking', on: false, text: item.text })
      }
    } finally { this.running = false; this.currentText = this.queue.length ? this.currentText : this.currentText }
  }
  async drain() { while (this.running || this.queue.length) await new Promise(r => setTimeout(r, 5)) }
  cancel() {
    this.epoch += 1
    this.queue = []
    this.segmenter.reset()
    const stopped = this.tts.cancel?.() ?? false
    this.onEvent({ type: 'speaking', on: false, cancelled: true })
    return stopped
  }
}
