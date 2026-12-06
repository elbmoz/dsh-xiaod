// VoiceListener: the SAPI always-on microphone path (v1.1, engine `sapi`).
//
// It owns a long-lived PowerShell bridge process running
// `scripts/xiaod-bridge.ps1 -Action listen` (Windows SAPI recognition) and
// turns its JSON-line output into dialogue events. All wake / conversation
// window logic lives in ConversationCore (lib/voice/conversation.js), shared
// with the sherpa-onnx listener; this class only manages the process and
// translates bridge lines:
//
// ready / speech / hypothesis / result / error / tick (from the bridge)
// -> wake / command / transcript / partial /
// conversation / voice-state / voice-error (to the host)
//
// The process layer can be driven line-by-line through consume() with an
// injected spawnFn, so tests never spawn PowerShell.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  ConversationCore, WAKE_WINDOW_MS, MIN_CONFIDENCE, DEFAULT_CONVERSATION_MS,
} from './conversation.js'

export {
  normalizeSpeech, isExitPhrase, similarity, isEchoOfSpoken, matchWake,
  WAKE_WINDOW_MS, MIN_CONFIDENCE, DEFAULT_CONVERSATION_MS,
} from './conversation.js'

const SCRIPT = fileURLToPath(new URL('../../scripts/xiaod-bridge.ps1', import.meta.url))
const MAX_RESTARTS = 5

export class VoiceListener {
  constructor({
    wakeWord = '小D',
    script = SCRIPT,
    platform = process.platform,
    spawnFn = null,
    onEvent = () => {},
    logger = null,
    conversationWindowMs = DEFAULT_CONVERSATION_MS,
    maxRestarts = MAX_RESTARTS,
    restartDelayMs = 2500,
  } = {}) {
    this.script = script
    this.platform = platform
    this.spawnFn = spawnFn
    this.logger = logger
    this.maxRestarts = maxRestarts
    this.restartDelayMs = restartDelayMs
    this.child = null
    this.desired = false
    this.core = new ConversationCore({ wakeWord, conversationWindowMs, onEvent })
    this.state = { listening: false, error: '', restarts: 0, recognizer: '', voice: '' }
    process.once('exit', () => { try { this.child?.kill() } catch { /* already gone */ } })
  }

  // --- ConversationCore pass-throughs (kept for API compatibility) ---
  get wakeWord() { return this.core.wakeWord }
  set wakeWord(v) { this.core.wakeWord = v || '小D' }
  get conversationWindowMs() { return this.core.conversationWindowMs }
  set conversationWindowMs(v) {
    if (Number.isFinite(v) && v > 0) this.core.conversationWindowMs = v
  }
  get pendingUntil() { return this.core.pendingUntil }
  set pendingUntil(v) { this.core.pendingUntil = v }
  get conversationUntil() { return this.core.conversationUntil }
  set conversationUntil(v) { this.core.conversationUntil = v }
  get recent() { return this.core.recent }
  get conversationActive() { return this.core.conversationActive }
  extendConversation() { return this.core.extendConversation() }
  endConversation() { return this.core.endConversation() }

  get onEvent() { return this.core.onEvent }
  set onEvent(fn) { this.core.onEvent = fn ?? (() => {}) }

  status() {
    return {
      engine: 'sapi',
      listening: this.state.listening,
      error: this.state.error,
      recognizer: this.state.recognizer,
      voice: this.state.voice,
      restarts: this.state.restarts,
      ...this.core.status(),
    }
  }

  start() {
    this.desired = true
    if (this.child !== null) return this.status()
    if (!this.spawnFn && this.platform !== 'win32') {
      this.state.error = '语音监听仅支持 Windows（SAPI bridge）'
      this.core.onEvent({ type: 'voice-error', message: this.state.error })
      return this.status()
    }
    const spawnImpl = this.spawnFn ?? spawn
    let child
    try {
      child = spawnImpl('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', this.script, '-Action', 'listen',
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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
      this.state.error = stderr.trim().slice(-400) || `语音进程退出（code ${code}）`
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

  /** Feed one bridge output line (JSON string or already-parsed object). */
  consume(line) {
    let message = line
    if (typeof line === 'string') {
      try { message = JSON.parse(line) } catch { return }
    }
    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'ready':
        this.state.listening = true
        this.state.error = ''
        this.state.restarts = 0
        this.state.recognizer = String(message.recognizer ?? '')
        this.state.voice = String(message.voice ?? '')
        this.core.onEvent({ type: 'voice-state', listening: true, recognizer: this.state.recognizer, voice: this.state.voice })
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
