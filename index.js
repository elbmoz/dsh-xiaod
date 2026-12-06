// 小D v1 host plugin: layered voice assistant for DeepSeek Harness.
// Layers: voice providers (streaming ASR/TTS + barge-in) -> router (L0/L1/L2)
// -> SOP skill runtime + project index -> generic desktop executor.
// The host only wires them together; every layer is independently testable.
import { homedir} from 'node:os'
import { join, dirname} from 'node:path'
import { fileURLToPath} from 'node:url'
import { defineTool} from './lib/tool.js'
import { ConfigStore} from './lib/store.js'
import { route, splitSpokenDisplay} from './lib/router.js'
import { HotwordCorrector} from './lib/voice/hotwords.js'
import { BargeInController} from './lib/voice/bargein.js'
import { createAsrProvider} from './lib/voice/asr.js'
import { createTtsProvider, StreamingSpeaker} from './lib/voice/tts.js'
import { VoiceListener, isEchoOfSpoken} from './lib/voice/listener.js'
import { VoiceSetup} from './lib/voice/setup.js'
import { SherpaListener, buildSherpaCommand} from './lib/voice/sherpa.js'
import { PowerShellBridge} from './lib/desktop/bridge.js'
import { DesktopActions} from './lib/desktop/actions.js'
import { DesktopExecutor, actionsFacade} from './lib/desktop/executor.js'
import { getSnapshot} from './lib/desktop/perception.js'
import { collectProjects, findProject, summarizeProjects} from './lib/projects.js'
import { SkillRuntime} from './lib/skills/runtime.js'

export const name = 'xiaod'
export const inject = ['tools', 'webServer', 'sessions', 'agents', 'systemPrompt']
export const VERSION = '1.2.0'

const SKILLS_DIR = fileURLToPath(new URL('./skills/', import.meta.url))

export const DEFAULTS = {
wakeWord: '小D',
autoStart: true,
speakReplies: true,
requireConfirm: true,
bargeIn: true,
conversationWindowMs: 120000,
ttsProvider: 'edge',
asrProvider: 'bridge',
voiceEngine: 'auto',
voiceSetup: { autoDownload: true, downloadBase: '', pipIndex: ''},
sherpaCommand: '',
sherpaArgs: null,
voiceName: '',
codexDir: '',
aliases: { '记事本': 'notepad', '微信': 'WeChat'},
projectAliases: { '口袋S': 'pocket'},
hotwords: [],
corrections: [],
}

function contentText(content) {
if (typeof content === 'string') return content
if (!Array.isArray(content)) return ''
return content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
}
function sendJson(res, status, value) {
res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'})
res.end(JSON.stringify(value))
}
function readBody(req, limit = 64 * 1024) {
return new Promise((resolve, reject) => {
let size = 0; const chunks = []
req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); return} chunks.push(c)})
req.on('end', () => { const raw = Buffer.concat(chunks).toString('utf8').trim(); if (!raw) { resolve({}); return} try { resolve(JSON.parse(raw))} catch { reject(new Error('invalid json'))}})
req.on('error', reject)
})
}

export async function createXiaod(ctx = {}, config = {}) {
const settings = {...DEFAULTS,...config}
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
const store = new ConfigStore(join(dshHome, 'xiaod.config.json'))
Object.assign(settings, await store.load())

const events = []; let seq = 0
const push = ev => { const row = { seq: ++seq, at: new Date().toISOString(),...ev}; events.push(row); if (events.length > 200) events.splice(0, events.length - 200); return row}

const bridge = new PowerShellBridge({})
const actions = new DesktopActions(bridge, { aliases: settings.aliases})
const executor = new DesktopExecutor(actionsFacade(actions, () => getSnapshot(bridge)))
const corrector = new HotwordCorrector({ hotwords: settings.hotwords, corrections: settings.corrections})
const bargeIn = new BargeInController({})
const asr = createAsrProvider(settings)
const tts = createTtsProvider(settings, bridge)
const speaker = new StreamingSpeaker({ tts, onEvent: ev => push(ev)})
const skills = await SkillRuntime.load(SKILLS_DIR)

let preferredSessionId = null

// v1.2 voice engines. Two listeners share one event pipeline:
// - sapiListener: Windows SAPI bridge listener (v1.1 path, zero install).
// - sherpaListener: sherpa-onnx Python sidecar (scripts/xiaod-asr.py run
//   by the venv python that VoiceSetup prepares; no prebuilt mic exe
//   exists in the official Windows packages, hence the Python route).
// voiceEngine: 'auto' (default) starts SAPI immediately so wake works out
// of the box, prepares sherpa in the background, and switches when the
// sidecar is really ready; setup failures (e.g. no Python 3.10+) keep
// SAPI running and are reported in voice.setup with the reason;
// 'sherpa' uses only sherpa; 'sapi' behaves exactly like v1.1.
const voicePlatform = settings.voicePlatform ?? process.platform
let setupSummary = { state: 'missing', error: '', progress: null, complete: false, sidecarReady: false, pythonMissing: false }
let lastSetupProgressKey = ''
const voiceSetup = new VoiceSetup({
baseDir: join(dshHome, 'xiaod-voice'),
downloadBase: settings.voiceSetup?.downloadBase ?? '',
pipIndex: settings.voiceSetup?.pipIndex || undefined,
asrScript: fileURLToPath(new URL('./scripts/xiaod-asr.py', import.meta.url)),
onProgress: p => {
setupSummary.state = 'downloading'
setupSummary.progress = p
const pct = p.total ? Math.floor((p.received / p.total) * 100) : 0
const key = `${p.file}:${Math.floor(pct / 5)}`
if (key !== lastSetupProgressKey) { lastSetupProgressKey = key; push({ type: 'setup-progress', state: 'downloading', ...p }) }
},
})
const handleListenerEvent = ev => {
if (ev.type === 'wake') {
push({ type: 'wake'})
if (speaker.speaking) speaker.cancel()
bargeIn.startListening()
void say('在')
return
}
if (ev.type === 'command') {
// While we are speaking, first rule out our own echo, then barge in.
if (speaker.speaking) {
if (isEchoOfSpoken(ev.text, speaker.lastSpoken)) { push({ type: 'echo-ignored', text: ev.text}); return}
if (typeof ev.confidence === 'number' && ev.confidence < 0.45) { push({ type: 'echo-ignored', text: ev.text, confidence: ev.confidence}); return}
if (settings.bargeIn!== false) { speaker.cancel(); push({ type: 'barge-in', text: ev.text})}
}
push({ type: 'command', text: ev.text, raw: ev.raw, conversation: ev.conversation === true, via: 'voice'})
void runCommand(ev.text)
return
}
if (ev.type === 'conversation') {
push({ type: 'conversation', active: ev.active === true})
if (ev.active === false) { bargeIn.endConversation(); void say('好，有事再喊我')}
return
}
if (ev.type === 'partial') { push({ type: 'partial', text: ev.text}); return}
if (ev.type === 'transcript') { push({ type: 'transcript', text: ev.text}); return}
if (ev.type === 'voice-state') { push({ type: 'voice-state', listening: ev.listening === true}); return}
if (ev.type === 'voice-error' || ev.type === 'voice-exit') {
push({ type: ev.type, message: ev.message})
try { ctx.logger?.warn?.(new Error(`小D 语音：${ev.message}`))} catch { /* logger variants */}
return
}
if (ev.type === 'speech-detected') push({ type: 'speech'})
}

const sapiListener = new VoiceListener({
wakeWord: settings.wakeWord,
conversationWindowMs: settings.conversationWindowMs,
logger: ctx.logger ?? null,
onEvent: handleListenerEvent,
})
const sherpaListener = new SherpaListener({
paths: voiceSetup.paths(),
sherpaCommand: settings.sherpaCommand ?? '',
sherpaArgs: settings.sherpaArgs ?? null,
wakeWord: settings.wakeWord,
conversationWindowMs: settings.conversationWindowMs,
logger: ctx.logger ?? null,
onEvent: handleListenerEvent,
})
// Back-compat handle: most host code talks to "the listener"; the engine
// manager below retargets it. Prefer activeListener() in new code.
const listener = sapiListener
void voiceSetup.check().then(c => {
if (setupSummary.state !== 'downloading') setupSummary = { ...setupSummary, state: c.sidecarReady ? 'ready' : 'missing', complete: c.complete, sidecarReady: c.sidecarReady, pythonMissing: c.pythonMissing }
}).catch(() => {})

let activeEngine = 'sapi' // 'sapi' | 'sherpa' | 'none' — what is actually running
let voiceDesired = false
const activeListener = () => (activeEngine === 'sherpa' ? sherpaListener : sapiListener)
const sherpaSidecarAvailable = check => check.sidecarReady === true || !!(settings.sherpaCommand)

function switchToSherpa() {
sapiListener.stop()
sherpaListener.start()
activeEngine = 'sherpa'
push({ type: 'voice-engine', engine: 'sherpa' })
}

async function ensureSherpa({ thenSwitch }) {
try {
const r = await voiceSetup.ensure()
const check = r.check ?? await voiceSetup.check()
setupSummary = { state: r.state, error: r.error ?? '', progress: null, complete: check.complete, sidecarReady: check.sidecarReady, pythonMissing: r.pythonMissing === true || check.pythonMissing === true }
push({ type: 'setup-progress', state: r.state, error: setupSummary.error, sidecarReady: check.sidecarReady, pythonMissing: setupSummary.pythonMissing })
if (r.ok && sherpaSidecarAvailable(check)) { if (thenSwitch) switchToSherpa(); else { sherpaListener.start(); activeEngine = 'sherpa'; push({ type: 'voice-engine', engine: 'sherpa' }) } }
else if (r.ok && thenSwitch) {
// Runtime + models are in place but the microphone exe is not part of
// the official prebuilt package; stay on SAPI and say so in state.
push({ type: 'setup-progress', state: 'ready', sidecarReady: false, note: 'sherpa models ready but Python sidecar not ready; staying on SAPI' })
}
return r
} catch (e) {
setupSummary = { ...setupSummary, state: 'failed', error: String(e?.message ?? e) }
push({ type: 'setup-progress', state: 'failed', error: setupSummary.error })
return { ok: false, state: 'failed', error: setupSummary.error }
}
}

async function startVoice() {
voiceDesired = true
try {
const mode = settings.voiceEngine ?? 'auto'
if (mode === 'sapi' || voicePlatform !== 'win32') {
activeEngine = 'sapi'
sapiListener.start()
bargeIn.startListening()
return activeListener().status()
}
const check = await voiceSetup.check()
setupSummary = { ...setupSummary, state: check.sidecarReady ? 'ready' : 'missing', complete: check.complete, sidecarReady: check.sidecarReady, pythonMissing: check.pythonMissing }
if (mode === 'sherpa') {
if (check.complete && sherpaSidecarAvailable(check)) { sherpaListener.start(); activeEngine = 'sherpa'; push({ type: 'voice-engine', engine: 'sherpa' }) }
else { activeEngine = 'none'; void ensureSherpa({ thenSwitch: false }) }
return activeListener().status()
}
// auto: SAPI first so wake works immediately, sherpa takes over when ready.
activeEngine = 'sapi'
sapiListener.start()
bargeIn.startListening()
if (check.complete && sherpaSidecarAvailable(check)) switchToSherpa()
else if (check.complete) push({ type: 'setup-progress', state: 'ready', sidecarReady: false, note: 'sherpa models ready but Python sidecar not ready; staying on SAPI' })
else if (settings.voiceSetup?.autoDownload !== false) void ensureSherpa({ thenSwitch: true })
else setupSummary.state = 'missing'
} catch (e) {
push({ type: 'voice-error', message: String(e?.message ?? e) })
}
return activeListener().status()
}

function stopVoice() {
voiceDesired = false
sapiListener.stop()
sherpaListener.stop()
}

const projectIndex = async () => collectProjects({ sessions: ctx.sessions?? null, codexDir: settings.codexDir, aliases: settings.projectAliases, withGit: false})
const skillCtx = {
openApp: async target => actions.open(target),
fillText: async ({ window, text}) => actions.paste({ window, text}),
getProjectStatus: async query => { const idx = await projectIndex(); return { summary: summarizeProjects(idx, query), projects: findProject(idx, query)}},
// readUnread intentionally not injected until a real desktop backend is
// verified on Windows; the skill then honestly returns its SOP plan.
}

async function say(text) {
const { spoken} = splitSpokenDisplay(text)
if (!spoken || settings.speakReplies!== true) return { ok: false, skipped: true}
bargeIn.startSpeaking()
const epoch = bargeIn.epoch
await speaker.say(spoken)
if (bargeIn.epoch === epoch) bargeIn.finishSpeaking()
return { ok: true, spoken}
}

function pickAgent() {
let handles = []
try { handles = Array.from(ctx.agents?.list?.()?? [])} catch { handles = []}
const usable = handles.filter(h => { const s = h?.agent?.session?? h?.session; return s && s.meta?.origin!== 'subagent' &&!s.parentSession})
if (preferredSessionId) { const m = usable.find(h => (h?.agent?.session?? h?.session)?.id === preferredSessionId); if (m) return m}
return usable[usable.length - 1]?? null
}

async function deliverToAgent(text) {
const handle = pickAgent()
if (!handle) { push({ type: 'voice-error', message: '没有可用的会话'}); return { ok: false, error: 'no session'}}
const agent = handle.agent?? handle
await agent.followup({ content: [{ type: 'text', text: `${text}`}], source: { kind: 'user'}})
push({ type: 'delivered', text})
return { ok: true}
}

/** The single entry point for every voice / typed command. */
async function handleCommand(rawText, { confirm = false} = {}) {
const r = route(rawText, { hotwordCorrector: corrector})
push({ type: 'command', text: r.text, level: r.level, intent: r.intent})
if (r.level === 'L0') {
if (r.intent === 'stop_speaking') { speaker.cancel(); bargeIn.epoch++; return {...r, result: { ok: true, action: 'stopped'}}}
if (r.intent === 'end_conversation') { bargeIn.endConversation(); return {...r, result: { ok: true, action: 'ended'}}}
if (r.intent === 'open_app') {
const plan = await executor.run([{ action: 'open', args: { target: r.target}, verify: async snap =>!!snap?.windows?.length || undefined}], {})
// On non-Windows the bridge reports unavailable; surface that honestly.
const res = plan.results?.[0]?.result ?? { ok: plan.ok }
return { ...r, result: plan.ok ? { ...res, ok: true } : res }
}
}
if (r.level === 'L1' && r.skill) {
const result = await skills.run(r.skill, r.inputs?? {}, skillCtx, { confirm})
if (result.summary) void say(result.summary)
return {...r, result}
}
const delivered = await deliverToAgent(r.text)
return {...r, result: delivered}
}

/** handleCommand + voice-session tracking so L2 replies are spoken back. */
async function runCommand(text, { confirm = false} = {}) {
const r = await handleCommand(text, { confirm})
const handle = pickAgent(); const s = handle?.agent?.session?? handle?.session
if (s?.id && r.level === 'L2') voiceSessions.add(s.id)
return r
}

// Streamed replies: speak sentence-by-sentence as assistant text arrives,
// but only for turns that arrived by voice (tracked per session).
const voiceSessions = new Set()
ctx.on?.('session/event', (session, event) => {
if (!session?.id ||!voiceSessions.has(session.id)) return
if (event?.type === 'assistant/message') {
const text = contentText(event?.data?.message?.content)
if (text) { const { spoken} = splitSpokenDisplay(text); if (spoken) speaker.pushChunk(spoken)}
}
if (event?.type === 'turn/end') { speaker.flush(); voiceSessions.delete(session.id)}
})

// ---- Tools (names kept compatible with v0) ----
const tools = [
defineTool({ name: 'xiaod_say', description: '把一段短话用语音念出来。内容要可口播，不要 Markdown。', parameters: { text: { type: 'string', required: true}},
execute: async a => { const r = await say(a.text); return { spoken: r.ok === true, chars: String(a.text?? '').length}}}),
defineTool({ name: 'xiaod_open_app', description: '通用打开 Windows 应用（支持别名）。', parameters: { target: { type: 'string', required: true}, args: { type: 'string'}, workdir: { type: 'string'}},
execute: async a => actions.open(a.target, { args: a.args?? '', workdir: a.workdir?? ''})}),
defineTool({ name: 'xiaod_windows', description: '列出当前可见窗口。', parameters: { filter: { type: 'string'}},
execute: async a => actions.windows(a.filter?? '')}),
defineTool({ name: 'xiaod_ui', description: '通用 UI Automation 操作：tree/click/set_text/keys/paste/activate。mutating 动作在 requireConfirm 时需 confirm=true。', parameters: { window: { type: 'string', required: true}, action: { type: 'string', required: true}, name: { type: 'string'}, automationId: { type: 'string'}, controlType: { type: 'string'}, text: { type: 'string'}, keys: { type: 'string'}, limit: { type: 'integer'}, confirm: { type: 'boolean'}},
execute: async a => {
const mutating = ['click', 'set_text', 'keys', 'paste'].includes(a.action)
if (mutating && settings.requireConfirm && a.confirm!== true) return { ok: false, needsConfirm: true, error: '需要确认后带 confirm=true 重试'}
const facade = actionsFacade(actions, () => getSnapshot(bridge))
const map = { tree: 'tree', click: 'click', set_text: 'set_text', keys: 'keys', paste: 'paste', activate: 'focus'}
return facade.act(map[a.action]?? 'tree', a)
}}),
defineTool({ name: 'xiaod_task_status', description: '兼容旧版：查看 Codex/DSH/WorkBuddy 任务概况（内部走项目索引）。', parameters: { source: { type: 'string'}},
execute: async a => { const idx = await projectIndex(); return { at: idx.at, summary: summarizeProjects(idx, a.source?? ''), runningCount: idx.runningCount}}}),
defineTool({ name: 'xiaod_project_status', description: '按项目名/别名/来源查项目状态卡片（带时间戳与 git 信息可选）。', parameters: { project: { type: 'string'}, source: { type: 'string'}},
execute: async a => { const idx = await projectIndex(); const q = a.project?? a.source?? ''; return { at: idx.at, summary: summarizeProjects(idx, q), projects: findProject(idx, q), workbuddy: idx.workbuddy}}}),
defineTool({ name: 'xiaod_skill', description: 'SOP Skill：action=list 列出，match 按一句话匹配，run 运行（mutating 需 confirm=true）。', parameters: { action: { type: 'string', required: true}, id: { type: 'string'}, text: { type: 'string'}, inputs: { type: 'object'}, confirm: { type: 'boolean'}},
execute: async a => {
if (a.action === 'list') return { ok: true, skills: skills.list()}
if (a.action === 'match') return { ok: true, matches: skills.match(a.text?? '')}
if (a.action === 'run') return skills.run(a.id?? '', a.inputs?? {}, skillCtx, { confirm: a.confirm === true})
return { ok: false, error: `unknown action ${a.action}`}
}}),
defineTool({ name: 'xiaod_voice', description: '语音监听控制：start 按 voiceEngine 策略启动常驻监听（auto：SAPI 先行、sherpa 就绪后切换），stop 停止，status 返回真实引擎与监听状态（是否在听、最近识别、通话窗口、错误、sherpa 安装状态）。', parameters: { action: { type: 'string', required: true}},
execute: async a => {
if (a.action === 'start') await startVoice()
if (a.action === 'stop') { stopVoice(); speaker.cancel(); bargeIn.endConversation()}
const st = activeListener().status()
return { listening: st.listening, conversation: st.conversation, state: bargeIn.state, wakeWord: st.wakeWord, lastText: st.lastText, partial: st.partial, error: st.error, recognizer: st.recognizer, engine: activeEngine, setup: setupSummary, asrProvider: asr.name, ttsProvider: tts.name}
}}),
]
for (const t of tools) { try { ctx.tools?.register?.(t)} catch { /* host variants */}}

// ---- Persona: Jarvis-style, voice turns only ----
try {
ctx.effect?.(() => ctx.systemPrompt?.section?.({
name: 'xiaod:voice-persona', order: 9000,
text: [
'你是小D，用户的桌面管家，风格像贾维斯：冷静、可靠、简短、有分寸，有稳定的人格但不抢戏。',
'只有当用户消息以开头时才使用这套口吻；文字会话不受影响。',
'语音回答先给结论或已完成的动作，一到两句口语，不念 Markdown、列表、代码或链接。',
'需要操作电脑时优先走通用 SOP skill（xiaod_skill）和通用桌面工具，不为单个应用写特例。',
'会改动电脑状态的动作按 skill 的安全等级先确认；只读查询直接做完再汇报。',
'不知道或没查到就直说，不推测项目状态、不编造消息内容。',
].join('\n'),
}), 'xiaod: voice persona')
} catch { /* persona is best-effort */}

// ---- HTTP API for the floating ball ----
const api = async (req, res) => {
const url = new URL(req.url?? '/', 'http://127.0.0.1')
const path = url.pathname.replace(/^\/xiaod\/api/, '') || '/'
try {
if (req.method === 'POST' && path === '/hello') return sendJson(res, 200, { ok: true, version: VERSION })
      if (req.method === 'GET' && path === '/state') return sendJson(res, 200, { version: VERSION, voice: {...activeListener().status(), state: bargeIn.state, engine: activeEngine, setup: setupSummary}, speaking: speaker.speaking, skills: skills.list(), seq})
if (req.method === 'GET' && path === '/health') { const probe = await bridge.call('probe', {}, { timeoutMs: 15000}).catch(e => ({ ok: false, error: String(e?.message?? e)})); const sherpa = await voiceSetup.check().catch(() => null); return sendJson(res, 200, { ok: probe?.ok === true, version: VERSION, voice: activeListener().status(), engine: activeEngine, setup: setupSummary, sherpa, probe})}
if (req.method === 'POST' && path === '/voice') { const body = await readBody(req); if (body.action === 'start') await startVoice(); else if (body.action === 'stop') stopVoice(); return sendJson(res, 200, activeListener().status())}
if (req.method === 'POST' && path === '/debug/transcript') { const body = await readBody(req); const text = String(body.text?? ''); if (!text.trim()) return sendJson(res, 400, { error: 'text 为空'}); activeListener().feedText(text, { confidence: body.confidence?? 1, grammar: body.grammar?? ''}); return sendJson(res, 200, { ok: true, voice: activeListener().status()})}
if (req.method === 'GET' && path === '/events') { const after = Number(url.searchParams.get('after')?? 0); return sendJson(res, 200, { seq, events: events.filter(e => e.seq > after)})}
if (req.method === 'GET' && path === '/skills') return sendJson(res, 200, { skills: skills.list()})
if (req.method === 'GET' && path === '/projects') { const idx = await projectIndex(); return sendJson(res, 200, idx)}
if (req.method === 'GET' && path === '/config') return sendJson(res, 200, { config: { wakeWord: settings.wakeWord, speakReplies: settings.speakReplies, requireConfirm: settings.requireConfirm, ttsProvider: settings.ttsProvider, asrProvider: settings.asrProvider, voiceEngine: settings.voiceEngine, voiceSetup: settings.voiceSetup, sherpaCommand: settings.sherpaCommand, projectAliases: settings.projectAliases}})
if (req.method === 'POST' && path === '/command') {
const body = await readBody(req); const text = String(body.text?? '').trim()
if (!text) return sendJson(res, 400, { error: 'text 为空'})
if (speaker.speaking) { const d = bargeIn.onUserSpeech(text, { confidence: body.confidence?? 1}); if (d.action === 'barge-in') speaker.cancel(); if (d.action === 'yield') return sendJson(res, 200, { ok: true, yielded: true})}
const r = await runCommand(text, { confirm: body.confirm === true})
return sendJson(res, 200, { ok: true, route: { level: r.level, intent: r.intent, skill: r.skill?? null}, result: r.result?? null})
}
if (req.method === 'POST' && path === '/speak') {
const body = await readBody(req)
if (body.stop === true) { speaker.cancel(); return sendJson(res, 200, { ok: true, cancelled: true})}
if (typeof body.text === 'string' && body.text.trim()) void say(body.text)
return sendJson(res, 200, { ok: true})
}
if (req.method === 'POST' && path === '/skills/run') {
const body = await readBody(req)
return sendJson(res, 200, await skills.run(String(body.id?? ''), body.inputs?? {}, skillCtx, { confirm: body.confirm === true}))
}
if (req.method === 'POST' && path === '/config') {
const body = await readBody(req); const saved = await store.patch(body); Object.assign(settings, saved)
if (typeof saved.wakeWord === 'string' && saved.wakeWord) { sapiListener.wakeWord = saved.wakeWord; sherpaListener.wakeWord = saved.wakeWord }
if (Number.isFinite(saved.conversationWindowMs) && saved.conversationWindowMs > 0) { sapiListener.conversationWindowMs = saved.conversationWindowMs; sherpaListener.conversationWindowMs = saved.conversationWindowMs }
if (typeof saved.sherpaCommand === 'string') sherpaListener.commandSpec = buildSherpaCommand(voiceSetup.paths(), { sherpaCommand: saved.sherpaCommand, sherpaArgs: settings.sherpaArgs ?? null })
if (saved.voiceEngine) { stopVoice(); if (voiceDesired || settings.autoStart) await startVoice() }
if (saved.autoStart === true && !activeListener().status().listening) await startVoice()
if (saved.autoStart === false) stopVoice()
return sendJson(res, 200, { ok: true, config: saved})
}
if (req.method === 'POST' && path === '/active') { const body = await readBody(req); preferredSessionId = typeof body.sessionId === 'string' && body.sessionId? body.sessionId: null; return sendJson(res, 200, { ok: true, preferredSessionId})}
return sendJson(res, 404, { error: 'not found'})
} catch (e) { return sendJson(res, 500, { error: String(e?.message?? e)})}
}
try { ctx.effect?.(() => ctx.webServer?.register?.({ kind: 'prefix', path: '/xiaod/api', handler: api}), 'xiaod: api')} catch { /* optional */}
try { ctx.effect?.(() => () => stopVoice(), 'xiaod: listener')} catch { /* optional */}

if (settings.autoStart) {
void startVoice()
}

return { settings, speaker, bargeIn, skills, executor, actions, bridge, listener, sapiListener, sherpaListener, activeListener, voiceSetup, getEngine: () => activeEngine, getSetupSummary: () => setupSummary, startVoice, stopVoice, handleCommand, runCommand, say, projectIndex, events, api}
}

export function apply(ctx, config = {}) {
// DSH calls apply synchronously in some hosts; kick off async init and
// return the promise so hosts that await it get the full runtime.
return createXiaod(ctx, config)
}
export default apply
