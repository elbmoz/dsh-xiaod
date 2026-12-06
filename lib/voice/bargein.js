// BargeInController: explicit dialogue state machine.
//
// States: idle -> listening -> thinking -> speaking -> (barge-in|yield) ->
// listening ... plus endConversation() back to idle.
//
// Rules that make it feel like a real call instead of Siri:
//  - Backchannels (嗯 / 对 / 好 / 是的 ...) while speaking only YIELD:
//    playback pauses briefly and resumes; the running turn is NOT cancelled.
//  - Any substantive speech while speaking is a BARGE-IN: playback stops,
//    the synthesis queue epoch is bumped (queued audio is void), and the
//    caller is told to cancel the running turn.
//  - Low-confidence blips while speaking are treated as likely echo and
//    ignored.
export const BACKCHANNELS = ['嗯', '嗯嗯', '对', '对对', '好', '好的', '是', '是的', '行', '可以', '哦', '噢', '啊']

export function isBackchannel(text) {
  const t = String(text ?? '').replace(/[\s，。！？、,.!?]/g, '')
  return BACKCHANNELS.includes(t)
}

export class BargeInController {
  constructor({ minConfidence = 0.45, yieldMs = 1500, now = () => Date.now() } = {}) {
    this.state = 'idle'
    this.epoch = 0
    this.minConfidence = minConfidence
    this.yieldMs = yieldMs
    this.yieldUntil = 0
    this.now = now
    this.history = []
  }

  #set(state, reason = '') {
    this.state = state
    this.history.push({ state, reason, at: this.now() })
    if (this.history.length > 50) this.history.shift()
  }

  startListening() { this.#set('listening') }
  startThinking() { if (this.state !== 'idle') this.#set('thinking') }
  startSpeaking() { this.#set('speaking') }
  finishSpeaking() { if (this.state === 'speaking') this.#set('listening', 'turn done') }
  endConversation() { this.#set('idle', 'ended'); this.yieldUntil = 0 }

  get yielding() { return this.now() < this.yieldUntil }

  /**
   * Decide what a fresh user utterance means right now.
   * @returns {{action:'barge-in'|'yield'|'command'|'ignore', epoch:number, reason:string}}
   */
  onUserSpeech(text, { confidence = 1 } = {}) {
    const clean = String(text ?? '').trim()
    if (!clean) return { action: 'ignore', epoch: this.epoch, reason: 'empty' }
    if (this.state === 'speaking') {
      if (isBackchannel(clean)) {
        this.yieldUntil = this.now() + this.yieldMs
        return { action: 'yield', epoch: this.epoch, reason: 'backchannel' }
      }
      if (confidence < this.minConfidence) {
        return { action: 'ignore', epoch: this.epoch, reason: 'low confidence (likely echo)' }
      }
      this.epoch += 1
      this.#set('listening', 'barge-in')
      return { action: 'barge-in', epoch: this.epoch, reason: 'user interrupted' }
    }
    if (this.state === 'thinking') {
      if (isBackchannel(clean)) return { action: 'ignore', epoch: this.epoch, reason: 'backchannel while thinking' }
      this.epoch += 1
      this.#set('listening', 'interrupt while thinking')
      return { action: 'barge-in', epoch: this.epoch, reason: 'user interrupted thinking' }
    }
    return { action: 'command', epoch: this.epoch, reason: 'normal turn' }
  }
}
