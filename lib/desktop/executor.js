// Executor: the closed loop that makes desktop actions reliable.
//   observe -> act -> verify -> (retry | fallback) -> next step
// Every attempt is written to a step log, and an AbortSignal (e.g. a voice
// barge-in) stops the plan between steps.
export class DesktopExecutor {
  /**
   * @param {{snapshot:Function, act:Function}} desktop
   *   act(action, args) -> result object with .ok
   */
  constructor(desktop) { this.desktop = desktop; this.log = [] }

  async #observe() {
    try { return await this.desktop.snapshot() } catch { return null }
  }

  /**
   * Run a plan: [{ action, args, verify?, retries?, fallback? }]
   * verify(snapshotAfter, result) -> bool; fallback is an alternative step.
   */
  async run(plan, { signal = null, onStep = () => {} } = {}) {
    this.log = []
    const results = []
    for (let i = 0; i < plan.length; i++) {
      if (signal?.aborted) { results.push({ step: i, ok: false, aborted: true }); break }
      const step = plan[i]
      const entry = { step: i, action: step.action, attempts: 0, ok: false, usedFallback: false, error: '' }
      const maxAttempts = 1 + (step.retries ?? 1)
      let done = false
      for (let attempt = 0; attempt < maxAttempts && !done; attempt++) {
        entry.attempts++
        await this.#observe()
        let result
        try { result = await this.desktop.act(step.action, step.args ?? {}) }
        catch (e) { result = { ok: false, error: String(e?.message ?? e) } }
        entry.result = result
        if (result?.ok) {
          if (typeof step.verify === 'function') {
            const snap = await this.#observe()
            let verified = false
            try { verified = await step.verify(snap, result) } catch { verified = false }
            entry.verified = verified
            done = verified
            if (!verified) entry.error = 'verify failed'
          } else done = true
        } else entry.error = result?.error ?? 'action failed'
        // One fallback attempt with a different strategy before giving up.
        if (!done && attempt === maxAttempts - 1 && step.fallback) {
          entry.usedFallback = true
          try {
            const fb = await this.desktop.act(step.fallback.action, step.fallback.args ?? {})
            entry.fallbackResult = fb
            if (fb?.ok) {
              if (typeof step.verify === 'function') {
                const snap = await this.#observe()
                done = !!(await step.verify(snap, fb).catch(() => false))
                entry.verified = done
              } else done = true
            }
          } catch (e) { entry.error = String(e?.message ?? e) }
        }
      }
      entry.ok = done
      this.log.push(entry); results.push(entry)
      onStep(entry)
      if (!done) return { ok: false, log: this.log, results, failedStep: i }
    }
    return { ok: results.every(r => r.ok), log: this.log, results }
  }
}

/** Adapter: build an executor-ready desktop facade from DesktopActions. */
export function actionsFacade(actions, snapshotFn) {
  return {
    snapshot: snapshotFn,
    async act(action, args) {
      switch (action) {
        case 'open': return actions.open(args.target, args)
        case 'focus': return actions.focus(args.window)
        case 'click': return actions.click(args)
        case 'set_text': return actions.setText(args)
        case 'keys': return actions.keys(args)
        case 'paste': return actions.paste(args)
        case 'tree': return actions.tree(args)
        default: return { ok: false, error: `unknown action: ${action}` }
      }
    },
  }
}
