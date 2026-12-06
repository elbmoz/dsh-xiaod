// ASR providers. The intended production engine is sherpa-onnx running a
// streaming zipformer (partial results) with SenseVoice re-scoring the final
// segment (punctuation + ITN). That native stack cannot be bundled as a
// zero-dependency npm package, so it is integrated behind this interface:
// point CommandAsrProvider / HttpAsrProvider at a local sherpa-onnx sidecar.
// Everything degrades gracefully: an unavailable provider reports
// { ok:false, unavailable:true } instead of throwing.
import { execFile } from 'node:child_process'

export class AsrProvider {
  get name() { return 'base' }
  async transcribe(_input) { return { ok: false, unavailable: true, text: '', error: 'not implemented' } }
  // Streaming hook: providers that can, yield { text, final } partials.
  async *stream(_input) { const r = await this.transcribe(_input); yield { text: r.text, final: true } }
}

export class FakeAsrProvider extends AsrProvider {
  constructor(script = []) { super(); this.script = [...script]; this.calls = 0 }
  get name() { return 'fake' }
  async transcribe() {
    this.calls++
    const text = this.script.length ? this.script.shift() : ''
    return { ok: true, text, confidence: 0.99 }
  }
}

/** Runs an external ASR command: `<command> <args...> <audioFile>` -> stdout text/JSON. */
export class CommandAsrProvider extends AsrProvider {
  constructor({ command, args = [], timeoutMs = 30000 } = {}) { super(); this.command = command; this.args = args; this.timeoutMs = timeoutMs }
  get name() { return 'command' }
  async transcribe(input) {
    if (!this.command) return { ok: false, unavailable: true, text: '', error: 'no ASR command configured' }
    const file = typeof input === 'string' ? input : input?.file
    if (!file) return { ok: false, text: '', error: 'audio file required' }
    return new Promise(resolve => {
      execFile(this.command, [...this.args, file], { timeout: this.timeoutMs }, (err, stdout) => {
        if (err) { resolve({ ok: false, unavailable: err.code === 'ENOENT', text: '', error: String(err.message ?? err) }); return }
        const raw = String(stdout).trim()
        try { const j = JSON.parse(raw.split(/\r?\n/).pop()); resolve({ ok: true, text: String(j.text ?? ''), confidence: Number(j.confidence ?? 0.9) }) }
        catch { resolve({ ok: true, text: raw, confidence: 0.9 }) }
      })
    })
  }
}

/** POSTs raw audio bytes to a local ASR HTTP sidecar (e.g. sherpa-onnx server). */
export class HttpAsrProvider extends AsrProvider {
  constructor({ url, timeoutMs = 30000, fetchImpl = globalThis.fetch } = {}) { super(); this.url = url; this.timeoutMs = timeoutMs; this.fetchImpl = fetchImpl }
  get name() { return 'http' }
  async transcribe(input) {
    if (!this.url || typeof this.fetchImpl !== 'function') return { ok: false, unavailable: true, text: '', error: 'no ASR url configured' }
    try {
      const body = input?.bytes ?? input?.buffer ?? input
      const res = await this.fetchImpl(this.url, { method: 'POST', body, signal: AbortSignal.timeout(this.timeoutMs) })
      if (!res.ok) return { ok: false, text: '', error: `ASR HTTP ${res.status}` }
      const j = await res.json().catch(() => ({}))
      return { ok: true, text: String(j.text ?? ''), confidence: Number(j.confidence ?? 0.9) }
    } catch (e) { return { ok: false, unavailable: true, text: '', error: String(e?.message ?? e) } }
  }
}

/**
 * Out-of-the-box path (v1.1): continuous listening runs through the SAPI
 * bridge listener (lib/voice/listener.js), not through file transcription.
 * This provider exists so the configured name resolves honestly; it reports
 * that transcription is handled by the listener instead of pretending to
 * transcribe audio files.
 */
export class BridgeAsrProvider extends AsrProvider {
  get name() { return 'bridge' }
  async transcribe() {
    return { ok: false, unavailable: true, text: '', error: 'bridge ASR is continuous (VoiceListener), not file transcription' }
  }
}

export function createAsrProvider(config = {}) {
  if (config.asrProvider === 'bridge') return new BridgeAsrProvider()
  if (config.asrProvider === 'command') return new CommandAsrProvider(config.asrCommand ?? {})
  if (config.asrProvider === 'http') return new HttpAsrProvider(config.asrHttp ?? {})
  if (config.asrProvider === 'fake') return new FakeAsrProvider(config.asrScript ?? [])
  // Default: sherpa-onnx sidecar over HTTP when a URL is configured.
  if (config.asrHttp?.url) return new HttpAsrProvider(config.asrHttp)
  return new FakeAsrProvider([])
}
