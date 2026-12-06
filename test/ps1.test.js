// PowerShell 桥的编码与语法护栏。
// Windows PowerShell 5.1 读无 BOM 的 .ps1 会按 ANSI 解析，中文注释被拆成乱码后
// 整个 switch 都会解析失败（表现为 windows/uia/speak 全部返回"没有返回 JSON"）。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/xiaod-bridge.ps1', import.meta.url))

test('xiaod-bridge.ps1 保持 UTF-8 BOM', () => {
  const bytes = readFileSync(script)
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
})

test('xiaod-bridge.ps1 能被 Windows PowerShell 解析', { skip: process.platform !== 'win32' }, () => {
  const literal = `'${script.replace(/'/g, "''")}'`
  const command = [
    '$errors = $null; $tokens = $null;',
    `[void][System.Management.Automation.Language.Parser]::ParseFile(${literal}, [ref]$tokens, [ref]$errors);`,
    'if ($errors.Count -gt 0) { $errors[0].Message; exit 1 } else { "PARSE-OK" }',
  ].join(' ')
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(out.trim().endsWith('PARSE-OK'), true)
})
