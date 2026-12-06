// HotwordCorrector: ASR engines routinely mangle product / project names.
// A small, configurable correction dictionary fixes the worst offenders
// before the router ever sees the text. Corrections are conservative:
// whole-token / whole-phrase replacements only, never fuzzy rewriting.

export const DEFAULT_HOTWORDS = [
  '小D', 'WorkBuddy', 'Codex', 'DSH', 'DeepSeek Harness', '口袋S',
  '微信', '提示词', '未读消息', '项目状态',
]

// [misheard, correct] pairs. Keys are matched case-insensitively for latin
// text and as substrings for CJK phrases.
export const DEFAULT_CORRECTIONS = [
  ['workbody', 'WorkBuddy'],
  ['work body', 'WorkBuddy'],
  ['workbuddy', 'WorkBuddy'],
  ['沃克巴迪', 'WorkBuddy'],
  ['口袋s', '口袋S'],
  ['口袋 s', '口袋S'],
  ['口袋艾斯', '口袋S'],
  ['扣德克斯', 'Codex'],
  ['code x', 'Codex'],
  ['小弟', '小D'],
  ['小迪', '小D'],
  ['小地', '小D'],
  ['深度求索', 'DeepSeek'],
  ['威信', '微信'],
]

export class HotwordCorrector {
  constructor({ hotwords = [], corrections = [] } = {}) {
    this.hotwords = [...DEFAULT_HOTWORDS, ...hotwords]
    // Longest keys first so phrases win over their substrings.
    this.corrections = [...DEFAULT_CORRECTIONS, ...corrections]
      .map(([from, to]) => ({ from: String(from), to: String(to) }))
      .sort((a, b) => b.from.length - a.from.length)
  }

  correct(text) {
    if (typeof text !== 'string' || text === '') return { text: text ?? '', corrections: [] }
    let out = text
    const applied = []
    for (const { from, to } of this.corrections) {
      if (!from || from === to) continue
      const lower = out.toLowerCase()
      const needle = from.toLowerCase()
      let idx = lower.indexOf(needle)
      if (idx === -1) continue
      let next = ''
      let cursor = 0
      let hit = false
      while (idx !== -1) {
        // Skip spans that are already the correct form.
        if (out.slice(idx, idx + to.length) === to && from.toLowerCase() === to.toLowerCase()) {
          idx = lower.indexOf(needle, idx + needle.length)
          continue
        }
        next += out.slice(cursor, idx) + to
        cursor = idx + needle.length
        hit = true
        idx = lower.indexOf(needle, cursor)
      }
      if (hit) { next += out.slice(cursor); out = next; applied.push({ from, to }) }
    }
    return { text: out, corrections: applied }
  }

  correctText(text) { return this.correct(text).text }
}
