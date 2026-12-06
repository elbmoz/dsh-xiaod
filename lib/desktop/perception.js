// Perception: one unified snapshot of the desktop, whatever the source.
//   { at, platform, available, foreground, windows[], note }
// UIA trees and screenshots are fetched on demand (they are expensive), not
// baked into every snapshot.
export function emptySnapshot(note = '') {
  return { at: new Date().toISOString(), platform: process.platform, available: false, foreground: null, windows: [], note }
}

export async function getSnapshot(bridge, { filter = '' } = {}) {
  if (!bridge) return emptySnapshot('no bridge')
  const r = await bridge.call('windows', { filter })
  if (!r?.ok) return { ...emptySnapshot(r?.error ?? 'bridge unavailable'), available: r?.available === true }
  const windows = Array.isArray(r.windows) ? r.windows : []
  return {
    at: new Date().toISOString(), platform: process.platform, available: true,
    foreground: windows[0] ?? null, windows, note: '',
  }
}

export async function getUiTree(bridge, { window, limit = 30 } = {}) {
  if (!bridge) return { ok: false, available: false, elements: [], error: 'no bridge' }
  const r = await bridge.call('uia', { window: window ?? '', action: 'tree', limit })
  return { ok: r?.ok === true, available: r?.available === true, window: r?.window ?? window ?? '', elements: Array.isArray(r?.elements) ? r.elements : [], error: r?.error }
}

/** Screenshot is a placeholder interface: a real capture backend plugs in
 *  here on Windows; elsewhere it reports unavailable instead of faking data. */
export async function captureScreenshot(bridge, _opts = {}) {
  if (!bridge || bridge.isAvailable !== true) return { ok: false, available: false, error: 'screenshot backend unavailable on this platform' }
  const r = await bridge.call('screenshot', {})
  return r?.ok ? { ok: true, available: true, path: r.path ?? '', dataUrl: r.dataUrl ?? '' } : { ok: false, available: r?.available === true, error: r?.error ?? 'capture failed' }
}
