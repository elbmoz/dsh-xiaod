// 手工冒烟：启动 SAPI 常驻监听 6 秒，确认能进入 ready 并持续 tick，然后停掉。
import { VoiceService } from '../lib/voice.js'

const voice = new VoiceService({
  wakeWord: '小D',
  onEvent: event => console.log('EVENT', JSON.stringify(event)),
})
voice.start()
await new Promise(resolve => setTimeout(resolve, 6000))
console.log('STATUS', JSON.stringify(voice.status()))
voice.stop()
await new Promise(resolve => setTimeout(resolve, 800))
