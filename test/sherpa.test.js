import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { parseSherpaLine, buildSherpaCommand, SherpaListener } from '../lib/voice/sherpa.js'

test('parseSherpaLine: plain text line is a final result', () => {
  assert.deepEqual(parseSherpaLine('打开记事本'), { type: 'result', text: '打开记事本', confidence: 0.9 })
  assert.deepEqual(parseSherpaLine('  小D，看看项目怎么样了  '), { type: 'result', text: '小D，看看项目怎么样了', confidence: 0.9 })
})

test('parseSherpaLine: JSON lines pass through in bridge shape', () => {
  assert.deepEqual(
    parseSherpaLine('{"type":"result","text":"你好","confidence":0.7}'),
    { type: 'result', text: '你好', confidence: 0.7, grammar: '' },
  )
  assert.deepEqual(parseSherpaLine('{"type":"hypothesis","text":"小"}'), { type: 'hypothesis', text: '小' })
})

test('parseSherpaLine: banners, device lists and config dumps are not results', () => {
  assert.deepEqual(parseSherpaLine('Started! Please speak'), { type: 'ready' })
  assert.equal(parseSherpaLine(''), null)
  assert.equal(parseSherpaLine('   '), null)
  assert.equal(parseSherpaLine('0 Background Music (2 in, 0 out)'), null)
  assert.equal(parseSherpaLine('VadModelConfig(silero_vad=SileroVadModelConfig(model="./silero_vad.onnx"))'), null)
  assert.equal(parseSherpaLine('Use default device: MacBook Pro Microphone'), null)
})

test('parseSherpaLine: partial prefix and VAD timestamp format', () => {
  assert.deepEqual(parseSherpaLine('Partial: 小D打'), { type: 'hypothesis', text: '小D打' })
  assert.deepEqual(
    parseSherpaLine('263.390 -- 265.644: 我就下定决心认真读书'),
    { type: 'result', text: '我就下定决心认真读书', confidence: 0.9 },
  )
})

test('buildSherpaCommand: defaults run the venv python on scripts/xiaod-asr.py', () => {
  const paths = {
    venvPython: 'C:/dsh/xiaod-voice/venv/Scripts/python.exe',
    asrScript: 'C:/dsh/plugins/dsh-xiaod/scripts/xiaod-asr.py',
    vadModel: 'C:/dsh/xiaod-voice/models/silero_vad.onnx',
    senseVoiceModel: 'C:/dsh/xiaod-voice/models/sv/model.int8.onnx',
    senseVoiceTokens: 'C:/dsh/xiaod-voice/models/sv/tokens.txt',
  }
  const { command, args } = buildSherpaCommand(paths)
  assert.equal(command, paths.venvPython, 'command is the venv python, not a mic exe')
  assert.equal(args[0], paths.asrScript)
  const at = flag => args[args.indexOf(flag) + 1]
  assert.equal(at('--vad-model'), paths.vadModel)
  assert.equal(at('--sense-voice-model'), paths.senseVoiceModel)
  assert.equal(at('--tokens'), paths.senseVoiceTokens)
  const custom = buildSherpaCommand(paths, { sherpaCommand: 'my-python', sherpaArgs: ['{script}', '--tokens={tokens}', '--vad={vad}'] })
  assert.equal(custom.command, 'my-python')
  assert.deepEqual(custom.args, [paths.asrScript, `--tokens=${paths.senseVoiceTokens}`, `--vad=${paths.vadModel}`])
})

test('parseSherpaLine: sidecar JSON speech/result lines are the primary protocol', () => {
  assert.deepEqual(parseSherpaLine('{"type":"speech"}'), { type: 'speech' })
  assert.deepEqual(
    parseSherpaLine('{"type":"result","text":"开放时间早上9点至下午5点。","confidence":1,"grammar":""}'),
    { type: 'result', text: '开放时间早上9点至下午5点。', confidence: 1, grammar: '' },
  )
  assert.deepEqual(
    parseSherpaLine('{"type":"error","error":"init failed: no model"}'),
    { type: 'error', error: 'init failed: no model' },
  )
})

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.killed = false
  child.kill = () => { child.killed = true }
  return child
}

test('SherpaListener chain: ready -> wake -> command in conversation -> exit closes (shared ConversationCore)', () => {
  const events = []
  const child = fakeChild()
  const listener = new SherpaListener({
    paths: { venvPython: 'python', asrScript: 'xiaod-asr.py', vadModel: 'v', senseVoiceModel: 'm', senseVoiceTokens: 't' },
    spawnFn: () => child,
    onEvent: ev => events.push(ev),
    restartDelayMs: 10,
  })
  listener.start()
  listener.consume('{"type":"ready","recognizer":"sherpa-onnx SenseVoice (python sidecar)"}')
  assert.equal(listener.status().listening, true)
  assert.equal(listener.status().engine, 'sherpa')

  listener.consume('小弟')
  assert.ok(events.some(e => e.type === 'wake'), 'plain-text wake line should wake')
  assert.equal(listener.conversationActive, true)

  listener.consume('打开记事本')
  const cmd = events.find(e => e.type === 'command')
  assert.ok(cmd)
  assert.equal(cmd.text, '打开记事本')
  assert.equal(cmd.conversation, true)

  listener.consume('结束通话')
  assert.equal(listener.conversationActive, false)
  assert.ok(events.some(e => e.type === 'conversation' && e.active === false))

  const before = events.filter(e => e.type === 'command').length
  listener.consume('打开记事本')
  assert.equal(events.filter(e => e.type === 'command').length, before, 'outside the window a bare command is ignored')

  listener.consume('Partial: 小D')
  assert.equal(listener.status().partial, '小D')

  listener.feedText('小D，看看项目怎么样了')
  const cmd2 = events.filter(e => e.type === 'command').pop()
  assert.equal(cmd2.text, '看看项目怎么样了')
  assert.equal(cmd2.wake, true)

  listener.stop()
  assert.equal(child.killed, true)
  assert.equal(listener.status().listening, false)
})

test('SherpaListener chain over sidecar JSON lines: ready -> wake -> command', () => {
  const events = []
  const listener = new SherpaListener({
    paths: { venvPython: 'python', asrScript: 'xiaod-asr.py', vadModel: 'v', senseVoiceModel: 'm', senseVoiceTokens: 't' },
    spawnFn: () => fakeChild(),
    onEvent: ev => events.push(ev),
  })
  listener.start()
  listener.consume('{"type":"ready"}')
  listener.consume('{"type":"result","text":"小D，打开记事本","confidence":1,"grammar":""}')
  const cmd = events.find(e => e.type === 'command')
  assert.ok(cmd, 'JSON result line should flow through ConversationCore')
  assert.equal(cmd.text, '打开记事本')
  listener.stop()
})

test('SherpaListener: noise lines never become commands', () => {
  const events = []
  const listener = new SherpaListener({ paths: {}, spawnFn: () => fakeChild(), onEvent: ev => events.push(ev) })
  listener.consume('VadModelConfig(silero_vad=SileroVadModelConfig(model="./silero_vad.onnx"))')
  listener.consume('1 USB Microphone (1 in, 0 out)')
  listener.consume('')
  assert.equal(events.filter(e => e.type === 'command' || e.type === 'transcript').length, 0)
})
