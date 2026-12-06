// Conversation router: not every utterance deserves a full LLM turn.
//
//  L0  deterministic commands  -> executed directly, no LLM (fast, stable)
//  L1  structured queries      -> routed to an SOP skill with real data
//  L2  open dialogue / work    -> handed to the DSH agent
//
// It also owns the dual-channel split: `display` is the full text for the
// screen, `spoken` is a short, speakable summary. TTS only ever reads the
// spoken channel, so long answers are no longer hacked off at N characters.
import { splitSentences } from './voice/segmenter.js'
import { cleanForSpeech } from './voice/tts.js'

const STOP_RE = /^(停下|停|别说了|闭嘴|停止朗读|不要念了|安静)[。！!]?$/
const END_RE = /(结束通话|退出通话|结束对话|退下|没事了|再见|拜拜)/
const OPEN_RE = /^(?:请)?(?:帮我)?(?:打开|启动|开启|运行)\s*(.+)$/
const UNREAD_RE = /(谁.*发.*消息|未读|新消息|有人找我|谁给我发|看看.*消息|读.*消息)/
const PROJECT_RE = /(项目|任务).*(怎么样|进展|状态|进度|进行)|(?:怎么样了|进展如何|什么状态).*$/
const KNOWN_SOURCES = ['WorkBuddy', 'Codex', 'DSH']
const KNOWN_APPS = ['微信', 'QQ', 'Telegram', '钉钉', '飞书', '邮件']

function stripPunct(s) { return String(s ?? '').replace(/[。！？!?]+$/, '').trim() }

export function route(text, { hotwordCorrector = null } = {}) {
  let raw = String(text ?? '').trim()
  let corrections = []
  if (hotwordCorrector) { const r = hotwordCorrector.correct(raw); raw = r.text; corrections = r.corrections }
  const clean = stripPunct(raw)
  const base = { raw, text: clean, corrections }

  if (!clean) return { ...base, level: 'L2', intent: 'empty' }
  if (STOP_RE.test(clean)) return { ...base, level: 'L0', intent: 'stop_speaking' }
  if (END_RE.test(clean)) return { ...base, level: 'L0', intent: 'end_conversation' }

  const open = OPEN_RE.exec(clean)
  if (open && !/(项目|会话)/.test(open[1])) {
    return { ...base, level: 'L0', intent: 'open_app', target: stripPunct(open[1].replace(/^(一下|这个|那个)\s*/, '')) }
  }

  if (UNREAD_RE.test(clean)) {
    const app = KNOWN_APPS.find(a => clean.includes(a))
    return { ...base, level: 'L1', intent: 'read_unread', skill: 'read-unread-messages', inputs: { app: app ?? '' } }
  }

  // Project / task status: explicit source, known project alias, or 项目+问法
  const source = KNOWN_SOURCES.find(s => clean.toLowerCase().includes(s.toLowerCase()))
  const asksStatus = /(怎么样|进展|状态|进度|进行|跑得|完成了吗)/.test(clean)
  if (source && (asksStatus || /项目|任务/.test(clean))) {
    return { ...base, level: 'L1', intent: 'project_status', skill: 'check-project-status', inputs: { source, project: '' } }
  }
  if (PROJECT_RE.test(clean) || (/项目/.test(clean) && asksStatus)) {
    // Try to lift a project name: 《x》 or the token before 项目
    const quoted = /《([^》]+)》/.exec(clean)?.[1]
    const before = /([\u4e00-\u9fa5A-Za-z0-9]+)\s*项目/.exec(clean)?.[1]
    const project = quoted ?? (before && !/这个|那个|哪些|什么/.test(before) ? before : '')
    return { ...base, level: 'L1', intent: 'project_status', skill: 'check-project-status', inputs: { project, source: '' } }
  }
  if (open) { // 打开 X 项目 / 继续项目 -> open-and-continue skill (L1, mutating skill handles its own confirm gate)
    return { ...base, level: 'L1', intent: 'open_and_continue', skill: 'open-and-continue', inputs: { project: stripPunct(open[1].replace(/项目$/, '')), app: '', prompt: '' } }
  }

  return { ...base, level: 'L2', intent: 'dialogue' }
}

/** Dual channel: full text for screen, 1-2 speakable sentences for TTS. */
export function splitSpokenDisplay(text, { maxSpokenChars = 140 } = {}) {
  const display = String(text ?? '').trim()
  if (!display) return { spoken: '', display: '' }
  // Explicit marker wins: authors may write "口播：... \n---\n 全文..."
  const marker = /^口播[:：]\s*(.+?)(?:\n-{3,}|\n\n|$)/s.exec(display)
  if (marker) return { spoken: cleanForSpeech(marker[1], maxSpokenChars), display }
  const sentences = splitSentences(cleanForSpeech(display, 1000))
  let spoken = ''
  let taken = 0
  for (const s of sentences) {
    if (spoken && (spoken + s).length > maxSpokenChars) break
    spoken += s
    taken++
    if (taken >= 2 || spoken.length >= 60) break
  }
  return { spoken: spoken || cleanForSpeech(display, maxSpokenChars), display }
}
