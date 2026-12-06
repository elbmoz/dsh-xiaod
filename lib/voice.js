// 语音输入：常驻的 Windows SAPI 听写进程 + 唤醒词匹配。
// 唤醒词之后的整句话作为命令；单独喊唤醒词时，下一句直接当命令。
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../scripts/xiaod.ps1', import.meta.url))
const WAKE_WINDOW_MS = 12000
const MIN_CONFIDENCE = 0.2
const DEFAULT_CONVERSATION_MS = 120000

// 通话模式里说这些词就退出，不用再喊唤醒词。
const EXIT_PATTERN = /(结束通话|退出通话|结束对话|关闭监听|停止收听|退下|再见|拜拜)/

/** 归一化：去空白与中英文标点，把常见同音字折回「小d」。 */
export function normalizeSpeech(text) {
  if (typeof text !== 'string') return ''
  return text
    .toLowerCase()
    .replace(/[\s,，.。!！?？、;；:：'‘’"“”()（）[\]【】]/g, '')
    .replace(/小[地迪弟第滴底]/g, '小d')
    .replace(/晓[地迪弟第滴底d]/g, '小d')
}

/** 是不是"结束通话"这类退出指令。 */
export function isExitPhrase(text) {
  return EXIT_PATTERN.test(normalizeSpeech(text))
}

/**
 * 两句文本的相似度（0~1），用字符二元组重合率估算。
 * 用来判断"刚识别到的这句"是不是小D 自己刚念出来的声音被麦克风吃了回去。
 */
export function similarity(a, b) {
  const left = normalizeSpeech(a)
  const right = normalizeSpeech(b)
  if (left === '' || right === '') return 0
  if (left === right) return 1
  if (right.includes(left) || left.includes(right)) return 0.92
  const grams = text => {
    const set = new Set()
    for (let index = 0; index + 1 < text.length; index++) set.add(text.slice(index, index + 2))
    return set
  }
  const one = grams(left)
  const two = grams(right)
  if (one.size === 0 || two.size === 0) return 0
  let shared = 0
  for (const gram of one) if (two.has(gram)) shared += 1
  return (2 * shared) / (one.size + two.size)
}

/** 回声判定：识别文本和正在念的文本高度重合，就别当命令。 */
export function isEchoOfSpoken(transcript, spoken) {
  if (typeof spoken !== 'string' || spoken === '') return false
  return similarity(transcript, spoken) >= 0.5
}


/** 从原始文本里剥掉唤醒词，保留后面的命令原文。 */
function stripWake(text) {
  const pattern = /(?:你好|嗨|嘿|喂)?[ \t]*小[ \t]*[dD地迪弟第滴底][ \t]*[，,。.!！?？]?[ \t]*/u
  const match = pattern.exec(text)
  if (match === null) return { hit: false, command: text.trim() }
  const command = `${text.slice(0, match.index)}${text.slice(match.index + match[0].length)}`.trim()
  return { hit: true, command }
}

/**
 * 判断一句识别结果是不是唤醒或命令。
 * @param {string} text 识别文本
 * @param {{wakeWord?: string, pendingUntil?: number, now?: number}} [state]
 * @returns {{kind: 'wake'|'command'|'pending'|'ignore', command: string, wake: boolean}}
 */
export function matchWake(text, state = {}) {
  const now = state.now ?? Date.now()
  const pendingUntil = state.pendingUntil ?? 0
  const normalized = normalizeSpeech(text)
  if (normalized === '') return { kind: 'ignore', command: '', wake: false }

  const pending = now < pendingUntil
  if (normalized.includes('小d')) {
    const stripped = stripWake(text)
    const command = stripped.command
    if (command.replace(/[\s,，.。!！?？]/g, '') === '') return { kind: 'pending', command: '', wake: true }
    return { kind: 'command', command, wake: true }
  }
  if (pending) {
    const command = text.trim()
    if (command !== '') return { kind: 'command', command, wake: true }
  }
  return { kind: 'ignore', command: '', wake: false }
}

export class VoiceService {
  constructor({ wakeWord, locale, onEvent, logger, conversationWindowMs }) {
    this.wakeWord = wakeWord || '小D'
    this.locale = locale || 'zh-CN'
    this.onEvent = onEvent ?? (() => {})
    this.logger = logger
    this.child = null
    this.desired = false
    this.state = { listening: false, lastText: '', lastAt: 0, error: '', restarts: 0, partial: '' }
    this.pendingUntil = 0
    this.recent = []
    // 通话窗口：唤醒后在这段时间里说啥都直接当命令，不用再喊小D。
    this.conversationWindowMs = Number.isFinite(conversationWindowMs) && conversationWindowMs > 0
      ? conversationWindowMs
      : DEFAULT_CONVERSATION_MS
    this.conversationUntil = 0
    // 宿主异常退出时别把听写进程留在后台
    process.once('exit', () => {
      try { this.child?.kill() } catch { /* already gone */ }
    })
  }

  get conversationActive() {
    return Date.now() < this.conversationUntil
  }

  /** 续上通话窗口：唤醒、每说一句、每念完一段，都往后推一次。 */
  extendConversation() {
    this.conversationUntil = Date.now() + this.conversationWindowMs
    return this.conversationUntil
  }

  endConversation() {
    this.conversationUntil = 0
    this.pendingUntil = 0
    this.state.partial = ''
    this.onEvent({ type: 'conversation', active: false })
  }

  status() {
    return {
      listening: this.state.listening,
      wakeWord: this.wakeWord,
      lastText: this.state.lastText,
      lastAt: this.state.lastAt,
      error: this.state.error,
      recent: this.recent.slice(-8),
      partial: this.state.partial,
      conversation: this.conversationActive,
      conversationUntil: this.conversationUntil,
    }
  }

  start() {
    this.desired = true
    if (this.child !== null) return
    const args = [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', SCRIPT, '-Action', 'listen',
    ]
    const child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    this.child = child
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { stderr += chunk })
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', line => this.consume(line))
    child.on('error', error => {
      this.state.error = error.message
      this.onEvent({ type: 'voice-error', message: error.message })
    })
    child.on('close', code => {
      this.child = null
      this.state.listening = false
      if (!this.desired) return
      this.state.error = stderr.trim().slice(-400) || `语音进程退出（code ${code}）`
      this.onEvent({ type: 'voice-exit', message: this.state.error })
      if (this.state.restarts < 5) {
        this.state.restarts += 1
        setTimeout(() => { if (this.desired) this.start() }, 2500)
      }
    })
  }

  stop() {
    this.desired = false
    this.pendingUntil = 0
    this.conversationUntil = 0
    this.state.partial = ''
    const child = this.child
    this.child = null
    if (child !== null) {
      try { child.kill() } catch { /* already gone */ }
    }
    this.state.listening = false
    this.onEvent({ type: 'voice-state', listening: false })
  }

  consume(line) {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message.type === 'ready') {
      this.state.listening = true
      this.state.error = ''
      this.state.restarts = 0
      this.onEvent({ type: 'voice-state', listening: true })
      return
    }
    if (message.type === 'tick') return
    if (message.type === 'speech') {
      this.onEvent({ type: 'speech-detected' })
      return
    }
    if (message.type === 'hypothesis') {
      const text = String(message.text ?? '')
      this.state.partial = text
      this.onEvent({ type: 'partial', text })
      return
    }
    if (message.type === 'result') {
      const text = String(message.text ?? '')
      const confidence = Number(message.confidence ?? 1)
      const grammar = String(message.grammar ?? '')
      if (this.state.partial !== '') {
        this.state.partial = ''
        this.onEvent({ type: 'partial', text: '' })
      }
      if (confidence < MIN_CONFIDENCE) return
      this.state.lastText = text
      this.state.lastAt = Date.now()
      this.recent.push({ text, confidence, grammar, at: this.state.lastAt })
      if (this.recent.length > 12) this.recent.shift()
      // 通话模式退出词：说完就把窗口关掉，回到只等唤醒词的状态
      if (this.conversationActive && isExitPhrase(text)) {
        this.endConversation()
        return
      }
      // 专用唤醒语法命中：不管听写写成什么，都算唤醒
      if (grammar === 'xiaod-wake') {
        this.pendingUntil = Date.now() + WAKE_WINDOW_MS
        this.onEvent({ type: 'wake', text, conversationUntil: this.extendConversation() })
        return
      }
      const decision = matchWake(text, { pendingUntil: this.pendingUntil, now: Date.now() })
      if (decision.kind === 'pending') {
        this.pendingUntil = Date.now() + WAKE_WINDOW_MS
        this.onEvent({ type: 'wake', text, conversationUntil: this.extendConversation() })
        return
      }
      if (decision.kind === 'command') {
        this.pendingUntil = 0
        this.onEvent({
          type: 'command',
          text: decision.command,
          raw: text,
          wake: decision.wake,
          confidence,
          conversation: this.conversationActive,
          conversationUntil: this.extendConversation(),
        })
        return
      }
      // 通话窗口里不必再喊唤醒词，说什么都当命令
      if (this.conversationActive) {
        this.onEvent({
          type: 'command',
          text: text.trim(),
          raw: text,
          wake: false,
          confidence,
          conversation: true,
          conversationUntil: this.extendConversation(),
        })
        return
      }
      this.onEvent({ type: 'transcript', text, ignored: true })
      return
    }
    if (message.type === 'error') {
      this.state.error = String(message.error ?? '')
      this.onEvent({ type: 'voice-error', message: this.state.error })
    }
  }
}
