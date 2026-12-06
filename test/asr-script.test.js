import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { execFile } from 'node:child_process'

const SCRIPT = new URL('../scripts/xiaod-asr.py', import.meta.url)

test('xiaod-asr.py: bundled sidecar script exists and has the expected shape', async () => {
  const src = await fs.readFile(SCRIPT, 'utf8')
  assert.ok(src.includes('OfflineRecognizer.from_sense_voice'), 'uses SenseVoice via sherpa_onnx')
  assert.ok(src.includes('use_itn=True'), 'ITN enabled for the final transcript')
  assert.ok(src.includes('VoiceActivityDetector'), 'Silero VAD segmentation')
  assert.ok(src.includes('"result"') && src.includes('confidence'), 'emits JSON result lines')
  assert.ok(src.includes('--file'), 'has a --file mode for offline verification')
  // sounddevice must be imported lazily (inside the microphone branch),
  // so --file mode and --help work on machines without PortAudio.
  const topLevel = src.split('def main')[0]
  assert.ok(!/^import sounddevice/m.test(topLevel), 'sounddevice is not imported at module top level')
  assert.ok(!/^import sherpa_onnx/m.test(topLevel), 'sherpa_onnx is not imported at module top level')
})

test('xiaod-asr.py: --help runs with a bare python3 (no sherpa/sounddevice needed)', async (t) => {
  const r = await new Promise(resolve => {
    execFile('python3', [SCRIPT.pathname, '--help'], { timeout: 20000 }, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
  if (r.err && r.err.code === 'ENOENT') { t.skip('python3 not available on this machine'); return }
  assert.equal(r.err, null, r.stderr)
  assert.match(r.stdout, /--vad-model/)
  assert.match(r.stdout, /--sense-voice-model/)
  assert.match(r.stdout, /--file/)
})
