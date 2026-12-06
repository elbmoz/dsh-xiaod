import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'

// Guard rail (regression, hit twice): cordis.patch.yml MUST be a
// top-level YAML array of loader patch entries:
//   - insert:
//       - id: xiaod
//         name: dsh-xiaod
//         config: { ... }
// Writing it as a `plugins:` mapping makes the DSH loader reject the
// bundle outright ("must be a top-level YAML array of loader patch
// entries"). This test fails the build if the format ever regresses.
test('cordis.patch.yml: top-level YAML array dialect, never a plugins: mapping', async () => {
  const raw = await fs.readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const lines = raw.split(/\r?\n/)
  const meaningful = lines.filter(l => {
    const t = l.trim()
    return t !== '' && !t.startsWith('#')
  })
  assert.ok(meaningful.length > 0, 'patch file is not empty')
  assert.equal(meaningful[0].trimStart().charAt(0), '-', 'first non-comment character must be "-" (top-level array)')
  assert.ok(meaningful[0].includes('- insert:'), 'first entry is the insert patch')
  for (const line of lines) {
    assert.ok(!/^plugins:/.test(line), `line must not start with plugins:: ${line}`)
  }
  assert.ok(raw.includes('id: xiaod'), 'patch still targets the xiaod plugin')
  assert.ok(raw.includes('voiceEngine'), 'v1.2 voice keys live under config:')
})
