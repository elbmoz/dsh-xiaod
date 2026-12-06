import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  VoiceSetup, VOICE_FILES, TOTAL_DOWNLOAD_BYTES, resolveDownloadUrl,
  SENSE_VOICE_DIR_NAME, DEFAULT_PIP_INDEX, pythonCandidates,
  parsePythonVersion, versionAtLeast,
} from '../lib/voice/setup.js'

/**
 * Fake command runner driving the whole ensure() flow on any platform:
 * - `--version`        -> Python 3.11.9
 * - `-m venv <dir>`    -> creates <dir>/bin/python (or Scripts/python.exe)
 * - `-c <probe>`       -> fails until the venv python file exists, then
 *                         prints package versions
 * - `pip install ...`  -> records args, succeeds
 */
function fakeRun({ venvPlatform = 'linux', pipCalls = [] } = {}) {
  return async (file, args) => {
    if (args.includes('--version')) return { code: 0, stdout: 'Python 3.11.9', stderr: '' }
    const venvIdx = args.findIndex((a, i) => a === '-m' && args[i + 1] === 'venv')
    if (venvIdx >= 0) {
      const venvDir = args[venvIdx + 2]
      const py = venvPlatform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python')
      await fs.mkdir(dirname(py), { recursive: true })
      await fs.writeFile(py, 'fake-python')
      return { code: 0, stdout: '', stderr: '' }
    }
    if (args.includes('pip')) { pipCalls.push(args); return { code: 0, stdout: 'ok', stderr: '' } }
    if (args.includes('-c')) {
      if (!existsSync(file)) return { code: 1, stdout: '', stderr: 'no venv python' }
      return { code: 0, stdout: '2.0.3\n0.5.6\n', stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
}

async function tempSetup(overrides = {}) {
  const baseDir = await fs.mkdtemp(join(tmpdir(), 'xiaod-setup-'))
  const progressEvents = []
  const pipCalls = []
  const setup = new VoiceSetup({
    baseDir,
    platform: 'linux',
    onProgress: p => progressEvents.push(p),
    downloadImpl: async (url, partFile, { onProgress }) => {
      await fs.mkdir(dirname(partFile), { recursive: true })
      await fs.writeFile(partFile, `fake:${url}`)
      onProgress(50, 100)
      onProgress(100, 100)
    },
    extractImpl: async (_archive, destDir) => {
      for (const f of VOICE_FILES.filter(x => x.archive)) {
        if (join(baseDir, f.dest) !== destDir) continue
        for (const rel of f.produces) {
          const target = join(baseDir, rel)
          await fs.mkdir(dirname(target), { recursive: true })
          await fs.writeFile(target, 'x')
        }
      }
    },
    runImpl: fakeRun({ pipCalls }),
    ...overrides,
  })
  return { setup, baseDir, progressEvents, pipCalls }
}

test('manifest: models only (no runtime tar), verified URLs and exact sizes', () => {
  assert.equal(VOICE_FILES.length, 2)
  assert.equal(VOICE_FILES.find(f => f.id === 'runtime'), undefined, 'the useless runtime tar must not be downloaded')
  for (const f of VOICE_FILES) assert.ok(f.url.startsWith('https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/'), f.url)
  const sv = VOICE_FILES.find(f => f.id === 'sense-voice')
  assert.equal(sv.size, 163002883)
  assert.deepEqual(sv.produces, [
    `models/${SENSE_VOICE_DIR_NAME}/model.int8.onnx`,
    `models/${SENSE_VOICE_DIR_NAME}/tokens.txt`,
  ])
  const vad = VOICE_FILES.find(f => f.id === 'silero-vad')
  assert.equal(vad.size, 643854)
  assert.equal(TOTAL_DOWNLOAD_BYTES, 163002883 + 643854)
})

test('resolveDownloadUrl: mirror prefix replaces the github origin only', () => {
  const url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx'
  assert.equal(resolveDownloadUrl(url, ''), url)
  assert.equal(resolveDownloadUrl(url, 'https://mirror.example.com/'), 'https://mirror.example.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx')
  assert.equal(resolveDownloadUrl('https://other.example.com/x', 'https://mirror.example.com'), 'https://other.example.com/x')
})

test('python helpers: candidates, version parsing, >= 3.10 gate, default pip index', () => {
  const win = pythonCandidates('win32')
  assert.equal(win[0].command, 'python')
  assert.ok(win.some(c => c.command === 'py' && c.argsPrefix.includes('-3')), 'Windows launcher py -3 is probed')
  assert.deepEqual(parsePythonVersion('Python 3.11.9'), { major: 3, minor: 11, patch: 9 })
  assert.equal(parsePythonVersion('no python here'), null)
  assert.equal(versionAtLeast({ major: 3, minor: 10, patch: 0 }, 3, 10), true)
  assert.equal(versionAtLeast({ major: 3, minor: 9, patch: 7 }, 3, 10), false)
  assert.equal(DEFAULT_PIP_INDEX, 'https://pypi.tuna.tsinghua.edu.cn/simple')
})

test('check(): empty dir -> nothing ready, sidecarReady false', async () => {
  const { setup } = await tempSetup()
  const c = await setup.check()
  assert.equal(c.complete, false)
  assert.equal(c.modelsComplete, false)
  assert.equal(c.sidecarReady, false)
  assert.equal(c.venvFound, false)
  assert.ok(c.missing.length >= 3)
  const st = await setup.status()
  assert.equal(st.state, 'missing')
  assert.equal(st.sidecarReady, false)
})

test('ensure(): python -> models -> venv -> pip -> verify -> ready, setup.json records it all', async () => {
  const { setup, baseDir, progressEvents, pipCalls } = await tempSetup()
  const r = await setup.ensure()
  assert.equal(r.ok, true, r.error ?? '')
  assert.equal(setup.state, 'ready')
  assert.ok(progressEvents.some(e => e.file === 'sense-voice'), 'download progress fired')
  assert.equal(pipCalls.length, 1, 'pip install ran exactly once')
  assert.ok(pipCalls[0].includes('sherpa-onnx') && pipCalls[0].includes('sounddevice'))
  const idx = pipCalls[0].indexOf('-i')
  assert.equal(pipCalls[0][idx + 1], DEFAULT_PIP_INDEX, 'default pip index is the Tsinghua mirror')
  const c = await setup.check()
  assert.equal(c.complete, true)
  assert.equal(c.sidecarReady, true)
  const manifest = JSON.parse(await fs.readFile(join(baseDir, 'setup.json'), 'utf8'))
  assert.equal(manifest.version, '1.2.0')
  assert.equal(manifest.pythonMissing, false)
  assert.equal(manifest.python.version, '3.11.9')
  assert.equal(manifest.pip.packages.sherpaOnnx, '2.0.3')
  assert.equal(manifest.pip.packages.sounddevice, '0.5.6')
  assert.ok(manifest.venvPython.endsWith('python') || manifest.venvPython.endsWith('python.exe'))
  // Second ensure() is a no-op success (verify passes, nothing reinstalled).
  const r2 = await setup.ensure()
  assert.equal(r2.ok, true)
  assert.equal(pipCalls.length, 1)
})

test('ensure(): custom pipIndex is used for pip install', async () => {
  const { setup, pipCalls } = await tempSetup({ pipIndex: 'https://pypi.org/simple' })
  const r = await setup.ensure()
  assert.equal(r.ok, true, r.error ?? '')
  const idx = pipCalls[0].indexOf('-i')
  assert.equal(pipCalls[0][idx + 1], 'https://pypi.org/simple')
})

test('ensure(): no Python 3.10+ -> failed with pythonMissing, honest reason, no fake ready', async () => {
  const { setup } = await tempSetup({
    runImpl: async () => ({ code: 1, stdout: '', stderr: 'not found' }),
  })
  const r = await setup.ensure()
  assert.equal(r.ok, false)
  assert.equal(r.state, 'failed')
  assert.equal(r.pythonMissing, true)
  assert.match(r.error, /Python 3\.10/)
  const st = await setup.status()
  assert.equal(st.state, 'failed')
  assert.equal(st.pythonMissing, true)
  assert.equal(st.sidecarReady, false)
})

test('ensure(): model download failure -> failed state with the error, not ready', async () => {
  const { setup } = await tempSetup({
    downloadImpl: async () => { throw new Error('network down') },
  })
  const r = await setup.ensure()
  assert.equal(r.ok, false)
  assert.equal(r.state, 'failed')
  assert.match(r.error, /network down/)
  assert.equal(r.pythonMissing, false)
})

test('verify(): runs the import probe inside the venv', async () => {
  const { setup, baseDir } = await tempSetup()
  // No venv yet: the fake probe fails because the venv python is absent.
  const bad = await setup.verify()
  assert.equal(bad.ok, false)
  const py = join(baseDir, 'venv', 'bin', 'python')
  await fs.mkdir(dirname(py), { recursive: true })
  await fs.writeFile(py, 'fake')
  const good = await setup.verify()
  assert.equal(good.ok, true)
  assert.deepEqual(good.versions, { sherpaOnnx: '2.0.3', sounddevice: '0.5.6' })
})
