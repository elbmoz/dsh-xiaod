// ConversationCore: the dialogue state logic shared by every microphone
// listener (SAPI bridge listener, sherpa-onnx listener, future engines).
//
// It knows nothing about processes or audio. A listener feeds it final
// recognition results ({ text, confidence, grammar }) and partial hypotheses;
// it decides what they mean:
//
// - a dedicated wake-grammar hit, or dictation containing the wake word,
//   opens a conversation window and emits `wake` (or `command` when the
//   utterance already carries the command after the wake word);
// - inside the conversation window every utterance is a `command`, and each
//   one renews the window;
// - just after a bare wake word, a short pending window makes the next
//   utterance the command;
// - an exit phrase inside the window closes it and emits
//   `conversation {active:false}`;
// - anything else outside the window is an ignored `transcript`.
//
// Pure helpers are exported for unit tests.
export const WAKE_WINDOW_MS = 12000
export const MIN_CONFIDENCE = 0.2
export const DEFAULT_CONVERSATION_MS = 120000

const EXIT_PATTERN = /(结束通话|退出通话|结束对话|关闭监听|停止收听|退下|再见|拜拜)/

/** Normalize recognized text: drop spaces/punctuation, fold homophones of the wake word back to 小d. */
export function normalizeSpeech(text) {
  if (typeof text !== 'string') return ''
  return text
    .toLowerCase()
    .replace(/[\s,，.。!！?？、;；:：'‘’"“”()（）[\]]/g, '')
    .replace(/小[地迪弟第滴底]/g, '小d')
    .replace(/晓[地迪弟第滴底d]/g, '小d')
}

export function isExitPhrase(text) {
  return EXIT_PATTERN.test(normalizeSpeech(text))
}

/** Character-bigram Dice similarity (0..1); used to spot our own TTS coming back through the mic. */
export function similarity(a, b) {
  const left = normalizeSpeech(a)
  const right = normalizeSpeech(b)
  if (!left || !right) return 0
  if (left === right) return 1
  if (left.includes(right) || right.includes(left)) return 0.92
  const grams = t => {
    const set = new Set()
    for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2))
    return set
  }
  const one = grams(left)
  const two = grams(right)
  if (!one.size || !two.size) return 0
  let shared = 0
  for (const g of one) if (two.has(g)) shared++
  return (2 * shared) / (one.size + two.size)
}

/** True when a fresh transcript looks like the assistant's own spoken text (echo). */
export function isEchoOfSpoken(transcript, spoken) {
  if (typeof spoken !== 'string' || spoken === '') return false
  return similarity(transcript, spoken) >= 0.5
}

function stripWake(text, wakeWord = '小D') {
  const pattern = /(?:你好|嗨|嘿|喂)?[ \t]*小[ \t]*[dD地迪弟第滴底][ \t]*[，,。.!！?？]?[ \t]*/u
  const match = pattern.exec(text)
  if (match && normalizeSpeech(wakeWord) === '小d') {
    const command = `${text.slice(0, match.index)}${text.slice(match.index + match[0].length)}`.trim()
    return { hit: true, command }
  }
  const idx = text.indexOf(wakeWord)
  if (idx >= 0) return { hit: true, command: `${text.slice(0, idx)}${text.slice(idx + wakeWord.length)}`.trim() }
  return { hit: false, command: text.trim() }
}

/**
 * Decide what one recognized utterance means outside a conversation window.
 * @returns {{kind:'wake'|'command'|'pending'|'ignore', command:string, wake:boolean}}
 * 'pending' = wake word alone; the next utterance inside the wake window
 * is the command. ('wake' is reserved for symmetry with grammar hits.)
 */
export function matchWake(text, state = {}) {
  const now = state.now ?? Date.now()
  const pendingUntil = state.pendingUntil ?? 0
  const wakeWord = state.wakeWord ?? '小D'
  const normalized = normalizeSpeech(text)
  if (normalized === '') return { kind: 'ignore', command: '', wake: false }
  if (normalized.includes(normalizeSpeech(wakeWord))) {
    const { command } = stripWake(text, wakeWord)
    if (command.replace(/[\s,，.。!！?？]/g, '') === '') return { kind: 'pending', command: '', wake: true }
    return { kind: 'command', command, wake: true }
  }
  if (now < pendingUntil) {
    const command = text.trim()
    if (command !== '') return { kind: 'command', command, wake: true }
  }
  return { kind: 'ignore', command: '', wake: false }
}

export class ConversationCore {
  constructor({ wakeWord = '小D', conversationWindowMs = DEFAULT_CONVERSATION_MS, onEvent = () => {} } = {}) {
    this.wakeWord = wakeWord || '小D'
    this.conversationWindowMs = Number.isFinite(conversationWindowMs) && conversationWindowMs > 0
      ? conversationWindowMs : DEFAULT_CONVERSATION_MS
    this.onEvent = onEvent
    this.pendingUntil = 0
    this.conversationUntil = 0
    this.recent = []
    this.lastText = ''
    this.lastAt = 0
    this.partial = ''
  }

  get conversationActive() { return Date.now() < this.conversationUntil }

  extendConversation() {
    this.conversationUntil = Date.now() + this.conversationWindowMs
    return this.conversationUntil
  }

  endConversation() {
    this.conversationUntil = 0
    this.pendingUntil = 0
    this.partial = ''
    this.onEvent({ type: 'conversation', active: false })
  }

  /** A partial (hypothesis) update from the recognizer. */
  setPartial(text) {
    this.partial = String(text ?? '')
    this.onEvent({ type: 'partial', text: this.partial })
  }

  status() {
    return {
      wakeWord: this.wakeWord,
      lastText: this.lastText,
      lastAt: this.lastAt,
      recent: this.recent.slice(-8),
      partial: this.partial,
      conversation: this.conversationActive,
      conversationUntil: this.conversationUntil,
    }
  }

  /**
   * Feed one final recognition result.
   * @param {{text:string, confidence?:number, grammar?:string}} message
   * @returns {boolean} true when the result was accepted (not dropped).
   */
  handleResult(message = {}) {
    const text = String(message.text ?? '')
    const confidence = Number(message.confidence ?? 1)
    const grammar = String(message.grammar ?? '')
    if (this.partial !== '') this.setPartial('')
    if (!text.trim() || confidence < MIN_CONFIDENCE) return false
    this.lastText = text
    this.lastAt = Date.now()
    this.recent.push({ text, confidence, grammar, at: this.lastAt })
    if (this.recent.length > 12) this.recent.shift()

    if (this.conversationActive && isExitPhrase(text)) {
      this.endConversation()
      return true
    }
    // Dedicated wake grammar: whatever dictation made of it, it is a wake.
    if (grammar === 'xiaod-wake') {
      this.pendingUntil = Date.now() + WAKE_WINDOW_MS
      this.onEvent({ type: 'wake', text, conversationUntil: this.extendConversation() })
      return true
    }
    const decision = matchWake(text, { pendingUntil: this.pendingUntil, now: Date.now(), wakeWord: this.wakeWord })
    if (decision.kind === 'pending') {
      this.pendingUntil = Date.now() + WAKE_WINDOW_MS
      this.onEvent({ type: 'wake', text, conversationUntil: this.extendConversation() })
      return true
    }
    if (decision.kind === 'command') {
      this.pendingUntil = 0
      this.onEvent({
        type: 'command', text: decision.command, raw: text, wake: decision.wake,
        confidence, conversation: this.conversationActive, conversationUntil: this.extendConversation(),
      })
      return true
    }
    if (this.conversationActive) {
      this.onEvent({
        type: 'command', text: text.trim(), raw: text, wake: false,
        confidence, conversation: true, conversationUntil: this.extendConversation(),
      })
      return true
    }
    this.onEvent({ type: 'transcript', text, ignored: true })
    return true
  }
}
