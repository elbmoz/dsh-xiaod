// 小D floating ball: status (listening / thinking / speaking), live partial
// bubble, interrupt button, and a small panel with a command box + skill list.
// Command delivery never depends on this client; it is a view + convenience.
;(function () {
  if (typeof document === 'undefined') return
  const API = '/xiaod/api'
  let seq = 0
  let state = { voice: { state: 'idle', listening: false }, speaking: false }

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const root = document.createElement('div')
  root.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:99999;font-family:system-ui,sans-serif'
  root.innerHTML = `
    <div id="xiaod-bubble" style="display:none;max-width:280px;margin-bottom:8px;padding:8px 10px;border-radius:10px;background:rgba(20,24,32,.92);color:#eef;font-size:13px"></div>
    <div id="xiaod-panel" style="display:none;width:300px;margin-bottom:8px;padding:10px;border-radius:12px;background:rgba(20,24,32,.96);color:#eef;font-size:13px">
      <div id="xiaod-status" style="margin-bottom:6px">小D</div>
      <div id="xiaod-setup" style="display:none;margin-bottom:6px;font-size:12px;color:#aab">
        <div id="xiaod-setup-text"></div>
        <div style="height:6px;border-radius:3px;background:#223;margin-top:4px;overflow:hidden"><div id="xiaod-setup-bar" style="height:100%;width:0%;background:#2f6fed"></div></div>
      </div>
      <div style="display:flex;gap:6px">
        <input id="xiaod-input" placeholder="说或打一句命令…" style="flex:1;padding:6px;border-radius:8px;border:1px solid #445;background:#111;color:#eef">
        <button id="xiaod-send" style="padding:6px 10px;border-radius:8px;border:0;background:#2f6fed;color:#fff">发送</button>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px">
        <button id="xiaod-stop" style="padding:5px 10px;border-radius:8px;border:1px solid #667;background:transparent;color:#eef">打断</button>
        <button id="xiaod-skills-btn" style="padding:5px 10px;border-radius:8px;border:1px solid #667;background:transparent;color:#eef">Skills</button>
      </div>
      <div id="xiaod-skills" style="display:none;margin-top:8px;white-space:pre-wrap"></div>
      <div id="xiaod-last" style="margin-top:8px;color:#aab;white-space:pre-wrap"></div>
    </div>
    <button id="xiaod-ball" title="小D" style="width:52px;height:52px;border-radius:50%;border:0;background:#2f6fed;color:#fff;font-size:22px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.35)">D</button>`
  document.body.appendChild(root)

  const $ = id => root.querySelector('#' + id)
  const bubble = $('xiaod-bubble'), panel = $('xiaod-panel'), ball = $('xiaod-ball')

  async function api(path, body) {
    const res = await fetch(API + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    return res.json().catch(() => ({}))
  }
  function renderSetup() {
    const box = $('xiaod-setup'); if (!box) return
    const s = (state.voice ?? {}).setup ?? setupInfo
    if (!s || !s.state || s.state === 'missing') { box.style.display = 'none'; return }
    const text = $('xiaod-setup-text'), bar = $('xiaod-setup-bar')
    if (s.state === 'downloading') {
      const p = s.progress ?? {}
      const pct = p.overallTotal ? Math.floor((p.overallReceived / p.overallTotal) * 100) : 0
      box.style.display = 'block'; text.style.color = '#aab'
      text.textContent = `正在准备 Sherpa 语音引擎（${esc(p.file ?? '')} ${pct}%），当前先用 SAPI`
      bar.style.width = `${pct}%`
    } else if (s.state === 'failed' && s.pythonMissing) {
      box.style.display = 'block'; text.style.color = '#f87171'
      text.textContent = 'Sherpa 需要 Python 3.10+，本机未找到，已继续用 SAPI'
      bar.style.width = '0%'
    } else if (s.state === 'failed') {
      box.style.display = 'block'; text.style.color = '#f87171'
      text.textContent = `Sherpa 准备失败，已继续用 SAPI：${esc(s.error ?? '')}`
      bar.style.width = '0%'
    } else if (s.state === 'ready' && s.sidecarReady === false) {
      box.style.display = 'block'; text.style.color = '#aab'
      text.textContent = 'Sherpa 模型已就绪，但 Python sidecar 未就绪，暂用 SAPI'
      bar.style.width = '100%'
    } else { box.style.display = 'none' }
  }
  let setupInfo = null
  function render() {
    const v = state.voice ?? {}
    const err = typeof v.error === 'string' ? v.error : ''
    const listening = v.listening === true
    const label = err ? '监听异常' : state.speaking ? '正在播报' : v.conversation ? '通话中' : listening ? '正在聆听' : v.state === 'thinking' ? '正在思考' : '未监听'
    const engineLabel = v.engine === 'sherpa' ? ' · 引擎 Sherpa' : v.engine ? ' · 引擎 SAPI' : ''
    const statusEl = $('xiaod-status')
    statusEl.textContent = err ? `小D · ${label}：${err}` : `小D · ${label}${engineLabel}${v.lastText ? ` · 最近识别：${v.lastText}` : ''}`
    statusEl.style.color = err || !listening ? '#f87171' : ''
    ball.style.background = err || !listening ? '#dc2626' : state.speaking ? '#d97706' : v.conversation ? '#16a34a' : '#2f6fed'
    ball.title = err ? `小D 监听异常：${err}` : listening ? '小D 正在聆听' : '小D 未监听'
    renderSetup()
  }
  async function refresh() {
    try {
      state = await api('/state')
      render()
      const ev = await api(`/events?after=${seq}`)
      for (const e of ev.events ?? []) {
        seq = Math.max(seq, e.seq)
        if (e.type === 'partial') { bubble.style.display = e.text ? 'block' : 'none'; bubble.textContent = e.text ? `正在听：${e.text}` : '' }
        if (e.type === 'command') $('xiaod-last').textContent = `听到：${e.text}`
        if (e.type === 'wake') { bubble.style.display = 'block'; bubble.textContent = '在' }
        if (e.type === 'voice-error' || e.type === 'voice-exit') { bubble.style.display = 'block'; bubble.textContent = `监听异常：${e.message ?? ''}`; render() }
        if (e.type === 'speaking') { bubble.style.display = e.text ? 'block' : 'none'; bubble.textContent = e.on ? `正在说：${e.text}` : bubble.textContent }
        if (e.type === 'setup-progress') { setupInfo = { state: e.state, error: e.error ?? '', sidecarReady: e.sidecarReady, pythonMissing: e.pythonMissing, progress: e.file ? { file: e.file, received: e.received, total: e.total, overallReceived: e.overallReceived, overallTotal: e.overallTotal } : (setupInfo?.progress ?? null) }; renderSetup() }
        if (e.type === 'voice-engine') { bubble.style.display = 'block'; bubble.textContent = e.engine === 'sherpa' ? '已切换到 Sherpa 识别' : `已切换引擎：${e.engine}`; void refresh() }
      }
    } catch { /* host not up yet */ }
  }
  ball.addEventListener('click', () => { panel.style.display = panel.style.display === 'none' ? 'block' : 'none' })
  $('xiaod-stop').addEventListener('click', () => void api('/speak', { stop: true }))
  $('xiaod-send').addEventListener('click', () => { const v = $('xiaod-input').value.trim(); if (v) { $('xiaod-input').value = ''; void api('/command', { text: v }) } })
  $('xiaod-skills-btn').addEventListener('click', async () => {
    const box = $('xiaod-skills'); const show = box.style.display === 'none'
    box.style.display = show ? 'block' : 'none'
    if (show) { const r = await api('/skills'); box.textContent = (r.skills ?? []).map(s => `${esc(s.id)}（${esc(s.safety)}）\n${esc(s.description)}`).join('\n\n') || '暂无 skill' }
  })
  void api('/hello', {}).catch(() => {})
  setInterval(refresh, 1200)
  void refresh()
})()
