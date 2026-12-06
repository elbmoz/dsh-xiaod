// SentenceSegmenter: turns a stream of LLM text chunks into complete
// sentences as early as possible, so TTS can start on sentence 1 while the
// model is still generating sentence 3.
const ENDERS = new Set(['。', '！', '？', '!', '?', '；', ';', '\n'])
const CLOSERS = new Set(['”', '"', '’', "'", '）', ')', '】', ']'])

export function isSentenceEnd(ch) { return ENDERS.has(ch) }

export class SentenceSegmenter {
  constructor({ minLength = 2, maxLength = 120 } = {}) {
    this.buffer = ''
    this.minLength = minLength
    this.maxLength = maxLength
  }

  /** Feed one chunk; returns an array of newly completed sentences. */
  push(chunk) {
    if (typeof chunk !== 'string' || chunk === '') return []
    this.buffer += chunk
    const out = []
    let start = 0
    for (let i = 0; i < this.buffer.length; i++) {
      const ch = this.buffer[i]
      const atEnder = ENDERS.has(ch)
      const hardCut = i - start + 1 >= this.maxLength && (ch === '，' || ch === ',' || ch === ' ')
      if (!atEnder && !hardCut) continue
      let end = i + 1
      // absorb trailing closing quotes/brackets into the same sentence
      while (end < this.buffer.length && CLOSERS.has(this.buffer[end])) end++
      const sentence = this.buffer.slice(start, end).trim()
      if (sentence.length >= this.minLength || atEnder) {
        if (sentence) out.push(sentence)
        start = end
        i = end - 1
      }
    }
    this.buffer = this.buffer.slice(start)
    return out
  }

  /** Return whatever partial sentence remains (call at stream end). */
  flush() {
    const rest = this.buffer.trim()
    this.buffer = ''
    return rest ? [rest] : []
  }

  reset() { this.buffer = '' }
  get pending() { return this.buffer }
}

/** Convenience: split a whole string into sentences in one pass. */
export function splitSentences(text) {
  const seg = new SentenceSegmenter()
  return [...seg.push(String(text ?? '')), ...seg.flush()]
}
