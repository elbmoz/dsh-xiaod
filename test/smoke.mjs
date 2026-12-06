// 手工冒烟：打开一个有标题的 PowerShell 窗口，验证 open / windows / uia，然后关掉它。
// 不参与 npm test（文件名不是 *.test.js）。
import { runPowerShell } from '../lib/bridge.js'

const open = await runPowerShell('open', {
  target: 'powershell.exe',
  args: '-NoProfile -Command "$host.UI.RawUI.WindowTitle=\'XiaoDTest\'; Start-Sleep 40"',
})
console.log('OPEN', JSON.stringify(open))
await new Promise(resolve => setTimeout(resolve, 2500))

const windows = await runPowerShell('windows', { filter: 'XiaoDTest' })
console.log('WINDOWS', JSON.stringify(windows).slice(0, 500))

const tree = await runPowerShell('uia', { window: 'XiaoDTest', action: 'tree', limit: 6 })
console.log('UIA', JSON.stringify(tree).slice(0, 900))

if (open.pid) await runPowerShell('open', { target: 'taskkill', args: `/PID ${open.pid} /F` })
