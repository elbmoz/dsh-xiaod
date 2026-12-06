# 小D v1 架构

## 分层图

```
麦克风 / 浮球输入框
│
┌───────────▼───────────┐
│ lib/voice/ │ VoiceListener 常驻监听（SAPI bridge listen，开箱默认）
│ │ ASR provider (bridge 默认 / sherpa sidecar 可选增强 / fake)
│ - HotwordCorrector │ 热词+同音纠错（WorkBuddy/口袋S/Codex…）
│ - BargeInController │ 状态机 idle/listening/thinking/speaking
└───────────┬───────────┘
│ 文本
┌───────────▼───────────┐
│ lib/router.js │ L0 确定性命令（直达执行）
│ │ L1 结构化查询（走 Skill）
│ │ L2 开放对话（投 DSH agent）
└─────┬──────────┬──────┘
│ │
┌──────────▼───┐ ┌───▼──────────────┐
│ lib/skills/ │ │ DSH agent │
│ SOP runtime │ │ （贾维斯人格段， │
│ list/match/ │ │ 仅轮次） │
│ run+安全门 │ └───┬──────────────┘
└────┬─────────┘ │ 工具调用
│ ┌───────▼────────────────┐
├───────►│ lib/desktop/ │
│ │ perception 快照 │
│ │ actions 原语 │
│ │ executor 观察→执行→ │
│ │ 验证→重试/兜底 闭环 │
│ └───────┬────────────────┘
│ │ 长驻 PowerShell bridge（scripts/xiaod-bridge.ps1）
│ ▼
│ Windows 桌面（任意应用，通用）
┌────▼──────────────┐
│ lib/projects.js │ 项目索引：Codex rollout + DSH 会话
│ 项目卡片+别名+git │ + WorkBuddy 进程 + git，带时间戳
└───────────────────┘

回复：LLM 流 → SentenceSegmenter 分句 → StreamingSpeaker 队列 → TTS provider
（Edge 默认 / SAPI 兜底）；splitSpokenDisplay 分离口播与屏幕全文。
打断：用户开口 → BargeInController 判定 yield（附和）或
barge-in（cancel + epoch 作废队列 + 取消当前轮）。
```

## 数据流（一次语音命令）

1. ASR provider 给出 final 文本 → HotwordCorrector 纠错。
2. router 分档：L0 直接执行（如打开应用走 executor）；L1 按 skill 名运行 SOP（安全门：mutating 需 confirm）；L2 以标记投递给当前 DSH 会话。
3. agent 的流式回复被 segmenter 切句，speaker 边生成边念；用户插话经 barge-in 判定处理。
4. 每一步（command/speaking/skill 结果）都进 `/xiaod/api/events`，浮球据此显示状态与气泡。

## 关键设计决定

- **零第三方依赖**：所有 provider 都是接口 + 可配置实现，重的原生引擎（sherpa-onnx）以 sidecar 进程/服务接入，不进 npm 依赖树。
- **通用而非特化**：桌面层只有感知/原语/闭环；应用差异写进 Skill 的 SOP 文本与后续的画像数据，不进代码分支。
- **诚实降级**：任何后端不可用都返回 `{ ok:false, available:false}` 或计划（planned），不伪造执行结果。

## Windows 真机验收清单（尚未执行，需在用户电脑上逐项过）

- [] v1.1 唤醒链路（开箱路径）：装好重启 DSH，不动任何配置，确认四件事——① 浮球不是红色、状态显示「正在聆听」（红色+错误文本说明监听没起来，看 `/xiaod/api/state` 的 `voice.error`）；② `GET /xiaod/api/health` 的 `probe.hasZhRecognizer=true`、`voice.listening=true`、`voice.recognizer` 非空；③ 安静/有背景音环境各喊「小D」10 次，记录命中率与误唤醒次数，命中时应念「在」且浮球进通话中状态；④ 无麦克风时 `POST /xiaod/api/debug/transcript {"text":"小弟"}` 应同样唤醒、再灌「打开记事本」应执行、灌「结束通话」应退出通话窗口
- [] 流式识别：说一句长句，partial 气泡是否跟得上；WorkBuddy/口袋S 等热词是否纠正正确（sherpa sidecar 增强接入后复测流式 partial）
- [] 首句播报延迟：从说完到听到第一句回复的耗时（目标 < 2s，含 agent 首 token）
- [] 打断：播报中说一句正事，停声是否 < 500ms 且当前轮被取消；播报中说「嗯」，应只暂停不取消
- [] 打开应用：记事本、微信、一个未在别名表里的应用各一次，executor 的 verify 与重试是否正常
- [] 读未读：微信有未读时跑 read-unread-messages，核对发送人与内容是否属实（当前 steps 为计划模式，需先接通桌面读取后端）
- [] 查项目状态：WorkBuddy 在跑时问「正在进行哪些项目」，核对卡片来源与时间戳
- [] 打开并继续：open-and-continue 的确认门是否先问、确认后打开与填入是否属实、回读是否一致
- [] 长驻 bridge：连续 20 次 windows/open 调用无冷启动卡顿，DSH 退出后 bridge 进程被回收
