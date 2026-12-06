# 小D v1（dsh-xiaod）

DSH（DeepSeek Harness）的通用语音桌面助手插件：喊「小D」用语音指挥电脑——聊天、打开任意应用、按 SOP（Skill）办事、查项目状态。v1 是全量重构：换掉 SAPI 语音主链路，加入对话路由、SOP Skill 运行时和通用电脑控制闭环。

## 架构一句话

语音层（流式 ASR/TTS + 真打断）→ 路由层（L0 确定性命令 / L1 Skill / L2 开放对话）→ 执行层（通用桌面感知+动作原语+验证闭环）+ 项目状态索引。详见 `docs/ARCHITECTURE.md`。

## 安装

```
dsh plugin --profile desktop add <本仓库路径或发布包>
```

装完重启 DSH，插件页出现「小D」，页面右下角出现蓝色浮球。

## 用法

1. 装好重启 DSH 即在听：`autoStart` 默认开，宿主启动就拉起 SAPI bridge 监听进程（`asrProvider: bridge`，开箱路径，不需要任何 sidecar）。喊「小D」听到「在」就是唤醒了，接下来 2 分钟通话窗口内不用再喊唤醒词；说「结束通话」退出。也可以点浮球在输入框打字下命令，或用 `POST /xiaod/api/debug/transcript` 无麦克风调试整条链路。
2. 简单命令直达执行：「打开记事本」「停下」「结束通话」不绕 LLM。
3. 结构化问题走 Skill：「谁发的消息」「WorkBuddy 正在进行哪些项目」「口袋S 项目怎么样了」。
4. 开放问题才投给 DSH agent；回复分句流式朗读，屏幕看全文、耳朵听口播短句。
5. 它说话时你开口：说正事立刻打断；只说「嗯/对/好」它会暂停一下继续，不取消任务。

## 工具

兼容旧版：`xiaod_say`、`xiaod_open_app`、`xiaod_windows`、`xiaod_ui`、`xiaod_task_status`、`xiaod_voice`。
新增：`xiaod_skill`（list/match/run SOP skill）、`xiaod_project_status`（项目卡片查询）。

## 配置

写在 profile 的 `cordis.patch.yml`，运行时可 `POST /xiaod/api/config` 覆盖（落盘 `$DSH_HOME/xiaod.config.json`）。

| 键 | 默认 | 说明 |
|---|---|---|
| `wakeWord` | `小D` | 唤醒词（同音字小弟/小迪/小地等自动兼容） |
| `autoStart` | `true` | DSH 启动时自动开始 SAPI bridge 监听 |
| `conversationWindowMs` | `120000` | 唤醒后的免唤醒通话窗口，每说一句自动续期 |
| `bargeIn` | `true` | 朗读时允许插话打断（先过回声判定与置信度门） |
| `speakReplies` | `true` | 是否朗读语音轮次回复 |
| `requireConfirm` | `true` | `xiaod_ui` 改动类动作与 mutating skill 的确认门 |
| `ttsProvider` | `edge` | `edge`（Edge TTS，可配命令/音色）/ `sapi`（离线兜底）/ `fake`（测试） |
| `edgeTts.command` | `edge-tts` | Edge TTS 命令（如 edge-tts CLI） |
| `edgeTts.voice` | `zh-CN-XiaoxiaoNeural` | 音色 |
| `asrProvider` | `bridge` | `bridge`（开箱：Windows SAPI bridge 常驻监听，唤醒语法+听写）/ `http`、 `command`（sherpa-onnx sidecar，可选增强）/ `fake` |
| `asrHttp.url` | 空 | 可选增强：sherpa-onnx 流式识别服务地址（zipformer 流式 + SenseVoice 定稿）；留空不影响 bridge 唤醒 |
| `aliases` | 见 patch | 应用别名，如 `记事本: notepad` |
| `projectAliases` | `口袋S: pocket` | 项目别名 → 目录/标题关键词 |
| `codexDir` | `~/.codex` | Codex 数据目录 |
| `hotwords` / `corrections` | 空 | 追加热词与同音纠错对 |

## SOP Skill

`skills/<name>/SKILL.md`（frontmatter：name/description/triggers/inputs/safety/steps）+ 可选 `steps.js`。
内置：`read-unread-messages`（通用读未读，入参 app）、`check-project-status`（入参 project/source）、`open-and-continue`（mutating，入参 project/app/prompt）。新增任务 = 新增一个 skill 目录，不改主代码；应用知识写在 SOP 与画像里，不写单应用特例分支。

## 与旧版（0.3.x）的差异

| | 旧版 | v1 |
|---|---|---|
| 听 | Windows SAPI 听写，非流式 | v1.1 起开箱即听：VoiceListener 常驻 SAPI bridge 监听（专用唤醒语法+听写+通话窗口）；SpeechProvider 抽象保留，sherpa-onnx 流式（sidecar）是可选增强 |
| 说 | SAPI 整段念、等 turn/end、600 字截断 | Edge TTS 分句流式队列；口播/屏幕双通道分离 |
| 打断 | 置信度+文本相似度猜回声 | BargeInController 状态机：附和 yield、正事 cancel+epoch 作废 |
| 命令 | 每句都投完整 agent | 路由三档：L0 直达、L1 Skill、L2 才投 agent |
| 任务 | 无 SOP 概念 | Skill 运行时：加载/匹配/安全门/执行记录 |
| 桌面 | PowerShell 每次冷启动、点完不验证 | 长驻 bridge、observe→act→verify→retry/fallback 闭环 |
| 项目状态 | 只报进程/会话标题 | 项目卡片：Codex+DSH+WorkBuddy+git，别名，带时间戳 |

## 已知限制（诚实标注）

- v1.1 唤醒链路（SAPI bridge listen）已接通代码与单元测试，但真机识别率/延迟仍需在 Windows + DSH 上按 `docs/ARCHITECTURE.md` 清单验收；本仓库的自动化测试用注入的假进程喂行验证监听逻辑，不真 spawn PowerShell。
- sherpa-onnx sidecar 是可选增强（流式 partial、SenseVoice 定稿），不是开箱唤醒的前提；Edge TTS 命令同样待真机验收。
- `scripts/xiaod-bridge.ps1` 是最小可用版：windows/open/speak 可用，uia 的 activate 可用，tree/click/set_text 等返回结构化占位结果，待真机补全 UIA 控件操作。
- 截图感知是占位接口，未接真实截图后端。
- 仅 Windows 有完整桌面能力；非 Windows 环境插件可加载、工具优雅返回不可用。

## 开发

```
npm run build   # node --check 入口
npm test        # node --test，零依赖
```
