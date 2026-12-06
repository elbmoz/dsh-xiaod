// Minimal tool descriptor helper: keeps registrations plain objects so the
// host (and tests) can inspect them without any framework dependency.
export function defineTool({ name, description, parameters = {}, execute }) {
  if (!name || typeof execute !== 'function') throw new Error('defineTool needs name + execute')
  return { name, description: description ?? '', parameters, execute }
}
