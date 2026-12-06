// 小D 的页面浮球：显示语音状态和实时识别文本，把命令投进当前会话，顺手展示任务。
// 只用 DSH 已经注入的 sessions 服务，不直接读别的插件的 DOM。
window.__ModuleLoader__.load({
  id: 'dsh-xiaod',
  factory: () => {
    const module = { exports: {} }
    module.exports.inject = ['sessions']
    module.exports.apply = ctx => {
      try {
      void fetch('/xiaod/api/hello', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
      for (const stale of document.querySelectorAll('.xiaod-root')) stale.remove()
      const style = document.createElement('style')
      style.textContent = `
.xiaod-root{position:fixed;right:20px;bottom:96px;z-index:900;font:13px/1.4 Inter,"Microsoft YaHei",system-ui,sans-serif;color:#111827;-webkit-app-region:no-drag}
.xiaod-ball{width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:linear-gradient(145deg,#1d4ed8,#0ea5e9);color:#fff;font:700 20px/56px Inter,system-ui,sans-serif;text-align:center;box-shadow:0 8px 24px rgba(29,78,216,.28);transition:transform .15s ease,box-shadow .15s ease;position:relative}
.xiaod-ball:hover{transform:translateY(-1px);box-shadow:0 10px 28px rgba(29,78,216,.34)}
.xiaod-ball.listening{animation:xiaod-pulse 2s infinite}
.xiaod-ball.speaking{background:linear-gradient(145deg,#0e7490,#22d3ee)}
.xiaod-ball.conversation{box-shadow:0 0 0 3px rgba(34,197,94,.35),0 10px 28px rgba(29,78,216,.34)}
.xiaod-ball .xiaod-dot{position:absolute;right:6px;bottom:6px;width:10px;height:10px;border-radius:50%;background:#94a3b8;border:2px solid #fff}
.xiaod-ball.listening .xiaod-dot{background:#22c55e}
.xiaod-ball.speaking .xiaod-dot{background:#0891b2}
@keyframes xiaod-pulse{0%{box-shadow:0 0 0 0 rgba(14,165,233,.45)}70%{box-shadow:0 0 0 14px rgba(14,165,233,0)}100%{box-shadow:0 0 0 0 rgba(14,165,233,0)}}
.xiaod-live{position:absolute;right:0;bottom:68px;max-width:300px;display:flex;gap:6px;align-items:center;background:rgba(17,24,39,.92);color:#f9fafb;border-radius:12px;padding:7px 10px;font-size:12px;line-height:1.45;box-shadow:0 10px 26px rgba(15,23,42,.28);word-break:break-word}
.xiaod-live[hidden]{display:none}
.xiaod-live-dot{flex:0 0 7px;width:7px;height:7px;border-radius:50%;background:#22c55e}
.xiaod-live.live-speaking .xiaod-live-dot{background:#22d3ee;animation:xiaod-blink 1s infinite}
.xiaod-live.live-hearing .xiaod-live-dot{background:#f59e0b;animation:xiaod-blink .7s infinite}
@keyframes xiaod-blink{0%,100%{opacity:1}50%{opacity:.25}}
.xiaod-panel{position:absolute;right:0;bottom:68px;width:320px;max-height:440px;overflow:auto;background:rgba(255,255,255,.98);border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 18px 44px rgba(15,23,42,.18);padding:12px;backdrop-filter:blur(14px)}
.xiaod-panel[hidden]{display:none}
.xiaod-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}
.xiaod-title{font-weight:700;font-size:14px}
.xiaod-close{border:0;background:transparent;color:#6b7280;cursor:pointer;font-size:16px;line-height:1}
.xiaod-status{color:#6b7280;font-size:12px;margin-bottom:6px}
.xiaod-heard{color:#94a3b8;font-size:11px;margin-bottom:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.xiaod-actions{display:flex;gap:6px;margin-bottom:8px}
.xiaod-actions button{flex:1;height:30px;border:1px solid #d1d5db;background:#fff;border-radius:8px;cursor:pointer;font-size:12px;color:#374151}
.xiaod-actions button:hover{background:#f3f4f6}
.xiaod-actions button[hidden]{display:none}
.xiaod-form{display:flex;gap:6px;margin-bottom:10px}
.xiaod-input{flex:1;height:30px;border:1px solid #d1d5db;border-radius:8px;padding:0 8px;font-size:12px;color:#111827;background:#fff;outline:none}
.xiaod-input:focus{border-color:#0ea5e9;box-shadow:0 0 0 2px rgba(14,165,233,.15)}
.xiaod-form button{height:30px;padding:0 12px;border:0;border-radius:8px;background:#1d4ed8;color:#fff;font-size:12px;cursor:pointer}
.xiaod-tasks{font-size:12px;color:#374151}
.xiaod-task{display:flex;gap:6px;align-items:baseline;padding:3px 0;border-top:1px dashed #eef2f7}
.xiaod-task:first-child{border-top:0}
.xiaod-task .src{flex:0 0 58px;color:#6b7280}
.xiaod-task .st{flex:0 0 48px}
.xiaod-task .st.running{color:#0e7490}
.xiaod-task .st.completed{color:#15803d}
.xiaod-task .st.failed{color:#b91c1c}
.xiaod-task .ttl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
body[data-ds-dark-theme] .xiaod-panel{background:rgba(17,24,39,.98);border-color:#374151;color:#e5e7eb}
body[data-ds-dark-theme] .xiaod-status{color:#9ca3af}
body[data-ds-dark-theme] .xiaod-actions button{background:#1f2937;border-color:#374151;color:#e5e7eb}
body[data-ds-dark-theme] .xiaod-input{background:#111827;border-color:#374151;color:#e5e7eb}
body[data-ds-dark-theme] .xiaod-task{border-color:#1f2937}
body[data-ds-dark-theme] .xiaod-close{color:#9ca3af}
`
      document.head.append(style)

      const root = document.createElement('div')
      root.className = 'xiaod-root'
      root.innerHTML = `
<div class="xiaod-live" hidden><span class="xiaod-live-dot"></span><span class="xiaod-live-text"></span></div>
<div class="xiaod-panel" hidden>
  <div class="xiaod-head"><span class="xiaod-title">小D</span><button class="xiaod-close" type="button" aria-label="关闭">×</button></div>
  <div class="xiaod-status">正在读取状态…</div>
  <div class="xiaod-heard">最近听到：（还没听到）</div>
  <div class="xiaod-actions">
    <button type="button" data-act="toggle">开始监听</button>
    <button type="button" data-act="stop-speak" hidden>打断</button>
    <button type="button" data-act="refresh">刷新任务</button>
  </div>
  <form class="xiaod-form"><input class="xiaod-input" type="text" placeholder="打字当命令发出去" autocomplete="off"><button type="submit">发</button></form>
  <div class="xiaod-tasks">还没有任务</div>
</div>
<button class="xiaod-ball" type="button" aria-label="小D 语音">D<span class="xiaod-dot"></span></button>
`
      document.body.append(root)

      const ball = root.querySelector('.xiaod-ball')
      const panel = root.querySelector('.xiaod-panel')
      const live = root.querySelector('.xiaod-live')
      const liveTextEl = root.querySelector('.xiaod-live-text')
      const statusEl = root.querySelector('.xiaod-status')
      const heardEl = root.querySelector('.xiaod-heard')
      const tasksEl = root.querySelector('.xiaod-tasks')
      const toggleButton = root.querySelector('[data-act="toggle"]')
      const stopButton = root.querySelector('[data-act="stop-speak"]')
      const input = root.querySelector('.xiaod-input')

      let listening = false
      let speaking = false
      let conversation = false
      let partial = ''
      let liveText = ''
      let liveUntil = 0
      let lastSeq = 0
      let disposed = false
      let pollTimer = 0
      let stateTimer = 0
      let liveTimer = 0
      let heartbeatTimer = 0
      let longPressTimer = 0
      let longPressFired = false

      const paint = () => {
        ball.classList.toggle('listening', listening)
        ball.classList.toggle('speaking', speaking)
        ball.classList.toggle('conversation', conversation && listening)
        toggleButton.textContent = listening ? '停止监听' : '开始监听'
        stopButton.hidden = !speaking
        const phase = !listening ? '待机' : speaking ? '说话中' : conversation ? '通话中 · 在听' : '监听中'
        setStatus(phase)
        renderLive()
      }
      const setStatus = text => { statusEl.textContent = text }
      const setLive = (text, ms = 4000) => {
        liveText = text
        liveUntil = Date.now() + ms
        renderLive()
      }
      const renderLive = () => {
        const text = partial !== '' ? `正在听：${partial}` : speaking ? '正在说…' : (liveText !== '' && Date.now() < liveUntil ? liveText : '')
        liveTextEl.textContent = text
        live.hidden = panel.hidden === false || text === ''
        live.classList.toggle('live-hearing', partial !== '')
        live.classList.toggle('live-speaking', partial === '' && speaking)
      }

      const currentSessionId = () => {
        const snapshot = ctx.sessions.list.getSnapshot()
        const row = Object.values(snapshot.byId).find(item => (item.retainedBy?.mainView ?? 0) > 0)
        if (row !== undefined && row.id !== undefined) return row.id
        return snapshot.ids.length > 0 ? snapshot.ids[0] : null
      }

      // 命令由宿主直接投进 agent，这里只负责把"当前看的会话"告诉宿主。
      const heartbeatSession = () => {
        const sessionId = currentSessionId()
        if (sessionId === null) return
        void fetch('/xiaod/api/active', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        }).catch(() => {})
      }

      // 任务标题来自 Codex 会话名、目录名这些外部字符串，进 DOM 前统一转义，避免被当成标签执行。
      const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

      const renderTasks = tasks => {
        const rows = []
        if (tasks !== null && typeof tasks === 'object') {
          for (const task of [...(tasks.codex ?? []), ...(tasks.dsh ?? []), ...(tasks.workbuddy?.tasks ?? [])].slice(0, 6)) {
            const label = task.source === 'codex' ? 'Codex' : task.source === 'dsh' ? 'DSH' : 'WB'
            const state = task.status === 'running' ? '进行中' : task.status === 'completed' ? '完成' : task.status === 'failed' ? '失败' : task.status === 'active' ? '在线' : '空闲'
            rows.push(`<div class="xiaod-task"><span class="src">${esc(label)}</span><span class="st ${esc(task.status)}">${esc(state)}</span><span class="ttl" title="${esc(task.title)}">${esc(task.title)}</span></div>`)
          }
          if (tasks.workbuddy !== undefined && tasks.workbuddy !== null && rows.length === 0) {
            rows.push(`<div class="xiaod-task"><span class="src">WorkBuddy</span><span class="st idle">${tasks.workbuddy.running ? '运行中' : '未运行'}</span><span class="ttl">进程 ${tasks.workbuddy.processes ?? 0} 个</span></div>`)
          }
        }
        tasksEl.innerHTML = rows.length === 0 ? '还没有任务' : rows.join('')
      }

      const applyVoice = voice => {
        if (voice === null || typeof voice !== 'object') return
        listening = voice.listening === true
        conversation = voice.conversation === true
        if (typeof voice.partial === 'string') partial = voice.partial
        const recent = Array.isArray(voice.recent) ? voice.recent : []
        const last = recent.length > 0 ? recent[recent.length - 1] : null
        heardEl.textContent = `最近听到：${last === null ? '（还没听到）' : `${last.text}（${Math.round((last.confidence ?? 0) * 100)}%）`}`
      }

      const refreshState = async () => {
        if (disposed) return
        try {
          const state = await fetch('/xiaod/api/state').then(response => response.json())
          applyVoice(state.voice)
          speaking = state.speaking === true
          paint()
          renderTasks(state.tasks)
        } catch {
          setStatus('连接不到小D 宿主')
        }
      }

      const drainEvents = async () => {
        if (disposed) return
        try {
          const data = await fetch(`/xiaod/api/events?after=${lastSeq}`).then(response => response.json())
          lastSeq = typeof data.seq === 'number' ? data.seq : lastSeq
          for (const event of data.events ?? []) {
            if (event.type === 'partial') { partial = event.text ?? ''; paint() }
            if (event.type === 'speech') { if (partial === '') setLive('听到了声音…', 1200) }
            if (event.type === 'wake') { partial = ''; conversation = true; setLive('在，说命令', 3000) }
            if (event.type === 'command') { partial = ''; setLive(`听到：${event.text}`, 5000) }
            if (event.type === 'delivered') setLive('已送进会话，等回答…', 4000)
            if (event.type === 'barge-in') setLive('已打断，你说', 3000)
            if (event.type === 'speaking') { speaking = event.on === true; paint() }
            if (event.type === 'conversation') { conversation = event.active === true; if (conversation === false) partial = ''; paint() }
            if (event.type === 'voice-error') setLive(`没送出去：${event.message}`, 5000)
          }
        } catch { /* 宿主重启中，下一轮再试 */ }
      }

      const setListening = async next => {
        const action = next ? 'start' : 'stop'
        try {
          const state = await fetch('/xiaod/api/voice', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action }),
          }).then(response => response.json())
          listening = state.listening === true
          conversation = state.conversation === true
        } catch {
          listening = next
        }
        paint()
      }

      const stopSpeaking = async () => {
        try {
          await fetch('/xiaod/api/speak', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ stop: true }),
          })
          speaking = false
          setLive('已打断', 2500)
          paint()
        } catch { /* ignore */ }
      }

      const sendCommand = async text => {
        const value = String(text ?? '').trim()
        if (value === '') return
        try {
          await fetch('/xiaod/api/command', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: value }),
          })
          setLive(`发出：${value}`, 4000)
        } catch {
          setLive('发送失败，宿主可能没在跑', 4000)
        }
      }

      ball.addEventListener('click', () => {
        // 长按已经打开面板了，别再顺手把监听切掉
        if (longPressFired) { longPressFired = false; return }
        void setListening(!listening)
      })
      ball.addEventListener('contextmenu', event => {
        event.preventDefault()
        panel.hidden = !panel.hidden
        if (!panel.hidden) void refreshState()
        renderLive()
      })
      ball.addEventListener('pointerdown', () => {
        longPressFired = false
        longPressTimer = window.setTimeout(() => { longPressFired = true; panel.hidden = false; void refreshState(); renderLive() }, 650)
      })
      ball.addEventListener('pointerup', () => window.clearTimeout(longPressTimer))
      ball.addEventListener('pointerleave', () => window.clearTimeout(longPressTimer))
      root.querySelector('.xiaod-close').addEventListener('click', () => { panel.hidden = true; renderLive() })
      toggleButton.addEventListener('click', () => { void setListening(!listening) })
      stopButton.addEventListener('click', () => { void stopSpeaking() })
      root.querySelector('[data-act="refresh"]').addEventListener('click', async () => {
        try {
          const tasks = await fetch('/xiaod/api/tasks').then(response => response.json())
          renderTasks(tasks)
        } catch { /* ignore */ }
      })
      root.querySelector('.xiaod-form').addEventListener('submit', event => {
        event.preventDefault()
        const value = input.value
        input.value = ''
        void sendCommand(value)
      })

      void refreshState()
      void drainEvents()
      heartbeatSession()
      pollTimer = window.setInterval(() => { void drainEvents() }, 1200)
      stateTimer = window.setInterval(() => { void refreshState() }, 3000)
      liveTimer = window.setInterval(() => {
        if (liveText !== '' && Date.now() >= liveUntil) { liveText = ''; renderLive() }
      }, 800)
      heartbeatTimer = window.setInterval(() => { heartbeatSession() }, 4000)

      ctx.effect(() => () => {
        disposed = true
        window.clearInterval(pollTimer)
        window.clearInterval(stateTimer)
        window.clearInterval(liveTimer)
        window.clearInterval(heartbeatTimer)
        window.clearTimeout(longPressTimer)
        root.remove()
        style.remove()
      }, 'xiaod: floating ball')
      } catch (error) {
        void fetch('/xiaod/api/client-error', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message: String(error?.message ?? error), stack: String(error?.stack ?? '') }),
        }).catch(() => {})
        throw error
      }
    }
    return module.exports
  },
})
