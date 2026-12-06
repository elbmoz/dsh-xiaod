# 小D（dsh-xiaod）

喊一声「小D」，就能用嘴指挥 DSH 操作 Windows：唤醒词常驻监听、回复朗读、打开应用、点控件、填输入框，还能统一查看 Codex / WorkBuddy / DSH 上正在跑的任务。

## 装什么

一个 bundle，三件事：

| 能力 | 实现 |
|---|---|
| 听 | Windows SAPI 常驻听写 + 专用唤醒语法（小D/小弟/小迪/小地/小第/小滴/你好小D…），命中直接应一声「在」 |
| 说 | Windows SAPI 合成，默认音色 `Microsoft Huihui Desktop`；只念触发语音的那一轮 |
| 做 | 工具 `xiaod_open_app` / `xiaod_windows` / `xiaod_ui` / `xiaod_task_status` / `xiaod_say` / `xiaod_voice` |
| 看 | `xiaod_task_status` 合并 Codex rollout、WorkBuddy 进程、DSH 会话；只在你问的时候读，**不做后台轮询、不主动跑任务** |
| 人格 | 系统提示里注册「贾维斯式管家」段：只对【语音】消息生效，一到两句、先结论后细节 |

语音命令由**宿主直接投进当前 agent**，不依赖页面是否打开；浮球只负责显示状态和切换监听。

页面上会出现一个蓝色「D」浮球：单击开/停监听，右键或长按打开面板（监听状态、最近识别文本、任务列表）。命令投递不依赖浮球。

## 安装

```powershell
dsh plugin --profile desktop add "D:\zwork\小D"
```

装完重启 DSH。插件页应出现「小D」，设置里能看到它的说明。

## 用法

1. 对着麦克风说「小D」——听到「在」就说明唤醒了；接着直接说命令，比如「看看现在任务跑得怎么样」。
2. 唤醒后进入**通话模式**，接下来 2 分钟里不用再喊「小D」，说完一句它答一句，像打电话。说「结束通话」退出。
3. 也可以一口气说「小D，打开记事本」——唤醒词会被剥掉，剩下的当命令投进当前会话。
4. 命令投进去后，agent 调 `xiaod_task_status` / `xiaod_open_app` / `xiaod_ui`，这一轮的最终回答自动朗读。
5. **插话**：它正在念的时候你直接开口，它立刻停下（识别置信度够高才算，避免把自己的回声当命令）。
6. 浮球上方会有实时气泡：`正在听：…`（说到一半的字）、`听到：…`、`已打断`、`已送进会话`。
7. 浮球面板里有输入框，打字也能当命令发出去；面板里的「打断」按钮可以立刻让它闭嘴。
8. 没有唤醒词时听到的闲聊只会记进「最近听到」，不会执行任何东西；插件也不在后台跑任务。
9. 单击浮球开/停监听，右键或长按打开面板（状态、最近识别、输入框、任务列表）。

## 配置

插件行配置写在 profile 的 `cordis.patch.yml`，也可以运行时 `POST /xiaod/api/config` 覆盖（落盘到 `$DSH_HOME/xiaod.config.json`）：

| 键 | 默认 | 说明 |
|---|---|---|
| `wakeWord` | `小D` | 唤醒词，建议 2–4 字；同音字（小地/小迪/小第）自动兼容 |
| `autoStart` | `true` | DSH 启动时自动开始监听 |
| `speakReplies` | `true` | 是否朗读回复与主动播报 |
| `maxSpeakChars` | `600` | 单次朗读上限，超出按句截断 |
| `voiceName` | `Microsoft Huihui Desktop` | SAPI 音色名 |
| `bargeIn` | `true` | 朗读时允许用户插话打断；`false` 则只在面板里手动打断 |
| `conversationWindowMs` | `120000` | 唤醒后的免唤醒通话窗口，每说一句自动续期 |
| `requireConfirm` | `false` | 打开后，`xiaod_ui` 的 click/set_text/keys/paste 需显式 `confirm=true` |
| `codexDir` | `~/.codex` | Codex 数据目录 |
| `workbuddyDir` | 空 | WorkBuddy 任务 JSON 目录（留空只报进程状态） |
| `aliases` | 见 patch | 应用别名，如 `记事本: notepad` |

## 安全边界

- 只读任务源：Codex 读 `~/.codex/sessions/**` 与 `session_index.jsonl`，WorkBuddy 只读配置目录和进程表，DSH 读宿主内存里的会话列表；不写任何外部应用数据。
- `xiaod_ui` 的改动类动作默认直接执行；把 `requireConfirm` 打开后，agent 必须先向你确认再带 `confirm=true` 重试。
- 朗读内容会先去掉 Markdown 与代码块；语音识别文本只在本机流转，不上传。
- 需要麦克风权限；SAPI 中文识别器缺失时 `/xiaod/api/health` 会报出来。

## 验证记录

已实际跑过：

- `npm run build`：7 个入口语法全过
- `node --test test/*.test.js`：41 项全过（唤醒词、通话窗口、回声判定、朗读清洗、Codex 事件解析、配置持久化、宿主注册面与 HTTP 契约、PowerShell 编码与语法护栏）
- `test/host.test.js` 用最小 ctx 直接装上宿主插件，跑通 `/state`、`/events`、`/active`、`/command` 投递、`/speak` 打断、404 分支
- `test/conversation.test.js` 直接喂识别结果行进 `VoiceService`，验证唤醒→通话→命令→「结束通话」退出
- 异步识别实测：把「小D，打开记事本」合成成 wav 喂给识别器，`speech` → `hypothesis` → `result` 三类事件按序产出
- 实机 0.3.0：`/debug/transcript` 灌「小弟」→ `conversation=true` 并念出「在」；灌「结束通话」→ 退出并念「好，有事再喊我」
- `probe`：中文音色 `Microsoft Huihui Desktop`、中文识别器 `MS-2052-80-DESK` 都在
- `open` + `windows` + `uia`：启动带标题的 PowerShell 窗口、列窗口、读 UIA 树成功
- `listen`：SAPI 听写进程进入 ready 并持续 tick
- 安装后真实调用：`xiaod_task_status` 读出了本机 Codex 的 5 条任务（含 1 条 usage limit 失败）、3 个 DSH 会话、WorkBuddy 9 个进程
- `xiaod_say` 真实发声；`xiaod_ui tree` 读出了 DSH 窗口的控件树
- 页面浮球：客户端已加载并成功向宿主心跳（`clientSeen` 非 0）

尚未验证：

- 真人对着麦克风说「小D」的实际识别率与延迟（需要你开口试）
- 在 Codex / WorkBuddy 界面里点击和填写的完整链路（需要目标窗口开着）
- WorkBuddy 的任务级状态（当前只到进程级，数据目录留空）

## 已知限制

- 仅 Windows（SAPI + UI Automation）。
- 宿主侧（`index.js`、`lib/`、`scripts/`）改动要重启 DSH 才生效；只改 `client.js` 则刷新页面即可。
- `scripts/xiaod.ps1` 必须保存成 **UTF-8 with BOM**：Windows PowerShell 5.1 读无 BOM 的脚本会按 ANSI 解析，中文注释错位后整个 `switch` 解析失败（`npm test` 里有护栏）。
- SAPI 听写对连续长句的准确率一般，命令建议短句；安静环境更稳。
- 打断是"半双工 + 抢占"：它自己念的时候，麦克风仍开着，靠置信度阈值和回声比对过滤掉自己的声音；外放音量很大时偶尔会把它自己的话当插话，这时关掉 `bargeIn` 或戴耳机最稳。
- 客户端浮球在首次安装后需要刷新一次页面（Ctrl+R）或重启 DSH 才会出现；之后跟随宿主 HMR。
- WorkBuddy 没有公开任务接口，当前只报进程数与可选 JSON 目录，界面级状态需要后续用 UIA 补。
- Codex 正在运行的任务从 rollout 尾部判定（`task_started` / `task_complete`），极端中断的场景可能显示为进行中。
- 语音唤醒需要 DSH 宿主进程在跑；DSH 完全退出后不会偷听。
- 插件 API 监听在 DSH 自己的端口上，本机可访问；不要把 DSH 暴露到公网。

## 开发

```powershell
npm run build   # node --check 全部入口
npm test        # 唤醒词、朗读清洗、Codex 事件解析的单元测试
```

目录：

```
index.js          宿主：工具、HTTP API、任务轮询、朗读时机
client.js         页面浮球与命令投递
lib/bridge.js     PowerShell 调用与 JSON 行解析
lib/voice.js      监听进程、唤醒词匹配
lib/speech.js     SAPI 朗读与文本清洗
lib/apps.js       打开应用、窗口枚举、UIA
lib/tasks.js      Codex / WorkBuddy / DSH 任务源
scripts/xiaod.ps1 Windows 桥：speak / listen / windows / open / uia
```
