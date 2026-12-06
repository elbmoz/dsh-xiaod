// VoiceListener: the always-on microphone path (v1.1).
//
// This is what actually listens out of the box. It owns a long-lived
// PowerShell bridge process running `scripts/xiaod-bridge.ps1 -Action listen`
// (Windows SAPI recognition) and turns its JSON-line output into dialogue
// events:
//
// ready / speech / hypothesis / result / error / tick (from the bridge)
// -> wake / command / transcript / partial /
// conversation / voice-state / voice-error (to the host)
//
// Wake handling lives here, not in the router: a dedicated wake grammar hit
// (or a dictation result containing the wake word) opens a conversation
// window; inside the window every utterance is a command, no wake word
// needed; an exit phrase closes it. Pure matching helpers are exported for
// unit tests, and the process layer can be driven line-by-line through
// consume() with an injected spawnFn, so tests never spawn PowerShell.
import { spawn} from 'node:child_process'
import { createInterface} from 'node:readline'
import { fileURLToPath} from 'node:url'

const SCRIPT = fileURLToPath(new URL('../../scripts/xiaod-bridge.ps1', import.meta.url))
const WAKE_WINDOW_MS = 12000
const MIN_CONFIDENCE = 0.2
const DEFAULT_CONVERSATION_MS = 120000
const MAX_RESTARTS = 5

const EXIT_PATTERN = /(结束通话|退出通话|结束对话|关闭监听|停止收听|退下|再见|拜拜)/

/** Normalize recognized text: drop spaces/punctuation, fold homophones of the wake word back to 小d. */
export function normalizeSpeech(text) {
if (typeof text!== 'string') return ''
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
if (!left ||!right) return 0
if (left === right) return 1
if (left.includes(right) || right.includes(left)) return 0.92
const grams = t => {
const set = new Set()
for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2))
return set
}
const one = grams(left)
const two = grams(right)
if (!one.size ||!two.size) return 0
let shared = 0
for (const g of one) if (two.has(g)) shared++
return (2 * shared) / (one.size + two.size)
}

/** True when a fresh transcript looks like the assistant's own spoken text (echo). */
export function isEchoOfSpoken(transcript, spoken) {
if (typeof spoken!== 'string' || spoken === '') return false
return similarity(transcript, spoken) >= 0.5
}

function stripWake(text, wakeWord = '小D') {
const pattern = /(?:你好|嗨|嘿|喂)?[ \t]*小[ \t]*[dD地迪弟第滴底][ \t]*[，,。.!！?？]?[ \t]*/u
const match = pattern.exec(text)
if (match && normalizeSpeech(wakeWord) === '小d') {
const command = `${text.slice(0, match.index)}${text.slice(match.index + match[0].length)}`.trim()
return { hit: true, command}
}
const idx = text.indexOf(wakeWord)
if (idx >= 0) return { hit: true, command: `${text.slice(0, idx)}${text.slice(idx + wakeWord.length)}`.trim()}
return { hit: false, command: text.trim()}
}

/**
* Decide what one recognized utterance means outside a conversation window.
* @returns {{kind:'wake'|'command'|'pending'|'ignore', command:string, wake:boolean}}
* 'pending' = wake word alone; the next utterance inside the wake window
* is the command. ('wake' is reserved for symmetry with grammar hits.)
*/
export function matchWake(text, state = {}) {
const now = state.now?? Date.now()
const pendingUntil = state.pendingUntil?? 0
const wakeWord = state.wakeWord?? '小D'
const normalized = normalizeSpeech(text)
if (normalized === '') return { kind: 'ignore', command: '', wake: false}
if (normalized.includes(normalizeSpeech(wakeWord))) {
const { command} = stripWake(text, wakeWord)
if (command.replace(/[\s,，.。!！?？]/g, '') === '') return { kind: 'pending', command: '', wake: true}
return { kind: 'command', command, wake: true}
}
if (now < pendingUntil) {
const command = text.trim()
if (command!== '') return { kind: 'command', command, wake: true}
}
return { kind: 'ignore', command: '', wake: false}
}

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
this.wakeWord = wakeWord || '小D'
this.script = script
this.platform = platform
this.spawnFn = spawnFn
this.onEvent = onEvent
this.logger = logger
this.conversationWindowMs = Number.isFinite(conversationWindowMs) && conversationWindowMs > 0
? conversationWindowMs: DEFAULT_CONVERSATION_MS
this.maxRestarts = maxRestarts
this.restartDelayMs = restartDelayMs
this.child = null
this.desired = false
this.pendingUntil = 0
this.conversationUntil = 0
this.recent = []
this.state = { listening: false, lastText: '', lastAt: 0, error: '', restarts: 0, partial: '', recognizer: '', voice: ''}
process.once('exit', () => { try { this.child?.kill()} catch { /* already gone */}})
}

get conversationActive() { return Date.now() < this.conversationUntil}

extendConversation() {
this.conversationUntil = Date.now() + this.conversationWindowMs
return this.conversationUntil
}

endConversation() {
this.conversationUntil = 0
this.pendingUntil = 0
this.state.partial = ''
this.onEvent({ type: 'conversation', active: false})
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
recognizer: this.state.recognizer,
voice: this.state.voice,
restarts: this.state.restarts,
}
}

start() {
this.desired = true
if (this.child!== null) return this.status()
if (!this.spawnFn && this.platform!== 'win32') {
this.state.error = '语音监听仅支持 Windows（SAPI bridge）'
this.onEvent({ type: 'voice-error', message: this.state.error})
return this.status()
}
const spawnImpl = this.spawnFn?? spawn
let child
try {
child = spawnImpl('powershell.exe', [
'-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
'-File', this.script, '-Action', 'listen',
], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']})
} catch (error) {
this.state.error = String(error?.message?? error)
this.onEvent({ type: 'voice-error', message: this.state.error})
return this.status()
}
this.child = child
let stderr = ''
child.stderr?.setEncoding?.('utf8')
child.stderr?.on?.('data', chunk => { stderr += chunk})
if (child.stdout) {
const lines = createInterface({ input: child.stdout, crlfDelay: Infinity})
lines.on('line', line => this.consume(line))
}
child.on?.('error', error => {
this.state.error = String(error?.message?? error)
this.onEvent({ type: 'voice-error', message: this.state.error})
})
child.on?.('close', code => {
if (this.child === child) this.child = null
this.state.listening = false
if (!this.desired) return
this.state.error = stderr.trim().slice(-400) || `语音进程退出（code ${code}）`
this.onEvent({ type: 'voice-exit', message: this.state.error})
if (this.state.restarts < this.maxRestarts) {
this.state.restarts += 1
const timer = setTimeout(() => { if (this.desired) this.start()}, this.restartDelayMs)
timer.unref?.()
}
})
return this.status()
}

stop() {
this.desired = false
this.pendingUntil = 0
this.conversationUntil = 0
this.state.partial = ''
const child = this.child
this.child = null
if (child) { try { child.kill()} catch { /* already gone */}}
this.state.listening = false
this.onEvent({ type: 'voice-state', listening: false})
return this.status()
}

/** Feed one bridge output line (JSON string or already-parsed object). */
consume(line) {
let message = line
if (typeof line === 'string') {
try { message = JSON.parse(line)} catch { return}
}
if (!message || typeof message!== 'object') return
switch (message.type) {
case 'ready':
this.state.listening = true
this.state.error = ''
this.state.restarts = 0
this.state.recognizer = String(message.recognizer?? '')
this.state.voice = String(message.voice?? '')
this.onEvent({ type: 'voice-state', listening: true, recognizer: this.state.recognizer, voice: this.state.voice})
return
case 'tick':
return
case 'speech':
this.onEvent({ type: 'speech-detected'})
return
case 'hypothesis': {
const text = String(message.text?? '')
this.state.partial = text
this.onEvent({ type: 'partial', text})
return
}
case 'result':
this.#handleResult(message)
return
case 'error':
this.state.error = String(message.error?? '')
this.onEvent({ type: 'voice-error', message: this.state.error})
return
default:
return
}
}

/** Debug entry point: pretend the recognizer produced this final result. */
feedText(text, { confidence = 1, grammar = ''} = {}) {
this.#handleResult({ type: 'result', text: String(text?? ''), confidence, grammar})
}

#handleResult(message) {
const text = String(message.text?? '')
const confidence = Number(message.confidence?? 1)
const grammar = String(message.grammar?? '')
if (this.state.partial!== '') {
this.state.partial = ''
this.onEvent({ type: 'partial', text: ''})
}
if (!text.trim() || confidence < MIN_CONFIDENCE) return
this.state.lastText = text
this.state.lastAt = Date.now()
this.recent.push({ text, confidence, grammar, at: this.state.lastAt})
if (this.recent.length > 12) this.recent.shift()

if (this.conversationActive && isExitPhrase(text)) {
this.endConversation()
return
}
// Dedicated wake grammar: whatever dictation made of it, it is a wake.
if (grammar === 'xiaod-wake') {
this.pendingUntil = Date.now() + WAKE_WINDOW_MS
this.onEvent({ type: 'wake', text, conversationUntil: this.extendConversation()})
return
}
const decision = matchWake(text, { pendingUntil: this.pendingUntil, now: Date.now(), wakeWord: this.wakeWord})
if (decision.kind === 'pending') {
this.pendingUntil = Date.now() + WAKE_WINDOW_MS
this.onEvent({ type: 'wake', text, conversationUntil: this.extendConversation()})
return
}
if (decision.kind === 'command') {
this.pendingUntil = 0
this.onEvent({
type: 'command', text: decision.command, raw: text, wake: decision.wake,
confidence, conversation: this.conversationActive, conversationUntil: this.extendConversation(),
})
return
}
if (this.conversationActive) {
this.onEvent({
type: 'command', text: text.trim(), raw: text, wake: false,
confidence, conversation: true, conversationUntil: this.extendConversation(),
})
return
}
this.onEvent({ type: 'transcript', text, ignored: true})
}
}
