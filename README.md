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

1. 装好重启 DSH 即在听：`autoStart` 默认开，`voiceEngine: auto`（v1.2 默认）先拉起 SAPI bridge 监听保证立刻能唤醒，同时后台准备 sherpa 引擎（Python sidecar 方案：在 `$DSH_HOME/xiaod-voice/` 建 venv、pip 装 sherpa-onnx + sounddevice、下载 SenseVoice int8 模型 + silero_vad.onnx，共 163,646,737 字节，约 164MB），sidecar 真就绪（`voice.setup.sidecarReady=true`）后自动切换到 sherpa 引擎（浮球会提示「已切换到 Sherpa 识别」并显示引擎与进度）；准备失败（如本机没有 Python 3.10+，`voice.setup.pythonMissing=true`）不影响 SAPI 继续工作，原因在 `/xiaod/api/state` 的 `voice.setup` 里如实报告。喊「小D」听到「在」就是唤醒了，接下来 2 分钟通话窗口内不用再喊唤醒词；说「结束通话」退出。也可以点浮球在输入框打字下命令，或用 `POST /xiaod/api/debug/transcript` 无麦克风调试整条链路。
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
| `voiceEngine` | `auto` | v1.2 语音引擎策略：`auto`（SAPI 先行、sherpa 后台下载就绪后自动切换）/ `sherpa`（只用 sherpa，没就绪先下载）/ `sapi`（v1.1 行为，只用 SAPI） |
| `voiceSetup.autoDownload` | `true` | auto/sherpa 模式下是否允许后台准备 sherpa（建 venv、pip 安装、下载模型） |
| `voiceSetup.pipIndex` | 清华镜像 | pip 索引（装 sherpa-onnx/sounddevice 用）；空 = 内置默认 `https://pypi.tuna.tsinghua.edu.cn/simple`，可改回 `https://pypi.org/simple` |
| `voiceSetup.downloadBase` | 空 | 下载镜像源：替换 `https://github.com` 前缀（如 GitHub 镜像域名），空 = 直连 github.com |
| `sherpaCommand` | 空 | sherpa sidecar 命令覆盖（默认：venv 的 python 跑插件自带 `scripts/xiaod-asr.py`）；一般不用改 |
| `sherpaArgs` | 空 | sidecar 参数模板数组，支持 `{python}` `{script}` `{vad}` `{model}` `{tokens}` 占位符 |
| `asrProvider` | `bridge` | 遗留兼容键（文件转写 provider 名）：`bridge` / `http` / `command` / `fake`；常驻监听引擎由 `voiceEngine` 决定 |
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
| 听 | Windows SAPI 听写，非流式 | v1.1 开箱即听（SAPI bridge 常驻监听）；v1.2 起默认 auto：SAPI 先行 + sherpa-onnx Python sidecar（SenseVoice int8 + Silero VAD，段级识别）后台准备、就绪自动切换，SAPI 自动兜底；唤醒/通话状态逻辑抽到 ConversationCore，两引擎共用 |
| 说 | SAPI 整段念、等 turn/end、600 字截断 | Edge TTS 分句流式队列；口播/屏幕双通道分离 |
| 打断 | 置信度+文本相似度猜回声 | BargeInController 状态机：附和 yield、正事 cancel+epoch 作废 |
| 命令 | 每句都投完整 agent | 路由三档：L0 直达、L1 Skill、L2 才投 agent |
| 任务 | 无 SOP 概念 | Skill 运行时：加载/匹配/安全门/执行记录 |
| 桌面 | PowerShell 每次冷启动、点完不验证 | 长驻 bridge、observe→act→verify→retry/fallback 闭环 |
| 项目状态 | 只报进程/会话标题 | 项目卡片：Codex+DSH+WorkBuddy+git，别名，带时间戳 |

## 已知限制（诚实标注）

- v1.1 唤醒链路（SAPI bridge listen）已接通代码与单元测试，但真机识别率/延迟仍需在 Windows + DSH 上按 `docs/ARCHITECTURE.md` 清单验收；本仓库的自动化测试用注入的假进程喂行验证监听逻辑，不真 spawn PowerShell。
- v1.2 sherpa 链路（Python sidecar）：已核实的硬事实是**当前官方 Windows 预编译包（查过 v1.12.40 / v1.13.8 / v2.0.3 的 bin/ 列表）不包含任何麦克风可执行文件**，文档里的 `sherpa-onnx-vad-microphone.exe` 只能源码构建——所以早期「下载运行时 tar 等 mic exe」的方案永远不会就绪。现方案：插件自带 `scripts/xiaod-asr.py`（sherpa_onnx 的 Python 包 + sounddevice 采集：Silero VAD 切段 → SenseVoice int8 定稿），setup 在 `$DSH_HOME/xiaod-voice/` 建 venv 并 pip 安装（默认清华镜像），只下载模型（SenseVoice int8 包 163,002,883 字节 + silero_vad.onnx 643,854 字节）。**前置条件：Windows 上要有 Python 3.10+**；没有时 setup 如实失败（`pythonMissing=true`）、自动留在 SAPI 并在浮球/state 里写明原因。本机（Linux）已真验证 `--file` 模式全链路：对模型包自带 `test_wavs/zh.wav` 识别出「开放时间早上9点至下午5点。」（详见 ARCHITECTURE 验证记录）；麦克风模式与 Windows venv 创建属真机验证项。本机验证时还发现 sounddevice 在无 PortAudio 系统库的 Linux 上导入失败——脚本已把 sounddevice 改为麦克风分支内延迟导入，`--file`/`--help` 不受影响；Windows 上 pip 的 sounddevice 自带 PortAudio，不受此问题影响。
- 真流式（token 级 partial）未做：SenseVoice 是离线模型，sidecar 是 VAD 段级识别，说完一段（约 600ms 静音）才出文字，没有逐字 partial；浮球的 partial 气泡在 sherpa 引擎下不会逐字跳。需要真流式可后续换 zipformer 流式模型 + 同一 sidecar 协议。
- Edge TTS 命令待真机验收。
- `scripts/xiaod-bridge.ps1` 是最小可用版：windows/open/speak 可用，uia 的 activate 可用，tree/click/set_text 等返回结构化占位结果，待真机补全 UIA 控件操作。
- 截图感知是占位接口，未接真实截图后端。
- 仅 Windows 有完整桌面能力；非 Windows 环境插件可加载、工具优雅返回不可用。

## 开发

```
npm run build   # node --check 入口
npm test        # node --test，零依赖
```
