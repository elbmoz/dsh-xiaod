# 接管说明 · dsh-xiaod v0.2.0

接管时间：2026-12-06 21:20（Asia/Hong_Kong），当日 21:40 追加 v0.3.0 通话模式
接管人：小D（DSH 会话 lead）
状态：**基线绿灯；v0.3.0 已在运行中的宿主里热加载生效（`/xiaod/api/state` 显示 version=0.3.0）；客户端浮球需刷新页面**

---

## 一、一句话现状

项目可构建、可测试、可运行，装在本机 `desktop` profile 上且语音监听正在工作；
本次修掉 1 个行为错误、1 个注入风险、1 个配置不生效问题、1 个 PowerShell 健壮性坑，
并处理了 1 起工作区权限 + 1 起脚本编码事故。代码层面已可交付，运行层面等一次 DSH 重启。

## 二、这个项目是什么

一个 DSH 宿主插件（bundle），把三件事塞进同一个宿主进程：

| 能力 | 入口 | 实现 |
|---|---|---|
| 听 | `lib/voice.js` + `scripts/xiaod.ps1 listen` | Windows SAPI 常驻听写 + 专用唤醒语法 |
| 说 | `lib/speech.js` + `xiaod.ps1 speak` | SAPI 合成，串行队列，Markdown 清洗 |
| 做 | `lib/apps.js` + `xiaod.ps1 open/windows/uia` | 启动应用、窗口枚举、UI Automation |
| 看 | `lib/tasks.js` | Codex rollout / WorkBuddy 进程 / DSH 会话 |
| 面 | `client.js` | 页面浮球、事件流、任务面板 |

宿主侧 6 个工具：`xiaod_say`、`xiaod_open_app`、`xiaod_windows`、`xiaod_ui`、
`xiaod_task_status`、`xiaod_voice`；HTTP 面在 `/xiaod/api/*`。

## 三、装在哪、怎么跑

```
C:\Users\22590\.dsh\profiles\desktop\
  package.json        dependencies: "dsh-xiaod": "link:D:/zwork/小D"
  cordis.yml          由各 bundle 的 patch 合成，勿手改
  cordis.patch.yml    用户补丁层（模型、界面设置；不含 xiaod 配置）
  node_modules\dsh-xiaod -> D:\zwork\小D   （Junction，改源码即改安装）
```

插件自己的配置：`$DSH_HOME\xiaod.config.json`（`POST /xiaod/api/config` 落盘），
默认值在 `cordis.patch.yml` 的 `config` 段，DEFAULTS 在 `index.js`。

运行面：

- 宿主 HTTP：`http://127.0.0.1:38472/xiaod/api/state|events|tasks|health|voice|speak|config`
- 客户端浮球：由 `package.json` 的 `dsh.client` 注入，页面右下角蓝色「D」
- 语音子进程：`powershell.exe -File scripts/xiaod.ps1 -Action listen`，单实例，宿主退出时回收

## 四、验证证据（本次实际跑过）

| 项 | 命令 | 结果 |
|---|---|---|
| 语法 | `npm run build` | 7 个入口全过 |
| 单测 | `npm test` | **30 项全过**（原 14 项 + 新增 16 项） |
| 环境 | `node -v` / `npm -v` | v24.14.1 / 11.11.0 |
| SAPI | `runPowerShell('probe')` | 音色 `Microsoft Huihui Desktop`、识别器 `MS-2052-80-DESK`、PS 5.1.22621.6133 |
| 窗口 | `runPowerShell('windows')` | ok，15 个可见窗口，含 DSH 窗口 |
| UIA | `runPowerShell('uia', {window:'DeepSeek Harness'})` | ok，读到控件树 |
| 发声 | 工具 `xiaod_say` | 「已朗读 17 字」，真实出声 |
| 线上 | `GET /xiaod/api/state` | v0.1.0（旧进程），`voice.listening=true`，Codex 3 条 / DSH 2 会话 |
| 线上 | `GET /xiaod/api/health` | ok=true，音色与识别器都在 |

## 五、本次改动

### 1. 朗读闸门错了（行为错误，影响日常使用）

`POST /xiaod/api/active` 是浮球每 4 秒发一次的心跳，原实现顺手把 `activeSessionId`
设成当前会话，而 `session/event` 的 `turn/end` 只认这个变量。结果：**只要页面开着，
用户在界面里打字的那一轮也会被念出来**，与 README「只念触发语音的那一轮」相反。

- `index.js` `/active`：只写 `preferredSessionId`（决定命令投给谁），不再碰闸门
- `index.js` `deliverVoiceCommand`：`followup` **成功之后**才设 `activeSessionId`，失败不开闸门
- 回归测试：`test/host.test.js` 断言 `/active` 响应里 `activeSessionId === null`

### 2. 任务标题直接拼进 innerHTML（注入风险）

浮球用模板字符串渲染 Codex 会话名/目录名，内层文本没转义，一个带标签的会话名就能执行脚本。

- `client.js`：新增 `esc()`，`renderTasks` 的 label/status/title 全部转义

### 3. 配置改了不生效（要重启才行）

`POST /config` 只 `Object.assign(settings, …)`，但 `Desktop.aliases`、`Speech.voiceName`、
`Speech.maxChars` 在构造时就固化了；改唤醒词还会无条件按 `autoStart` 重启监听，
把用户手动停掉的监听又拉起来。

- `index.js` `/config`：三项运行时改动同步到实例；唤醒词改动用 `voice.desired` 判断是否恢复监听

### 4. PowerShell `windows` 会被单个进程带崩（健壮性）

`Get-Process | … | Sort-Object StartTime` 在受保护进程上会抛 `Access is denied`，
脚本 `$ErrorActionPreference='Stop'`，一条脏数据就让整个查询失败。

- `scripts/xiaod.ps1`：`Get-Process -ErrorAction SilentlyContinue`，逐进程 `try/catch`，
  排序移到末尾并按空值兜底

### 5. 任务状态文案

`unknown` / `idle` 直接输出英文枚举，改为「状态未知」「空闲」。

### 6. 版本

`0.1.0 → 0.2.0`（`package.json` 与 `index.js` 同步），同时作为「运行实例是否已换新代码」的探针。

### 7. 新增测试（14 → 30）

- `test/host.test.js`：最小 ctx 装插件，验注册面、`/state`、`/events`、`/active` 闸门、`/command`、404
- `test/store.test.js`：配置落盘/回读、`null` 删键、坏 JSON 回落、非对象补丁
- `test/wake.test.js`：无标点切分、纯唤醒词、空输入与无关文本
- `test/ps1.test.js`：`.ps1` 必须带 UTF-8 BOM；必须能被 Windows PowerShell 解析

### 8. 文档与死配置对齐

`watchTasks` / `watchIntervalMs` 一直留在 DEFAULTS、patch、README 里，但宿主从来没有后台轮询实现，
`index.js` 自己写着「小D 不做后台任务轮询」；插件页文案、DETAIL.md 还承诺「任务结束主动播报」，
`client.js` 还留着一个宿主永不发送的 `task-finished` 分支。按原设计决策（没人问就不跑）对齐：

- `index.js`：DEFAULTS 与 `/state` 的 settings 去掉两个键
- `cordis.patch.yml`：去掉两个键，注释改成「按需读取」
- `README.md` / `docs/DETAIL.md` / `locale/*.json`：删掉「主动播报」承诺
- `client.js`：删掉 `task-finished` 死分支
- 旧配置文件里残留的键不再被读取，也不影响启动

## 六、两起环境事故（已修复，留档）

### A. 工作区权限导致所有 shell 命令失败

现象：`pwsh` 一律失败，`windows-acl workspace grant failed: SetNamedSecurityInfoW failed (Win32 5) … grantWrite(D:\zwork\小D)`；
读取和写入工具正常，只有进程执行被挡。

诊断：`D:\zwork\小D` 当前用户是 owner、`WRITE_DAC=true`、`WRITE_OWNER=false`，DSH 无法
给自己的沙箱授权写 ACE，故 workspace-write 沙箱无法启用。

处置：用 ACL 诊断脚本一次性补齐当前用户完全控制 ACE 并复验（`WRITE_OWNER` 由 false → true），
文件内容与所有者未变。备份与回滚：

```
备份：D:\zwork\dsh-acl-recovery\acl-backup-2b98c935ef3e4cfd8fb0351a5370828a.json (+ .ps1)
回滚：pwsh -NoProfile -File 'D:\zwork\dsh-acl-recovery\acl-backup-2b98c935ef3e4cfd8fb0351a5370828a.json.ps1' -Path 'D:\zwork\小D' -AllowRoot 'D:\zwork\小D' -Restore 'D:\zwork\dsh-acl-recovery\acl-backup-2b98c935ef3e4cfd8fb0351a5370828a.json'
```

### B. 编辑 .ps1 丢了 BOM，PowerShell 5.1 整脚本解析失败

现象：改完 `xiaod.ps1` 后 `windows` 动作返回「PowerShell windows 没有返回 JSON」，
stderr 是「switch 语句中子句缺少语句块」，报错行在改动点**之前**。

原因：文件被重写成无 BOM UTF-8，Windows PowerShell 5.1 按 ANSI 解析中文注释，
字节错位把 switch 结构带崩——不是语法错，是编码错。

处置：重写为 UTF-8 with BOM 后立刻恢复；新增 `test/ps1.test.js` 两条护栏，
以后谁再丢 BOM 或写坏语法，`npm test` 直接红。

**维护约定：`scripts/xiaod.ps1` 必须保持 UTF-8 BOM。编辑工具默认不带 BOM，改完要补。**

## 七、已知问题与风险

| 级别 | 问题 | 说明 |
|---|---|---|
| 高 | 宿主改动未在运行实例生效 | 运行中的 DSH 仍是 v0.1.0，重启后才是 v0.2.0；客户端浮球刷新页面即可 |
| 中 | 朗读闸门无超时 | 语音投递后若 `turn/end` 没来（中断/崩溃），同会话下一轮会被当成本轮念出来 |
| 中 | DSH 会话标题只有「会话 xxxxxx」 | 当前 `sessions.list()` 的行里没有 title/cwd，需要接标题插件的数据 |
| 中 | WorkBuddy 只到进程级 | 没有公开任务接口；数据目录留空时只能报进程数 |
| 低 | 浮球常驻轮询 | 事件 1.2s、状态 3s，面板关着也跑；局域网内可接受，长期应改按需 |
| 低 | 唤醒词匹配是子串匹配 | 「小D」出现在句中也会切走前半句；实际听写场景影响很小 |
| 低 | 单实例假设 | `VoiceService` 每次构造注册一个 `process.once('exit')`，多实例会累积 |
| — | 未验证：真人语音识别率 | 需要本人对着麦克风试；专用唤醒语法的命中已由日志证实（「小弟」0.86/0.92） |
| — | 未验证：Codex / WorkBuddy 界面点击链路 | 需要目标窗口开着跑一遍 `xiaod_ui` |
| — | 未验证：`test/smoke.mjs` | 会弹窗、会 `taskkill`，刻意不进 `npm test` |

## 八、下一步（按优先级）

1. 真人回归 v0.3.0：喊「小D」→ 直接说话（不用再喊）→ 它念的时候插一句 → 说「结束通话」。
2. 给朗读闸门加 90s 超时（`activeSessionId` 配 `armedAt`，`turn/end` 或超时清空），堵住 Ⅶ 的中级问题。
3. 把 DSH 会话标题接进来（标题插件已有 `meta.title`/`displayTitle`，先打日志确认字段名）。
4. 浮球改按需轮询：面板关闭时停 `refreshState`，只留轻量 `/state?light=1`。
5. 发布流程落地：`npm pack` + 版本说明，`dsh plugin add` 走正式包而不是 junction。

## 九、v0.3.0 增补：通话模式（当日追加）

### 动机

用户反馈四条：回复完就没下文、不能再发命令；看不见它在听什么；不能打断；希望像豆包/GPT 通话那样自然。

### 改了什么

| 层 | 改动 |
|---|---|
| `scripts/xiaod.ps1` | `listen` 从同步 `Recognize(3s)` 改成 `RecognizeAsync(Multiple)` + `Wait-Event` 事件循环，产出 `speech`（听到声音）、`hypothesis`（说到一半的文本）、`result` 三类事件；新增 `wav` 参数供自测喂音频文件 |
| `lib/voice.js` | 通话窗口 `conversationUntil`（默认 120s，每句续期）；`partial` 状态；退出词；`similarity` / `isEchoOfSpoken` 回声判定 |
| `lib/speech.js` | `cancel()` 打断当前朗读（杀掉朗读进程），`lastSpoken` 暴露"正在念的原文" |
| `lib/bridge.js` | `onSpawn` 回调，让调用方拿到子进程句柄 |
| `index.js` | 命令事件先过回声比对和置信度闸门（≥0.45）再打断；`/speak {stop:true}`、`/command` 真投递、`/state` 增加 speaking/partial/conversation；`speaking` 事件驱动 UI |
| `client.js` | 浮球上方实时气泡（正在听/正在说/已打断/已发送）；通话中绿环；面板加输入框和「打断」按钮 |
| 配置 | 新增 `bargeIn`（默认 true）、`conversationWindowMs`（默认 120000） |

### 验证

- 单测 41 项全过，新增 `test/conversation.test.js`（唤醒→通话→免唤醒命令→退出词）、`/command` 真投递、`/speak stop`。
- 异步识别实测：合成 wav 喂给识别器，`speech` → `hypothesis` → `result` 依次产出，中文不乱码（乱码只出现在用 `Get-Content` 按 ANSI 读日志时）。
- 实机 0.3.0（端口 60504）：`POST /debug/transcript {"text":"小弟"}` → `conversation=true`、`speaking=true`，真实念出「在」；`{"text":"结束通话"}` → `conversation=false`，念「好，有事再喊我」。

### 新的已知限制

| 级别 | 问题 | 说明 |
|---|---|---|
| 中 | 不是真全双工 | 它说话时麦克风仍开着，插入判定是"最终结果 + 置信度阈值 + 回声比对"，不是流式 VAD；外放很大声时可能误判 |
| 中 | 回声过滤是启发式 | 实测自己的 TTS 被识别出来时置信度只有 0.15 左右，被阈值挡住；但音量、房间回声不同，仍需真人回归 |
| 低 | partial 事件频率 | 同一句 partial 最多每 400ms 一条，长句时气泡会跳字 |
| 低 | 打断丢弃低置信度插话 | 念的时候说一句被识别成 0.3 置信度，会被当成回声丢掉，需要再说一遍或按面板「打断」 |

## 十、运维手册

端口每次 DSH 启动会变，以下用 `<端口>` 占位，以当前 GUI 的地址为准。

```powershell
# 改完代码：先过闸
npm run build
npm test

# 让宿主侧改动生效：不用重启整个 DSH，热加载插件即可
#   plugin_manager: set_plugin target=include:xiaod enabled=false，再 enabled=true
#   （或重启 DSH；客户端浮球刷新页面 Ctrl+R）

# 看运行状态
Invoke-RestMethod http://127.0.0.1:<端口>/xiaod/api/state
Invoke-RestMethod http://127.0.0.1:<端口>/xiaod/api/health

# 手动灌一句话骗过识别层（不占麦克风）——中文要用 UTF-8 字节，PS 5.1 直接传字符串会变成问号
$json = '{"text":"小弟"}'
Invoke-RestMethod -Method Post -ContentType 'application/json; charset=utf-8' `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) `
  -Uri http://127.0.0.1:<端口>/xiaod/api/debug/transcript

# 打断当前朗读
Invoke-RestMethod -Method Post -ContentType 'application/json' -Body '{"stop":true}' `
  -Uri http://127.0.0.1:<端口>/xiaod/api/speak

# 回滚 ACL 修复
pwsh -NoProfile -File 'D:\zwork\dsh-acl-recovery\acl-backup-2b98c935ef3e4cfd8fb0351a5370828a.json.ps1' `
  -Path 'D:\zwork\小D' -AllowRoot 'D:\zwork\小D' `
  -Restore 'D:\zwork\dsh-acl-recovery\acl-backup-2b98c935ef3e4cfd8fb0351a5370828a.json'
```
