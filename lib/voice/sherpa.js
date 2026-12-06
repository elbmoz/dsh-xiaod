// SherpaListener: the sherpa-onnx microphone path (engine `sherpa`, v1.2).
//
// It spawns the plugin's Python sidecar (scripts/xiaod-asr.py, run with
// the venv python prepared by VoiceSetup) and turns its stdout into the
// same dialogue events as the SAPI listener, reusing ConversationCore
// for all wake / conversation-window logic. The Python side only listens
// and transcribes (Silero VAD segments -> SenseVoice int8 final); it
// makes no wake-word decisions.
//
// Why Python: verified 2026-12-06, current official sherpa-onnx Windows
// prebuilt packages (v1.12.40 / v1.13.8 / v2.0.3) ship NO microphone
// executable at all — the documented sherpa-onnx-vad-microphone.exe only
// exists as a source build — so a downloaded-exe sidecar can never
// become ready. The pip package (sherpa_onnx + sounddevice) is the
// supported route.
//
// The sidecar speaks JSON lines ({type:'ready'|'speech'|'result'|
// 'error', ...}); parseSherpaLine additionally tolerates the legacy
// plain-text output of C++ microphone builds, and `sherpaCommand` /
// `sherpaArgs` can still point at a custom command if one is supplied.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { ConversationCore, DEFAULT_CONVERSATION_MS } from './conversation.js'

const MAX_RESTARTS = 5

// Lines a sherpa microphone binary prints that are not recognition results.
const NOISE_PATTERNS = [
  /config\s*\(/i, // VadModelConfig(...) / OfflineRecognizerConfig dumps
  /--(silero|sense-voice|tokens|encoder|decoder|joiner)/, // echoed command line
  /\.onnx\b.*[=:]|\.txt\b.*[=:]/, // config lines mentioning model paths with values
  /^\s*\d+\s+.+\(\d+\s*in,?\s*\d+\s*out\)/, // audio device enumeration "0 Name (2 in, 0 out)"
  /^(use default|default device|creating recognizer|please wait)/i,
  /^sherpa-onnx/, // banner / log prefix lines from the binary itself
  /^#/, // comment-style banners
]

/**
 * Parse one stdout line from a sherpa microphone sidecar.
 * Accepts:
 * - JSON lines in the bridge shape ({type:'result'|'hypothesis'|...})
 * - "Started! Please speak" style banners -> {type:'ready'}
 * - "Partial: <text>" / "partial: <text>" -> hypothesis
 * - "123.45 -- 126.78: <text>" (vad-with-offline-asr timestamp format) -> result
 * - any other plain non-empty text line -> final result (confidence 0.9)
 * Returns null for empty / noise lines.
 */
export function parseSherpaLine(line) {
  if (typeof line !== 'string') return null
  const raw = line.trim()
  if (!raw) return null
  if (raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw)
      if (j && typeof j === 'object' && typeof j.type === 'string') {
        if (j.type === 'result') return { type: 'result', text: String(j.text ?? ''), confidence: Number(j.confidence ?? 0.9), grammar: String(j.grammar ?? '') }
        if (j.type === 'hypothesis' || j.type === 'partial') return { type: 'hypothesis', text: String(j.text ?? '') }
        if (j.type === 'ready' || j.type === 'error' || j.type === 'speech' || j.type === 'tick') return j
        return null
      }
    } catch { /* not JSON after all; fall through to plain-text handling */ }
  }
  if (/started/i.test(raw) && /speak|listen/i.test(raw)) return { type: 'ready' }
  const partial = /^partial\s*[:：]\s*(.+)$/i.exec(raw)
  if (partial) return { type: 'hypothesis', text: partial[1].trim() }
  const stamped = /^\d+(?:\.\d+)?\s*--\s*\d+(?:\.\d+)?:\s*(.+)$/.exec(raw)
  if (stamped) return { type: 'result', text: stamped[1].trim(), confidence: 0.9 }
  for (const re of NOISE_PATTERNS) if (re.test(raw)) return null
  return { type: 'result', text: raw, confidence: 0.9 }
}

/**
 * Build the sidecar command. Default: the venv python running the
 * bundled scripts/xiaod-asr.py. `sherpaCommand`/`sherpaArgs` override
 * both (placeholders {python} {script} {vad} {model} {tokens}).
 * @param {object} paths from VoiceSetup.paths()
 * @param {object} [overrides] { sherpaCommand, sherpaArgs, language }
 */
export function buildSherpaCommand(paths = {}, overrides = {}) {
  const subs = {
    '{python}': paths.venvPython ?? paths.python ?? '',
    '{script}': paths.asrScript ?? paths.script ?? '',
    '{vad}': paths.vadModel ?? '',
    '{model}': paths.senseVoiceModel ?? '',
    '{tokens}': paths.senseVoiceTokens ?? '',
  }
  const sub = value => {
    let out = String(value)
    for (const [k, v] of Object.entries(subs)) out = out.split(k).join(v)
    return out
  }
  if (overrides.sherpaCommand || (Array.isArray(overrides.sherpaArgs) && overrides.sherpaArgs.length)) {
    return {
      command: overrides.sherpaCommand ? sub(overrides.sherpaCommand) : subs['{python}'],
      args: (overrides.sherpaArgs ?? []).map(sub),
    }
  }
  return {
    command: subs['{python}'],
    args: [
      subs['{script}'],
      '--vad-model', subs['{vad}'],
      '--sense-voice-model', subs['{model}'],
      '--tokens', subs['{tokens}'],
      '--language', String(overrides.language ?? 'auto'),
      '--num-threads', '2',
    ],
  }
}

export class SherpaListener {
  constructor({
    paths = {},
    sherpaCommand = '',
    sherpaArgs = null,
    platform = process.platform,
    spawnFn = null,
    onEvent = () => {},
    logger = null,
    wakeWord = '小D',
    conversationWindowMs = DEFAULT_CONVERSATION_MS,
    maxRestarts = MAX_RESTARTS,
    restartDelayMs = 2500,
  } = {}) {
    this.paths = paths
    this.commandSpec = buildSherpaCommand(paths, { sherpaCommand, sherpaArgs })
    this.platform = platform
    this.spawnFn = spawnFn
    this.logger = logger
    this.maxRestarts = maxRestarts
    this.restartDelayMs = restartDelayMs
    this.child = null
    this.desired = false
    this.core = new ConversationCore({ wakeWord, conversationWindowMs, onEvent })
    this.state = { listening: false, error: '', restarts: 0, recognizer: 'sherpa-onnx SenseVoice int8 (Python sidecar)', voice: '' }
    process.once('exit', () => { try { this.child?.kill() } catch { /* already gone */ } })
  }

  get wakeWord() { return this.core.wakeWord }
  set wakeWord(v) { this.core.wakeWord = v || '小D' }
  get conversationWindowMs() { return this.core.conversationWindowMs }
  set conversationWindowMs(v) { if (Number.isFinite(v) && v > 0) this.core.conversationWindowMs = v }
  get conversationActive() { return this.core.conversationActive }
  endConversation() { return this.core.endConversation() }
  extendConversation() { return this.core.extendConversation() }

  status() {
    return {
      engine: 'sherpa',
      listening: this.state.listening,
      error: this.state.error,
      recognizer: this.state.recognizer,
      voice: this.state.voice,
      restarts: this.state.restarts,
      command: this.commandSpec.command,
      ...this.core.status(),
    }
  }

  start() {
    this.desired = true
    if (this.child !== null) return this.status()
    if (!this.commandSpec.command) {
      this.state.error = 'sherpa sidecar 未就绪：venv python 路径为空（先完成 voice setup）'
      this.core.onEvent({ type: 'voice-error', message: this.state.error })
      return this.status()
    }
    const spawnImpl = this.spawnFn ?? spawn
    let child
    try {
      child = spawnImpl(this.commandSpec.command, this.commandSpec.args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      this.state.error = String(error?.message ?? error)
      this.core.onEvent({ type: 'voice-error', message: this.state.error })
      return this.status()
    }
    this.child = child
    let stderr = ''
    child.stderr?.setEncoding?.('utf8')
    child.stderr?.on?.('data', chunk => { stderr += chunk })
    if (child.stdout) {
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', line => this.consume(line))
    }
    child.on?.('error', error => {
      this.state.error = String(error?.message ?? error)
      this.core.onEvent({ type: 'voice-error', message: this.state.error })
    })
    child.on?.('close', code => {
      if (this.child === child) this.child = null
      this.state.listening = false
      if (!this.desired) return
      this.state.error = stderr.trim().slice(-400) || `sherpa 进程退出（code ${code}）`
      this.core.onEvent({ type: 'voice-exit', message: this.state.error })
      if (this.state.restarts < this.maxRestarts) {
        this.state.restarts += 1
        const timer = setTimeout(() => { if (this.desired) this.start() }, this.restartDelayMs)
        timer.unref?.()
      }
    })
    return this.status()
  }

  stop() {
    this.desired = false
    this.core.pendingUntil = 0
    this.core.conversationUntil = 0
    this.core.partial = ''
    const child = this.child
    this.child = null
    if (child) { try { child.kill() } catch { /* already gone */ } }
    this.state.listening = false
    this.core.onEvent({ type: 'voice-state', listening: false })
    return this.status()
  }

  /** Feed one raw sidecar stdout line (or an already-parsed message object). */
  consume(line) {
    let message = line
    if (typeof line === 'string') message = parseSherpaLine(line)
    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'ready':
        this.state.listening = true
        this.state.error = ''
        this.state.restarts = 0
        this.core.onEvent({ type: 'voice-state', listening: true, recognizer: this.state.recognizer })
        return
      case 'tick':
        return
      case 'speech':
        this.core.onEvent({ type: 'speech-detected' })
        return
      case 'hypothesis':
        this.core.setPartial(String(message.text ?? ''))
        return
      case 'result':
        this.core.handleResult(message)
        return
      case 'error':
        this.state.error = String(message.error ?? '')
        this.core.onEvent({ type: 'voice-error', message: this.state.error })
        return
      default:
        return
    }
  }

  /** Debug entry point: pretend the recognizer produced this final result. */
  feedText(text, { confidence = 1, grammar = '' } = {}) {
    this.core.handleResult({ type: 'result', text: String(text ?? ''), confidence, grammar })
  }
}
