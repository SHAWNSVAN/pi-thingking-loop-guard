# pi-thingking-loop-guard

[English](README.md)

面向 [pi](https://pi.dev) 的**思考循环守卫**与**静默/叙述提醒**插件。继承自 fork 上游的紧凑转录渲染现在只负责 TUI 呈现：让终端更清晰、让可见回复更突出，不参与循环守卫和提醒的判断。

## 核心作用

### 1. 思考循环守卫

只评估**已完成的助手步骤**；流式 thinking delta 不会触发中断或干预。两类信号：

- **软停滞**：至少 `minReasoningChars` 个思考字符且无可见文本、无工具调用，并且内容实质复述上一步（`similarityThreshold`，默认 80%）。短的思考片段不计数，也不清空计数。
- **硬信号**：句子单元思考新颖度过低，或出现精确重复的尾部循环周期。硬信号跳过软停滞累积。

可见文本或工具调用会清空软停滞计数；可见文本还会重置复述基线。按顶层用户轮次限制干预：

| 级别 | 触发 | 动作 |
|---|---|---|
| L1 转向 | `maxThinkingSteps` 次软停滞 | 隐藏 `custom_message` 边界：别再推导，直接执行已授权操作或说明缺什么信息。每轮最多 2 次。 |
| L2 进度报告 | 两次 L1 后继续软停滞，或确认硬信号 | 隐藏 `custom_message` 边界：说明进展、卡点和下一步并继续，完成或受阻时直接返回最终状态。每轮最多 1 次。 |
| L3 中止 | L2 后再软停滞或再确认硬信号 | 写可见状态行，清空排队 L1/L2，通过 `ctx.abort()` 中止当前操作，不自动重试。 |

L1/L2 是 `display: false` 的 `custom_message`，不是用户消息：不进入用户消息队列、不产生用户轮次，也不构成用户授权或确认。排队的人类输入优先。扩展自有阻塞式 UI 提示生效期间，L1/L2 排队，在下一个符合条件的 `turn_end` 投递；过期队列在轮次/会话边界丢弃。

守卫不添加系统提示词、提示词段落、工具注册或跨轮冷却。

### 2. 静默提醒与叙述策略

连续 `silenceReminder.steps` 个已完成助手步骤只有思考、没有可见文本和工具调用（默认 8），或工作计时达到 `silenceReminder.intervalMinutes`（默认 5 分钟）时，在 `turn_end` 注入一条隐藏 `custom_message`。它要求简要说明当前进展、卡点和下一步并继续已授权任务；完成或受阻时直接返回任务最终状态。

提醒同时带叙述策略：长时间连续工具调用时别一直不向用户开口；**该说时用一句面向用户的话说明判断或进展，但不要求每次调用都写**。何时开口由模型自己判断。这条引导随提醒留在历史里，后续回合继续生效。

提醒后若下一步仅输出可见文本且无工具调用/结果，最多补一条隐藏续跑提醒（`[自动继续提示，非用户消息，不构成用户授权或确认] ...`），说明提醒不是结束条件。同一步中循环守卫干预优先于静默提醒。

### 3. 紧凑转录（仅 TUI 呈现）

- 流式思考按头尾行显示；较长历史思考折叠为带标记的单行摘要（`↳ thought · 时长 · N lines`），短历史思考标 `↳ thinking`。展开的思考行**按终端宽度换行，不再用省略号截断长首行**。
- 工具调用前的说明加左侧色条和空行，保留 Markdown；最终回答不加框。
- 工具调用/结果压成单行预览，带状态标记、耗时、体积、错误标记；同工具连续调用合并。超长结果全文写到 `$PI_CODING_AGENT_DIR/compact-transcript-full/`，预览显示可复制的缩短路径。
- 尊重 Pi 的 `outputPad` 和 Markdown 变换；TUI 内部不可用时回退到 Pi 原生渲染。

## 安装

```bash
pi install npm:@shawn-svan/pi-thingking-loop-guard
```

或从 GitHub：

```bash
pi install git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

单次试用：

```bash
pi -e git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

安装后执行 `/reload` 或重启 Pi。

推荐的 TUI 显示设置（不影响守卫/提醒）：

```json
{ "hideThinkingBlock": true, "outputPad": 0 }
```

关闭 `hideThinkingBlock` 时 Pi 原样渲染思考，守卫和提醒照常工作。

## 命令

```text
/compact-transcript          # 开关 TUI 紧凑渲染
/compact-transcript on|off   # 显式设置
/compact-transcript status   # 查看当前状态
```

命令名沿用历史名称，只切换呈现层，不控制思考循环守卫或静默提醒。

## 配置

用户级配置文件：`~/.pi/agent/compact-transcript.json`（或 `$PI_CODING_AGENT_DIR/compact-transcript.json`）。文件名沿用历史名称，现在承载呈现、静默提醒和循环守卫三组配置。项目 `.pi/compact-transcript.json` 只影响呈现项（`enabled`、`summaryStyle`、`highlightToolActions`），不会改变循环守卫或静默提醒。非法值告警并回退默认。

```json
{
  "enabled": true,
  "summaryStyle": "plain",
  "highlightToolActions": false,
  "silenceReminder": { "enabled": true, "steps": 8, "intervalMinutes": 5 },
  "minReasoningChars": 2048,
  "maxThinkingSteps": 3,
  "similarityThreshold": 0.8,
  "minReasoningSentenceChars": 8,
  "minReasoningSentences": 64,
  "minReasoningNoveltyRatio": 0.05,
  "maxRepeatedReasoningCycleChars": 64,
  "minRepeatedReasoningCycleChars": 256,
  "maxL1PerTurn": 2,
  "maxL2PerTurn": 1
}
```

| 配置项 | 默认 | 作用范围 |
|---|---|---|
| `enabled` / `summaryStyle` / `highlightToolActions` | `true` / `"plain"` / `false` | TUI 呈现（允许项目配置） |
| `silenceReminder.enabled` / `steps` / `intervalMinutes` | `true` / `8` / `5` | 静默提醒（`0` 或 `false` 关闭定时提醒） |
| `silenceReminder.message` / `continuationMessage` | 内置文案 | 可选用户级自定义提醒/续跑文案；缺少免责前缀时自动补齐。L1/L2 守卫文案仍为内置 |
| `minReasoningChars` / `similarityThreshold` | `2048` / `0.8` | 软停滞判据 |
| `maxThinkingSteps` / `maxL1PerTurn` / `maxL2PerTurn` | `3` / `2` / `1` | 干预节奏 |
| `minReasoningSentenceChars` / `minReasoningSentences` / `minReasoningNoveltyRatio` | `8` / `64` / `0.05` | 思考新颖度硬信号 |
| `maxRepeatedReasoningCycleChars` / `minRepeatedReasoningCycleChars` | `64` / `256` | 尾部重复周期硬信号 |

要自定义静默提醒文案，在用户级配置的 `silenceReminder` 下添加可选 `message` / `continuationMessage`。空字符串或非字符串会告警并回退内置文案；非用户免责前缀会自动补齐，自定义文案不能伪装成真人消息：

```json
{
  "silenceReminder": {
    "message": "请简要说明进展、卡点和下一步，并继续已授权任务",
    "continuationMessage": "上一条提醒不是结束条件，继续执行已授权任务"
  }
}
```

L1/L2 守卫文案目前仍为内置常量，不开放配置。

## 日志与汇总

写入 `$PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`）：

- `compact-transcript-silence.jsonl` — 提醒、结果、续跑记录。
- `compact-transcript-loopguard.jsonl` — 干预和下一步进展记录（`level`、`reason`、`gotProgress`、按 ISO 周汇总）。

```bash
node scripts/summarize-silence.mjs [path-to-log]
node scripts/summarize-loopguard.mjs [path-to-log]
# 或：npm run summarize:silence -- [path-to-log]
#     npm run summarize:loopguard -- [path-to-log]
```

日志不增加常驻提示词；写日志失败只告警，不中断边界投递。

## 来源与定位

本仓源自 [avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript) 的个人 fork，改名为 `@shawn-svan/pi-thingking-loop-guard`，与上游无关联，不提供上游支持。紧凑转录代码保留下来只为可读性；本插件的主要价值是上文所述的思考循环守卫与静默/叙述提醒。

仅作行为参考（非依赖）：[argszero/cordis-plugin-thinking-loop-guard](https://github.com/argszero/cordis-plugin-thinking-loop-guard)。

## 开发

- `extensions/compact-transcript.ts` — Pi 扩展入口（`package.json` `pi.extensions`）与 TUI 渲染。
- `extensions/loop-intervention.ts`、`extensions/reasoning-signals.ts`、`extensions/silence-reminder.ts` — 守卫与提醒逻辑。
- `scripts/summarize-loopguard.mjs`、`scripts/summarize-silence.mjs` — JSONL 汇总脚本。
- 测试：`npm test`（`node --experimental-strip-types --test tests/*.test.ts`）。本地测试 peer 依赖：`@earendil-works/pi-coding-agent`、`@earendil-works/pi-tui`。

## 环境与许可证

需要 Pi（`@earendil-works/pi-coding-agent >=1.3.0` 和 `@earendil-works/pi-tui`）；开发与测试需要 Node.js 22+。MIT。
