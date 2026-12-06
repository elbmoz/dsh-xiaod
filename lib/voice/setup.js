// VoiceSetup: prepares the sherpa voice engine in $DSH_HOME/xiaod-voice/.
//
// v1.2.0 (revised): the engine is a Python sidecar, NOT a prebuilt
// microphone exe. Verified fact: official sherpa-onnx Windows prebuilt
// packages (checked v1.12.40 / v1.13.8 / v2.0.3) ship no microphone
// executable at all, so the earlier "download runtime tar and spawn the
// mic exe" plan could never become ready on a user machine. Instead:
//
//   1. a Python venv is created in $DSH_HOME/xiaod-voice/venv
//      (requires Python 3.10+ on the machine; if none is found setup
//      fails honestly with pythonMissing=true and the host stays on SAPI)
//   2. `pip install sherpa-onnx sounddevice` runs inside the venv
//      (pip index is configurable; default is the Tsinghua mirror)
//   3. the SenseVoice int8 model package + silero_vad.onnx are downloaded
//      (URLs/sizes verified against the GitHub release listing)
//   4. scripts/xiaod-asr.py (bundled with the plugin) is spawned with the
//      venv python by lib/voice/sherpa.js: Silero VAD -> SenseVoice.
//
// Downloads are streamed to <name>.part and renamed when complete, so an
// interrupted download never looks installed. check() never touches the
// network or spawns processes; verify() is the real import probe.
import { createWriteStream, promises as fs } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'

export const SENSE_VOICE_DIR_NAME = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'
export const DEFAULT_PIP_INDEX = 'https://pypi.tuna.tsinghua.edu.cn/simple'
export const ASR_SCRIPT_REL = 'scripts/xiaod-asr.py'

const GH = 'https://github.com/k2-fsa/sherpa-onnx/releases/download'

/** Download manifest (models only). Sizes are exact asset sizes. */
export const VOICE_FILES = [
  {
    id: 'sense-voice',
    fileName: `${SENSE_VOICE_DIR_NAME}.tar.bz2`,
    url: `${GH}/asr-models/${SENSE_VOICE_DIR_NAME}.tar.bz2`,
    size: 163002883,
    archive: true,
    dest: 'models',
    produces: [
      `models/${SENSE_VOICE_DIR_NAME}/model.int8.onnx`,
      `models/${SENSE_VOICE_DIR_NAME}/tokens.txt`,
    ],
  },
  {
    id: 'silero-vad',
    fileName: 'silero_vad.onnx',
    url: `${GH}/asr-models/silero_vad.onnx`,
    size: 643854,
    archive: false,
    dest: 'models',
    produces: ['models/silero_vad.onnx'],
  },
]

export const TOTAL_DOWNLOAD_BYTES = VOICE_FILES.reduce((n, f) => n + f.size, 0)

/** The default sidecar script bundled with this plugin. */
export function defaultAsrScriptPath() {
  return fileURLToPath(new URL(`../../${ASR_SCRIPT_REL}`, import.meta.url))
}

/** Apply the mirror prefix: downloadBase replaces the https://github.com origin. */
export function resolveDownloadUrl(url, downloadBase = '') {
  const base = String(downloadBase ?? '').replace(/\/+$/, '')
  if (!base) return url
  return url.startsWith('https://github.com') ? base + url.slice('https://github.com'.length) : url
}

/** Python candidates to probe, in order. `py -3` is the Windows launcher. */
export function pythonCandidates(platform = process.platform) {
  if (platform === 'win32') {
    return [
      { command: 'python', argsPrefix: [] },
      { command: 'py', argsPrefix: ['-3'] },
      { command: 'python3', argsPrefix: [] },
    ]
  }
  return [
    { command: 'python3', argsPrefix: [] },
    { command: 'python', argsPrefix: [] },
  ]
}

/** Parse "Python 3.11.9" style output -> {major, minor} or null. */
export function parsePythonVersion(text) {
  const m = /Python\s+(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text ?? ''))
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0) }
}

export function versionAtLeast(v, major, minor) {
  if (!v) return false
  return v.major > major || (v.major === major && v.minor >= minor)
}

async function exists(p) {
  try { await fs.access(p); return true } catch { return false }
}

/** Default command runner: resolves {code, stdout, stderr}, never rejects on non-zero. */
function defaultRun(file, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => { try { child.kill() } catch { /* gone */ } }, timeoutMs)
    child.stdout?.on?.('data', c => { stdout += c })
    child.stderr?.on?.('data', c => { stderr += c })
    child.on?.('error', err => { clearTimeout(timer); reject(err) })
    child.on?.('close', code => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }) })
  })
}

/** Default extractor: system tar (Windows tar.exe / bsdtar handles .tar.bz2). */
function defaultExtract(archive, destDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xjf', archive, '-C', destDir], { windowsHide: true })
    let stderr = ''
    child.stderr?.on?.('data', c => { stderr += c })
    child.on?.('error', reject)
    child.on?.('close', code => {
      if (code === 0) resolve()
      else reject(new Error(`tar 解压失败（code ${code}）：${stderr.trim().slice(-300)}`))
    })
  })
}

class TransformStreamCounter {
  constructor(fn) {
    this.stream = new Transform({
      transform(chunk, _enc, cb) { fn(chunk.length); cb(null, chunk) },
    })
  }
}

/** Default downloader: streaming fetch -> .part file with progress callbacks. */
async function defaultDownload(url, partFile, { fetchImpl, onProgress }) {
  const res = await fetchImpl(url)
  if (!res?.ok) throw new Error(`下载失败 HTTP ${res?.status ?? '?'}：${url}`)
  const total = Number(res.headers?.get?.('content-length') ?? 0) || 0
  let received = 0
  const counter = new TransformStreamCounter(n => { received += n; onProgress?.(received, total) })
  const body = res.body
  if (!body) throw new Error(`下载无响应体：${url}`)
  const nodeStream = typeof body.getReader === 'function' ? Readable.fromWeb(body) : body
  await pipeline(nodeStream, counter.stream, createWriteStream(partFile))
  return received
}

export class VoiceSetup {
  /**
   * @param {object} opts
   * @param {string} opts.baseDir install root ($DSH_HOME/xiaod-voice)
   * @param {string} [opts.downloadBase] mirror origin replacing https://github.com
   * @param {string} [opts.pipIndex] pip index URL (default Tsinghua mirror)
   * @param {string} [opts.asrScript] path to xiaod-asr.py (default: bundled)
   * @param {string} [opts.platform] defaults to process.platform
   * @param {Function} [opts.fetchImpl] defaults to global fetch
   * @param {Function} [opts.downloadImpl] (url, partFile, {onProgress}) => Promise<bytes> (tests)
   * @param {Function} [opts.extractImpl] (archive, destDir) => Promise<void> (tests)
   * @param {Function} [opts.runImpl] (file, args, opts) => Promise<{code,stdout,stderr}> (tests)
   * @param {Function} [opts.onProgress] ({file, received, total, overallReceived, overallTotal})
   */
  constructor({
    baseDir, downloadBase = '', pipIndex = DEFAULT_PIP_INDEX, asrScript = '',
    platform = process.platform, fetchImpl = globalThis.fetch,
    downloadImpl = null, extractImpl = null, runImpl = null, onProgress = null,
  } = {}) {
    if (!baseDir) throw new Error('VoiceSetup: baseDir is required')
    this.baseDir = baseDir
    this.downloadBase = downloadBase ?? ''
    this.pipIndex = pipIndex || DEFAULT_PIP_INDEX
    this.asrScript = asrScript || defaultAsrScriptPath()
    this.platform = platform
    this.fetchImpl = fetchImpl
    this.downloadImpl = downloadImpl
    this.extractImpl = extractImpl ?? defaultExtract
    this.runImpl = runImpl ?? defaultRun
    this.onProgress = onProgress
    this.state = 'missing' // missing | downloading | ready | failed
    this.error = ''
    this.progress = null
    this.pythonMissing = false
    this.python = null // { command, argsPrefix, version } once detected
    this._ensurePromise = null
  }

  get modelsDir() { return join(this.baseDir, 'models') }
  get downloadsDir() { return join(this.baseDir, 'downloads') }
  get venvDir() { return join(this.baseDir, 'venv') }
  get setupJsonPath() { return join(this.baseDir, 'setup.json') }

  get venvPython() {
    return this.platform === 'win32'
      ? join(this.venvDir, 'Scripts', 'python.exe')
      : join(this.venvDir, 'bin', 'python')
  }

  /** Absolute paths the sherpa listener needs. */
  paths() {
    return {
      venvDir: this.venvDir,
      venvPython: this.venvPython,
      python: this.venvPython, // buildSherpaCommand reads this
      asrScript: this.asrScript,
      script: this.asrScript,
      vadModel: join(this.modelsDir, 'silero_vad.onnx'),
      senseVoiceModel: join(this.modelsDir, SENSE_VOICE_DIR_NAME, 'model.int8.onnx'),
      senseVoiceTokens: join(this.modelsDir, SENSE_VOICE_DIR_NAME, 'tokens.txt'),
    }
  }

  /** Disk-only completeness check. Never touches the network or spawns. */
  async check() {
    const present = {}
    const missing = []
    for (const f of VOICE_FILES) {
      for (const rel of f.produces) {
        const ok = await exists(join(this.baseDir, rel))
        present[rel] = ok
        if (!ok) missing.push(rel)
      }
    }
    const venvFound = await exists(this.venvPython)
    const asrScriptFound = await exists(this.asrScript)
    let recorded = null
    try { recorded = JSON.parse(await fs.readFile(this.setupJsonPath, 'utf8')) } catch { /* not installed via setup */ }
    const modelsComplete = missing.length === 0
    return {
      complete: modelsComplete && venvFound && asrScriptFound,
      modelsComplete,
      present,
      missing,
      venvFound,
      venvPython: this.venvPython,
      asrScript: this.asrScript,
      asrScriptFound,
      sidecarReady: modelsComplete && venvFound && asrScriptFound,
      pythonMissing: recorded?.pythonMissing === true,
      python: recorded?.python ?? null,
      pip: recorded?.pip ?? null,
      version: recorded?.version ?? null,
    }
  }

  async status() {
    const check = await this.check()
    if (this.state !== 'downloading' && this.state !== 'failed') {
      this.state = check.sidecarReady ? 'ready' : 'missing'
    }
    return {
      state: this.state,
      error: this.error || '',
      progress: this.progress,
      complete: check.complete,
      modelsComplete: check.modelsComplete,
      missing: check.missing,
      sidecarReady: check.sidecarReady,
      venvFound: check.venvFound,
      pythonMissing: this.pythonMissing || check.pythonMissing,
      python: this.python ?? check.python,
      pipIndex: this.pipIndex,
      totalBytes: TOTAL_DOWNLOAD_BYTES,
    }
  }

  /** Probe candidate pythons; returns the first >= 3.10 or null. */
  async detectPython() {
    for (const cand of pythonCandidates(this.platform)) {
      try {
        const r = await this.runImpl(cand.command, [...cand.argsPrefix, '--version'], { timeoutMs: 15000 })
        const version = parsePythonVersion(`${r.stdout ?? ''} ${r.stderr ?? ''}`)
        if (r.code === 0 && versionAtLeast(version, 3, 10)) {
          this.python = { command: cand.command, argsPrefix: cand.argsPrefix, version }
          return this.python
        }
      } catch { /* candidate not installed; try the next one */ }
    }
    this.python = null
    return null
  }

  /**
   * Real import probe inside the venv:
   * `venvPython -c "import sherpa_onnx, sounddevice"`.
   * @returns {Promise<{ok:boolean, versions?:object, error?:string}>}
   */
  async verify() {
    const code = [
      'import importlib.metadata as m',
      'import sherpa_onnx, sounddevice',
      'print(m.version("sherpa-onnx"))',
      'print(m.version("sounddevice"))',
    ].join('\n')
    try {
      const r = await this.runImpl(this.venvPython, ['-c', code], { timeoutMs: 60000 })
      if (r.code !== 0) {
        return { ok: false, error: (r.stderr || r.stdout || `exit ${r.code}`).trim().slice(-400) }
      }
      const [sherpaOnnx = '', sounddevice = ''] = String(r.stdout).trim().split(/\r?\n/)
      return { ok: true, versions: { sherpaOnnx: sherpaOnnx.trim(), sounddevice: sounddevice.trim() } }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }

  /**
   * Make sure the sidecar is installed: models downloaded, venv created,
   * pip packages installed and import-verified. Downloads only what is
   * missing. Safe to call repeatedly / concurrently.
   * @returns {Promise<{ok:boolean, state:string, error?:string, pythonMissing?:boolean, check:object}>}
   */
  ensure() {
    if (this._ensurePromise) return this._ensurePromise
    this._ensurePromise = this.#ensure().finally(() => { this._ensurePromise = null })
    return this._ensurePromise
  }

  async #ensure() {
    this.state = 'downloading'
    this.error = ''
    this.pythonMissing = false
    try {
      // 1) Python first: without it nothing else matters, fail fast+honest.
      const py = await this.detectPython()
      if (!py) {
        this.pythonMissing = true
        this.state = 'failed'
        this.error = '未找到 Python 3.10+：sherpa 语音引擎需要先安装 Python（python.org 或 Microsoft Store），当前继续使用 SAPI'
        await this.#recordManifest({ pythonMissing: true })
        return { ok: false, state: this.state, error: this.error, pythonMissing: true, check: await this.check() }
      }

      // 2) Models (download only what is missing).
      await fs.mkdir(this.downloadsDir, { recursive: true })
      await fs.mkdir(this.modelsDir, { recursive: true })
      const before = await this.check()
      let overallReceived = 0
      for (const f of VOICE_FILES) {
        const fileDone = f.produces.every(rel => before.present[rel])
        if (fileDone) { overallReceived += f.size; continue }
        const url = resolveDownloadUrl(f.url, this.downloadBase)
        const partFile = join(this.downloadsDir, `${f.fileName}.part`)
        const archiveFile = join(this.downloadsDir, f.fileName)
        const emit = (received, total) => {
          this.progress = {
            file: f.id,
            received,
            total: total || f.size,
            overallReceived: overallReceived + received,
            overallTotal: TOTAL_DOWNLOAD_BYTES,
          }
          this.onProgress?.({ ...this.progress })
        }
        emit(0, f.size)
        if (this.downloadImpl) {
          await this.downloadImpl(url, partFile, { onProgress: emit })
        } else {
          if (typeof this.fetchImpl !== 'function') throw new Error('没有可用的 fetch，无法下载 sherpa 模型')
          await defaultDownload(url, partFile, { fetchImpl: this.fetchImpl, onProgress: emit })
        }
        await fs.rename(partFile, archiveFile)
        overallReceived += f.size
        if (f.archive) {
          await this.extractImpl(archiveFile, join(this.baseDir, f.dest))
          await fs.rm(archiveFile, { force: true }).catch(() => {})
        } else {
          await fs.rename(archiveFile, join(this.baseDir, f.dest, f.fileName))
        }
        emit(f.size, f.size)
      }

      // 3) venv + pip packages (skip install when the import probe passes).
      let verify = await this.verify()
      if (!verify.ok) {
        if (!(await exists(this.venvPython))) {
          const mk = await this.runImpl(py.command, [...py.argsPrefix, '-m', 'venv', this.venvDir], { timeoutMs: 300000 })
          if (mk.code !== 0) throw new Error(`创建 venv 失败：${(mk.stderr || mk.stdout || '').trim().slice(-300)}`)
        }
        const pip = await this.runImpl(
          this.venvPython,
          ['-m', 'pip', 'install', '--disable-pip-version-check', '-i', this.pipIndex, 'sherpa-onnx', 'sounddevice'],
          { timeoutMs: 900000 },
        )
        if (pip.code !== 0) throw new Error(`pip install 失败（index ${this.pipIndex}）：${(pip.stderr || pip.stdout || '').trim().slice(-300)}`)
        verify = await this.verify()
        if (!verify.ok) throw new Error(`pip 装完但导入探测失败：${verify.error ?? 'unknown'}`)
      }

      // 4) Final disk check + manifest.
      const after = await this.check()
      if (!after.modelsComplete) throw new Error(`解压后模型不齐全，缺少：${after.missing.join(', ')}`)
      if (!after.asrScriptFound) throw new Error(`插件缺少 sidecar 脚本：${this.asrScript}`)
      await this.#recordManifest({
        pythonMissing: false,
        python: { command: py.command, argsPrefix: py.argsPrefix, version: `${py.version.major}.${py.version.minor}.${py.version.patch}` },
        pip: { index: this.pipIndex, packages: verify.versions ?? null },
      })
      this.state = 'ready'
      this.progress = null
      return { ok: true, state: this.state, check: await this.check() }
    } catch (e) {
      this.state = 'failed'
      this.error = String(e?.message ?? e)
      return { ok: false, state: this.state, error: this.error, pythonMissing: this.pythonMissing, check: await this.check() }
    }
  }

  async #recordManifest(extra) {
    const manifest = {
      version: '1.2.0',
      installedAt: new Date().toISOString(),
      files: VOICE_FILES.map(f => ({ id: f.id, fileName: f.fileName, size: f.size, url: f.url, produces: f.produces })),
      venv: this.venvDir,
      venvPython: this.venvPython,
      asrScript: this.asrScript,
      ...extra,
    }
    try {
      await fs.mkdir(this.baseDir, { recursive: true })
      await fs.writeFile(this.setupJsonPath, JSON.stringify(manifest, null, 2), 'utf8')
    } catch { /* manifest is bookkeeping; never fail setup over it */ }
    return manifest
  }
}
