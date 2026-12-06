// SOP / Skill runtime.
//
// A skill is a directory: SKILL.md (YAML frontmatter + human-readable SOP)
// and an optional steps.js exporting `async run(ctx, inputs)`.
// The runtime loads, matches (trigger phrases + keyword scoring), and runs
// skills behind a safety gate: `mutating` skills need an explicit confirm
// unless the caller already obtained one. No skill is app-specific code —
// app knowledge lives in the SOP text and in learned profiles, not in
// branches in this runtime.
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Parse the small YAML subset used in SKILL.md frontmatter:
 *  scalars, inline [a, b] lists, and block lists ("key:\n  - item"). */
export function parseFrontmatter(md) {
  const text = String(md ?? '')
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta = {}
  let currentKey = null
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item && currentKey) {
      if (!Array.isArray(meta[currentKey])) meta[currentKey] = []
      meta[currentKey].push(item[1].trim().replace(/^["']|["']$/g, ''))
      continue
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (kv) {
      currentKey = kv[1]
      const v = kv[2].trim()
      if (v === '') meta[currentKey] = []
      else if (v.startsWith('[') && v.endsWith(']')) meta[currentKey] = v.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
      else meta[currentKey] = v.replace(/^["']|["']$/g, '')
    }
  }
  return { meta, body: m[2] }
}

export async function loadSkills(dir) {
  const skills = []
  let entries = []
  try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return skills }
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const skillDir = join(dir, e.name)
    let md; try { md = await fs.readFile(join(skillDir, 'SKILL.md'), 'utf8') } catch { continue }
    const { meta, body } = parseFrontmatter(md)
    const skill = {
      id: meta.name || e.name,
      description: meta.description || '',
      triggers: Array.isArray(meta.triggers) ? meta.triggers : [],
      inputs: Array.isArray(meta.inputs) ? meta.inputs : [],
      safety: meta.safety === 'mutating' ? 'mutating' : 'readonly',
      steps: Array.isArray(meta.steps) ? meta.steps : [],
      body, dir: skillDir, run: null,
    }
    try {
      const mod = await import(pathToFileURL(join(skillDir, 'steps.js')).href)
      if (typeof mod.run === 'function') skill.run = mod.run
      if (typeof mod.default === 'function' && !skill.run) skill.run = mod.default
    } catch { /* steps.js is optional; absence means "plan only" */ }
    skills.push(skill)
  }
  return skills.sort((a, b) => a.id.localeCompare(b.id))
}

/** Score skills against an utterance: trigger substring = strong, shared
 *  keyword tokens = weak. Returns [{ skill, score }] sorted desc. */
export function matchSkills(skills, text) {
  const t = String(text ?? '')
  const scored = []
  for (const skill of skills) {
    let score = 0
    for (const trig of skill.triggers) {
      if (trig && t.includes(trig)) score += 10
      else if (trig) {
        // partial credit for token overlap with the trigger phrase
        const tokens = trig.split(/[\s，,、]+/).filter(w => w.length >= 2)
        for (const tok of tokens) if (t.includes(tok)) score += 2
      }
    }
    if (skill.id && t.toLowerCase().includes(skill.id.toLowerCase())) score += 5
    if (score > 0) scored.push({ skill, score })
  }
  return scored.sort((a, b) => b.score - a.score)
}

export class SkillRuntime {
  constructor(skills = []) { this.skills = skills; this.history = [] }
  static async load(dir) { return new SkillRuntime(await loadSkills(dir)) }
  list() { return this.skills.map(s => ({ id: s.id, description: s.description, triggers: s.triggers, inputs: s.inputs, safety: s.safety, hasRunner: typeof s.run === 'function' })) }
  match(text) { return matchSkills(this.skills, text).map(({ skill, score }) => ({ id: skill.id, score })) }
  get(id) { return this.skills.find(s => s.id === id) ?? null }

  async run(id, inputs = {}, ctx = {}, { confirm = false } = {}) {
    const skill = this.get(id)
    if (!skill) return { ok: false, error: `unknown skill: ${id}` }
    if (skill.safety === 'mutating' && confirm !== true) {
      const res = { ok: false, needsConfirm: true, skill: id, message: `「${id}」会改动电脑状态，需要确认后才执行。` }
      this.history.push({ id, inputs, at: new Date().toISOString(), result: 'needs-confirm' })
      return res
    }
    let result
    if (typeof skill.run === 'function') {
      try { result = await skill.run(ctx, inputs) }
      catch (e) { result = { ok: false, error: String(e?.message ?? e) } }
    } else {
      result = { ok: true, planned: true, skill: id, steps: skill.steps, note: '该 skill 暂无 steps.js，按 SKILL.md 的 SOP 概要返回执行计划。' }
    }
    const out = { skill: id, ...(result && typeof result === 'object' ? result : { ok: true, value: result }) }
    if (out.ok === undefined) out.ok = true
    this.history.push({ id, inputs, at: new Date().toISOString(), result: out.ok ? 'ok' : 'failed' })
    return out
  }
}
