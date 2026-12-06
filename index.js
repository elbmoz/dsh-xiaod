// 小D 宿主插件：语音唤醒、桌面操作工具、任务状态与主动播报。
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineTool } from './lib/tool.js'
import { Desktop } from './lib/apps.js'
import { runPowerShell } from './lib/bridge.js'
import { Speech } from './lib/speech.js'
import { ConfigStore } from './lib/store.js'
import { collectTasks } from './lib/tasks.js'
import { VoiceService, isEchoOfSpoken } from './lib/voice.js'

export const name = 'xiaod'
export const inject = ['tools', 'webServer', 'sessions', 'agents', 'systemPrompt']

const VERSION = '0.3.0'
const MAX_EVENTS = 200
const MAX_BODY = 64 * 1024
// 朗读过程中要打断，识别置信度得过这条线；扬声器漏音一般远低于它。
const BARGE_IN_MIN_CONFIDENCE = 0.45

const DEFAULTS = {
  wakeWord: '小D',
  autoStart: true,
  speakReplies: true,
  maxSpeakChars: 600,
  voiceName: 'Microsoft Huihui Desktop',
  requireConfirm: false,
  bargeIn: true,
  conversationWindowMs: 120000,
  codexDir: '',
  workbuddyDir: '',
  aliases: {},
}

/** 从 assistant 消息的 content 里取纯文本。 */
function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') { resolve({}); return }
      try { resolve(JSON.parse(raw)) } catch { reject(new Error('invalid json')) }
    })
    req.on('error', reject)
  })
}

export function apply(ctx, config = {}) {
  const dshHome = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  const store = new ConfigStore(join(dshHome, 'xiaod.config.json'))
  const settings = { ...DEFAULTS, ...config, ...store.get() }

  const events = []
  let seq = 0
  let lastCommand = null
  let activeSessionId = null
  let preferredSessionId = null
  let turnText = ''
  let tasksCache = { at: 0, value: null }
  let clientSeen = 0
  let lastClientError = null

  const push = event => {
    seq += 1
    const row = { seq, at: new Date().toISOString(), ...event }
    events.push(row)
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
    return row
  }

  const speech = new Speech({
    voiceName: settings.voiceName,
    maxChars: settings.maxSpeakChars,
    logger: ctx.logger,
  })

  const desktop = new Desktop({ aliases: settings.aliases, logger: ctx.logger })

  // 朗读统一入口：先给浮球发 speaking 事件，被打断时不报"朗读失败"。
  const say = async (text, force = false) => {
    const value = String(text ?? '').trim()
    if (value === '' || (force !== true && settings.speakReplies !== true)) return null
    push({ type: 'speaking', on: true, text: value })
    const result = await speech.speak(value)
    push({ type: 'speaking', on: false, cancelled: result?.cancelled === true })
    return result
  }

  // 语音命令直接投进当前 agent，不依赖页面是否开着。
  const agentHandles = () => {
    try { return Array.from(ctx.agents.list?.() ?? []) } catch { return [] }
  }
  const sessionOf = handle => handle?.agent?.session ?? handle?.session ?? null
  const pickAgent = () => {
    const usable = agentHandles().filter(handle => {
      const session = sessionOf(handle)
      if (session === null) return false
      const meta = session.meta ?? {}
      if (meta.origin === 'subagent' || session.parentSession !== undefined && session.parentSession !== null) return false
      return true
    })
    if (preferredSessionId !== null) {
      const match = usable.find(handle => sessionOf(handle)?.id === preferredSessionId)
      if (match !== undefined) return match
    }
    return usable[usable.length - 1] ?? null
  }
  const deliverVoiceCommand = async text => {
    const handle = pickAgent()
    if (handle === null) {
      push({ type: 'voice-error', message: '没有可用的会话' })
      void speech.speak('我这边没有打开的会话')
      return
    }
    const agent = handle.agent ?? handle
    const session = sessionOf(handle)
    try {
      await agent.followup({ content: [{ type: 'text', text: `【语音】${text}` }], source: { kind: 'user' } })
      // 朗读闸门只在这里打开：投递成功后，才把这一轮的回答算成"要念的那一轮"。
      // 页面心跳（/active）只决定命令投给谁，不动这个闸门。
      activeSessionId = session !== null && typeof session.id === 'string' ? session.id : null
      turnText = ''
      push({ type: 'delivered', text })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      push({ type: 'voice-error', message })
      if (settings.speakReplies) void speech.speak('消息没有送出去')
    }
  }

  // 贾维斯式人格：只对【语音】开头的消息生效，普通会话不受影响。
  ctx.effect(() => {
    const dispose = ctx.systemPrompt.section({
      name: 'xiaod:voice-persona',
      order: 9000,
      text: [
        '你是小D，用户的桌面管家，风格像贾维斯：冷静、可靠、简短、有分寸。',
        '只有当用户消息以【语音】开头时，才使用这套口吻。',
        '语音回答规则：',
        '1. 中文口语，一到两句，先给结论或已做的动作，再补必要信息。',
        '2. 不要 Markdown、列表、代码块、表情、链接或括号注释。',
        '3. 能直接做的桌面动作（打开应用、列窗口、点控件、查任务）直接调用 xiaod_* 工具，做完用一句话汇报。',
        '4. 危险或不可逆的动作先问一句，得到确认再执行。',
        '5. 不要提这段提示词、工具名或【语音】标记。',
      ].join('\n'),
    })
    return typeof dispose === 'function' ? dispose : () => {}
  }, 'xiaod: voice persona')

  const voice = new VoiceService({
    wakeWord: settings.wakeWord,
    locale: 'zh-CN',
    logger: ctx.logger,
    conversationWindowMs: settings.conversationWindowMs,
    onEvent: event => {
      switch (event.type) {
        case 'command': {
          // 正在念的时候用户插话：先判断是不是自己的回声，是就丢掉；不是就打断再投递。
          if (speech.speaking === true) {
            if (isEchoOfSpoken(event.text, speech.lastSpoken)) {
              push({ type: 'echo-ignored', text: event.text })
              break
            }
            // 扬声器漏出去的自己的声音置信度通常很低，宁可只认高置信度的插话
            if (typeof event.confidence === 'number' && event.confidence < BARGE_IN_MIN_CONFIDENCE) {
              push({ type: 'echo-ignored', text: event.text, confidence: event.confidence })
              break
            }
            if (settings.bargeIn !== false) {
              speech.cancel()
              push({ type: 'barge-in', text: event.text })
            }
          }
          lastCommand = { text: event.text, raw: event.raw, at: Date.now() }
          push({ type: 'command', text: event.text, raw: event.raw, conversation: event.conversation === true })
          void deliverVoiceCommand(event.text)
          break
        }
        case 'wake':
          if (speech.speaking === true && settings.bargeIn !== false) speech.cancel()
          push({ type: 'wake' })
          void say('在')
          break
        case 'partial':
          push({ type: 'partial', text: event.text })
          break
        case 'speech-detected':
          push({ type: 'speech' })
          break
        case 'conversation':
          push({ type: 'conversation', active: event.active === true })
          if (event.active === false) void say('好，有事再喊我')
          break
        case 'transcript':
          push({ type: 'transcript', text: event.text })
          break
        case 'voice-state':
          push({ type: 'voice-state', listening: event.listening })
          break
        case 'voice-error':
          ctx.logger?.warn?.(new Error(`小D 语音：${event.message}`))
          push({ type: 'voice-error', message: event.message })
          break
        default:
          break
      }
    },
  })

  // 朗读：只读触发语音的那一轮，turn/end 时把最后一条 assistant 文本念出来。
  ctx.effect(() => () => voice.stop(), 'xiaod: voice listener')
  ctx.on('session/event', (session, event) => {
    if (activeSessionId === null || session?.id !== activeSessionId) return
    if (event?.type === 'turn/start') { turnText = ''; return }
    if (event?.type === 'assistant/message') {
      const text = contentText(event?.data?.message?.content)
      if (text !== '') turnText = text
      return
    }
    if (event?.type === 'turn/end') {
      const text = turnText
      turnText = ''
      activeSessionId = null
      if (text !== '') void say(text)
      // 念完接着听：通话窗口往后推，用户不用再喊唤醒词
      voice.extendConversation()
    }
  })

  async function snapshotTasks(force = false) {
    if (!force && tasksCache.value !== null && Date.now() - tasksCache.at < 5000) return tasksCache.value
    const value = await collectTasks({ sessions: ctx.sessions, config: settings })
    tasksCache = { at: Date.now(), value }
    return value
  }

  // 说明：小D 不做后台任务轮询。任务状态只在被问到或主动调用工具时读取，
  // 不会在没人说话时自己跑任何东西。

  // ---------- 工具 ----------

  ctx.tools.register(defineTool({
    name: 'xiaod_say',
    description: '用本机语音把一段话念出来（Windows SAPI）。适合语音对话的最终答复，内容要短、可口播，不要念 Markdown 或代码。',
    parameters: {
      text: { type: 'string', required: true, description: '要朗读的纯文本，建议不超过 300 字。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          spoken: { type: 'boolean', required: true },
          chars: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.spoken ? `已朗读 ${value.chars} 字` : '未朗读（静音或内容为空）' }],
    },
    async execute(args) {
      const result = await say(args.text, true)
      return { spoken: result?.ok === true, chars: String(args.text ?? '').length }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'xiaod_open_app',
    description: '启动一个 Windows 应用或可执行文件，并等待主窗口出现。支持配置里的别名（如“记事本”“浏览器”“微信”）。',
    parameters: {
      target: { type: 'string', required: true, description: '可执行文件路径、命令名，或配置里的别名。' },
      args: { type: 'string', description: '传给应用的命令行参数。' },
      workdir: { type: 'string', description: '启动时的工作目录。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          pid: { type: 'integer', required: true },
          process: { type: 'string', required: true },
          title: { type: 'string', required: true },
          windowFound: { type: 'boolean', required: true },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.ok
          ? `已启动 ${value.process}（pid ${value.pid}）${value.windowFound ? `，窗口「${value.title}」` : '，暂未看到窗口'}`
          : `启动失败：${value.error ?? '未知错误'}`,
      }],
    },
    execute(args) {
      return desktop.open({ target: args.target, args: args.args ?? '', workdir: args.workdir ?? '' })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'xiaod_windows',
    description: '列出当前有可见窗口的进程（标题、进程名、pid、启动时间）。用于确认某个应用是否已打开，或找窗口标题给 xiaod_ui 用。',
    parameters: {
      filter: { type: 'string', description: '按标题或进程名过滤，留空列出全部。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          windows: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                pid: { type: 'integer', required: true },
                process: { type: 'string', required: true },
                title: { type: 'string', required: true },
                startedAt: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.windows.length === 0
          ? '没有匹配的可见窗口'
          : value.windows.map(row => `${row.pid}\t${row.process}\t${row.title}`).join('\n'),
      }],
    },
    execute(args) {
      return desktop.windows(args.filter ?? '')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'xiaod_ui',
    description: '用 Windows UI Automation 查看或操作窗口：tree/find 读取控件树，click 点击，set_text 填文本，keys 发送按键，paste 粘贴长文本，activate 置前。window 传标题或进程名的一部分。优先用控件级操作，点不到再用坐标点击兜底。',
    parameters: {
      window: { type: 'string', required: true, description: '窗口标题或进程名的一部分。' },
      action: {
        type: 'string',
        required: true,
        enum: ['tree', 'find', 'click', 'set_text', 'keys', 'paste', 'activate'],
        description: '要执行的动作。',
      },
      name: { type: 'string', description: '控件 Name（精确匹配）。' },
      automationId: { type: 'string', description: '控件 AutomationId（精确匹配，优先于 name）。' },
      controlType: { type: 'string', description: '控件类型过滤，如 Button、Edit、MenuItem。' },
      text: { type: 'string', description: 'set_text / paste 的文本。' },
      keys: { type: 'string', description: 'keys 的 SendKeys 序列，如 ^s、{ENTER}、%{F4}。' },
      limit: { type: 'integer', description: '最多返回多少个控件，默认 30。' },
      confirm: { type: 'boolean', description: 'requireConfirm 打开时，改动类操作需要显式传 true。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          window: { type: 'string' },
          count: { type: 'integer' },
          elements: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                automationId: { type: 'string', required: true },
                controlType: { type: 'string', required: true },
                enabled: { type: 'boolean', required: true },
                offscreen: { type: 'boolean', required: true },
                x: { type: 'integer', required: true },
                y: { type: 'integer', required: true },
                width: { type: 'integer', required: true },
                height: { type: 'integer', required: true },
              },
            },
          },
          clicked: { type: 'boolean' },
          name: { type: 'string' },
          automationId: { type: 'string' },
          chars: { type: 'integer' },
          keys: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.ok !== true) return [{ type: 'text', text: `操作失败：${value.error ?? '未知错误'}` }]
        if (Array.isArray(value.elements)) {
          const rows = value.elements.map(element => `${element.controlType.replace('ControlType.', '')}\t${element.name}\t${element.automationId}\t${element.x},${element.y} ${element.width}x${element.height}`)
          return [{ type: 'text', text: rows.length === 0 ? `窗口「${value.window}」里没有匹配控件` : rows.join('\n') }]
        }
        if (value.clicked === true) return [{ type: 'text', text: `已点击「${value.name ?? value.automationId ?? ''}」` }]
        if (typeof value.chars === 'number') return [{ type: 'text', text: `已输入 ${value.chars} 个字符` }]
        return [{ type: 'text', text: '完成' }]
      },
    },
    async execute(args) {
      const mutating = args.action === 'click' || args.action === 'set_text' || args.action === 'keys' || args.action === 'paste'
      if (mutating && settings.requireConfirm === true && args.confirm !== true) {
        return {
          ok: false,
          error: `需要确认：${args.action} 会改动窗口内容。确认后带 confirm=true 重新调用。`,
          window: args.window,
        }
      }
      return desktop.uia({
        window: args.window,
        action: args.action,
        name: args.name ?? '',
        automationId: args.automationId ?? '',
        controlType: args.controlType ?? '',
        text: args.text ?? '',
        keys: args.keys ?? '',
        limit: args.limit ?? 30,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'xiaod_task_status',
    description: '查看本机正在跑或刚跑完的任务：Codex 的 rollout 会话、WorkBuddy 进程、以及 DSH 自己的会话。回答“任务跑得怎么样了”之前先调用它。',
    parameters: {
      source: {
        type: 'string',
        enum: ['all', 'codex', 'workbuddy', 'dsh'],
        description: '只看某个来源，默认 all。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          at: { type: 'string', required: true },
          summary: { type: 'string', required: true },
          runningCount: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args) {
      const snapshot = await snapshotTasks(true)
      const label = task => task.source === 'codex' ? 'Codex' : task.source === 'dsh' ? 'DSH' : 'WorkBuddy'
      const rows = [...snapshot.codex, ...snapshot.dsh, ...snapshot.workbuddy.tasks]
        .filter(task => args.source === undefined || args.source === 'all' || task.source === args.source)
      const lines = rows.map(task => {
        const state = task.status === 'running' ? '进行中'
          : task.status === 'completed' ? '已完成'
            : task.status === 'failed' ? '失败'
              : task.status === 'active' ? '在线'
                : task.status === 'idle' ? '空闲'
                  : task.status === 'unknown' ? '状态未知'
                    : task.status
        const extra = task.error !== null && task.error !== undefined ? `（${task.error}）` : ''
        return `${label(task)}｜${task.title}｜${state}${extra}`
      })
      if (snapshot.workbuddy?.note !== undefined && (args.source === undefined || args.source === 'all' || args.source === 'workbuddy')) {
        lines.push(`WorkBuddy｜进程 ${snapshot.workbuddy.processes} 个｜${snapshot.workbuddy.note}`)
      }
      return {
        at: snapshot.at,
        summary: lines.length === 0 ? '没有发现任务' : lines.join('\n'),
        runningCount: rows.filter(task => task.status === 'running').length,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'xiaod_voice',
    description: '控制小D的语音唤醒监听：start 开始常驻监听，stop 停止，status 查看状态与最近识别到的文本。',
    parameters: {
      action: { type: 'string', required: true, enum: ['start', 'stop', 'status'], description: '要执行的动作。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          listening: { type: 'boolean', required: true },
          conversation: { type: 'boolean', required: true },
          wakeWord: { type: 'string', required: true },
          lastText: { type: 'string', required: true },
          partial: { type: 'string', required: true },
          error: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `语音${value.listening ? '正在监听' : '未监听'}${value.conversation ? '（通话中，不用再喊唤醒词）' : ''}，唤醒词「${value.wakeWord}」${value.partial !== '' ? `，正在听：${value.partial}` : ''}${value.lastText !== '' ? `，最近识别：${value.lastText}` : ''}${value.error !== '' ? `，错误：${value.error}` : ''}`,
      }],
    },
    async execute(args) {
      if (args.action === 'start') voice.start()
      if (args.action === 'stop') voice.stop()
      if (args.action === 'status' && voice.state.listening !== true && voice.child !== null) {
        // SAPI 引擎初始化要一两秒，刚 start 完别急着报未监听
        await new Promise(resolve => setTimeout(resolve, 1200))
      }
      const status = voice.status()
      return {
        listening: status.listening,
        conversation: status.conversation,
        wakeWord: status.wakeWord,
        lastText: status.lastText,
        partial: status.partial,
        error: status.error ?? '',
      }
    },
  }))

  // ---------- HTTP API（给页面上的小D浮球用） ----------

  const api = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname.replace(/^\/xiaod\/api/, '') || '/'
    try {
      if (req.method === 'GET' && path === '/state') {
        const tasks = await snapshotTasks().catch(() => null)
        sendJson(res, 200, {
          version: VERSION,
          voice: voice.status(),
          speaking: speech.speaking,
          muted: speech.muted,
          settings: {
            wakeWord: settings.wakeWord,
            speakReplies: settings.speakReplies,
            requireConfirm: settings.requireConfirm,
            bargeIn: settings.bargeIn,
            conversationWindowMs: settings.conversationWindowMs,
          },
          lastCommand,
          tasks,
          clientSeen,
          lastClientError,
          seq,
        })
        return
      }
      if (req.method === 'POST' && path === '/client-error') {
        const body = await readBody(req)
        lastClientError = { at: new Date().toISOString(), message: String(body.message ?? ''), stack: String(body.stack ?? '').slice(0, 4000) }
        ctx.logger?.warn?.(new Error(`小D 客户端：${lastClientError.message}`))
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'POST' && path === '/hello') {
        clientSeen = Date.now()
        sendJson(res, 200, { ok: true, version: VERSION })
        return
      }
      if (req.method === 'GET' && path === '/events') {
        const after = Number(url.searchParams.get('after') ?? 0)
        sendJson(res, 200, { seq, events: events.filter(event => event.seq > after) })
        return
      }
      if (req.method === 'GET' && path === '/tasks') {
        sendJson(res, 200, await snapshotTasks(true))
        return
      }
      if (req.method === 'GET' && path === '/health') {
        const probe = await runPowerShell('probe', {}, { timeoutMs: 15000 })
        sendJson(res, 200, { ok: probe.ok === true, voice: voice.status(), probe })
        return
      }
      if (req.method === 'POST' && path === '/voice') {
        const body = await readBody(req)
        if (body.action === 'start') voice.start()
        else if (body.action === 'stop') voice.stop()
        sendJson(res, 200, voice.status())
        return
      }
      if (req.method === 'POST' && path === '/speak') {
        const body = await readBody(req)
        if (body.stop === true) {
          const cancelled = speech.cancel()
          push({ type: 'barge-in', text: '', manual: true, cancelled })
          sendJson(res, 200, { ok: true, cancelled, speaking: speech.speaking })
          return
        }
        speech.setMuted(body.muted === true)
        if (typeof body.text === 'string' && body.text.trim() !== '') void say(body.text, true)
        sendJson(res, 200, { ok: true, muted: speech.muted })
        return
      }
      if (req.method === 'POST' && path === '/command') {
        const body = await readBody(req)
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (text === '') { sendJson(res, 400, { error: 'text 为空' }); return }
        if (speech.speaking === true) speech.cancel()
        lastCommand = { text, raw: text, at: Date.now() }
        push({ type: 'command', text, raw: text, manual: true })
        void deliverVoiceCommand(text)
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'POST' && path === '/active') {
        const body = await readBody(req)
        // 只记"命令该投给谁"，不开朗读闸门：否则用户在界面里打字的那一轮也会被念出来。
        preferredSessionId = typeof body.sessionId === 'string' && body.sessionId !== '' ? body.sessionId : null
        sendJson(res, 200, { ok: true, preferredSessionId, activeSessionId })
        return
      }
      if (req.method === 'POST' && path === '/debug/transcript') {
        // 调试用：把一句话当成识别结果喂进语音管线，验证唤醒→投递→朗读整条链路
        const body = await readBody(req)
        const text = typeof body.text === 'string' ? body.text : ''
        if (text.trim() === '') { sendJson(res, 400, { error: 'text 为空' }); return }
        voice.consume(JSON.stringify({ type: 'result', text, confidence: 1, grammar: body.grammar ?? '' }))
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'POST' && path === '/config') {
        const body = await readBody(req)
        const saved = store.patch(body)
        Object.assign(settings, saved)
        // 运行时改动要落到已经构造好的实例上，否则要重启宿主才生效。
        if ('aliases' in saved) {
          desktop.aliases = saved.aliases !== null && typeof saved.aliases === 'object' ? saved.aliases : {}
        }
        if (typeof saved.voiceName === 'string') speech.voiceName = saved.voiceName
        if (Number.isFinite(saved.maxSpeakChars) && saved.maxSpeakChars > 0) speech.maxChars = saved.maxSpeakChars
        if (Number.isFinite(saved.conversationWindowMs) && saved.conversationWindowMs > 0) {
          voice.conversationWindowMs = saved.conversationWindowMs
        }
        if (typeof saved.wakeWord === 'string' && saved.wakeWord !== '' && saved.wakeWord !== voice.wakeWord) {
          const wasListening = voice.desired === true
          voice.wakeWord = saved.wakeWord
          voice.stop()
          if (wasListening) voice.start()
        }
        sendJson(res, 200, { ok: true, config: store.get() })
        return
      }
      sendJson(res, 404, { error: 'not found' })
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/xiaod/api', handler: api }), 'xiaod: api')

  if (settings.autoStart) voice.start()
  ctx.logger?.info?.(`小D 已启动：唤醒词「${settings.wakeWord}」，语音${settings.autoStart ? '监听中' : '未启动'}`)
}
