# pi-thingking-loop-guard

一个面向 [pi](https://pi.dev) 的紧凑转录扩展。

## 启用扩展时

<img width="2131" height="552" alt="With the extension" src="assets/with-extension.png" />

## 未启用扩展时

<img width="2135" height="1275" alt="image" src="https://github.com/user-attachments/assets/b6fe8d3b-9170-435c-b353-98a6aa84fe7b" />

功能说明：

- 用强调色左侧竖线和工具下方的一行空行突出显示智能体评注，同时保留 Markdown 格式。最终回答不加边框。
- 将每次工具调用/结果折叠为带状态菱形的变暗单行预览：运行时灰色 `◆` 闪烁，成功为绿色，失败为红色。失败预览保留对比度更高的文本。耗时达到一秒或更长时显示时长。
- 连续使用同一工具会合并为一行，例如 `◆ 4× read src/foo.ts {12 lines · 8s}`。编辑和写入预览显示 git 风格的计数，例如 `{+3/-1}` 和 `{+42/-0}`，新增为绿色、删除为红色；不渲染差异内容。失败的工具始终单独显示一行。
- 每次智能体运行结束时显示一行摘要，例如 `Read 6 files, edited 2, ran 3 commands, 1 failed · 42s`。
- 当思考内容被隐藏时，抑制 `Thinking...` 标记。
- 兼容其他扩展提供的自定义/外部工具；未知工具会预览其最有意义的字符串参数（命令、代码、查询、路径、URL 等），而不是原始 JSON。
- 展开的工具输出仍使用 pi 原有的渲染器，因此需要查看细节时 pi 的正常工具展开功能照常工作。
- 通过保守的信号层检测停滞的思考循环，并施加三级干预（引导、进度报告、中止），且不添加常驻系统提示词。

## 安装

```bash
pi install npm:@shawsvan/pi-thingking-loop-guard
```

或从 GitHub 安装：

```bash
pi install git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

或单次运行试用：

```bash
pi -e git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

安装后重新加载或重启 pi：

```text
/reload
```

## 推荐设置

在隐藏思考内容且不添加输出内边距时效果最佳——可在 `~/.pi/agent/settings.json` 或通过 `/settings` 设置：

```json
{
  "hideThinkingBlock": true,
  "outputPad": 0
}
```

仅当 `hideThinkingBlock` 开启时才会抑制思考内容；关闭时 pi 会正常渲染思考轨迹。评注样式在两种设置下均可工作。消息在包含工具调用后才被识别为评注，因此流式文本在工具调用到达前保持不加边框。

## 默认配置

无需编辑扩展源码即可覆盖默认配置：

- 用户级：`~/.pi/agent/compact-transcript.json`
- 受信任项目：`<project>/.pi/compact-transcript.json`

示例：

```json
{
  "enabled": true,
  "summaryStyle": "quote",
  "highlightToolActions": true
}
```

| 选项 | 取值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `summaryStyle` | `"plain"`、`"quote"`、`"off"` | `"plain"` | 将活动摘要渲染为弱化文本或 Markdown 引用块，或将其隐藏。 |
| `highlightToolActions` | `true`、`false` | `false` | 加粗工具名称和 shell 命令，便于扫读。 |

配置按以下顺序解析（优先级从高到低）：当前会话的 `/compact-transcript on|off`、受信任项目配置、用户级配置，最后是内置默认值（`enabled: true`、`summaryStyle: "plain"`、`highlightToolActions: false`）。除非 Pi 报告项目受信任，否则忽略项目配置。缺失文件、无效 JSON 和不支持的值会被忽略，并采用下一级回退。会话开关仍存储在现有会话条目中，旧版模式值仍受支持。

## 静默提醒

在连续 8 个已完成且包含思考但没有可见文本的助手步骤后，扩展会发送一条引导消息，要求汇报进展、卡点和下一步（`请汇报当前进展、卡点、下一步。`）。该提醒不添加系统提示词、提示词段落或工具注册。它适用于所有会话和模型，包括执行器会话。

只能在用户级文件 `~/.pi/agent/compact-transcript.json`（或 `$PI_CODING_AGENT_DIR/compact-transcript.json`）中配置：

```json
{
  "silenceReminder": {
    "enabled": true,
    "steps": 8
  }
}
```

| 选项 | 取值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `silenceReminder.enabled` | `true`、`false` | `true` | 开启或关闭静默提醒。 |
| `silenceReminder.steps` | 正整数 | `8` | 发送一次提醒前连续纯思考助手步骤的数量。 |

项目 `.pi/compact-transcript.json` 文件即使受信任也绝不会改变提醒行为。缺失或格式错误的用户配置会回退到默认值；无效的提醒值会发出警告，并对该字段使用默认值。

包含可见文本的助手步骤会重置静默步骤计数。每个顶层用户轮次最多发送一次提醒；注入的引导消息不计为新的顶层轮次，也不会恢复额度。下一次顶层用户提示会恢复该轮次的额度。绝不会伪造缺失的结果：如果提醒后没有助手步骤完成，摘要会将其报告为缺失结果。

提醒事件及下一个已完成助手步骤的结果会以 JSONL 追加写入 `$PI_CODING_AGENT_DIR/compact-transcript-silence.jsonl`（默认 `~/.pi/agent/compact-transcript-silence.jsonl`）。提醒记录包含 `kind: "reminder"`、`sessionId`、`timestamp`、`cwd`、`steps`，以及可用时的 `model`；结果记录包含 `kind: "outcome"`、`sessionId`、`timestamp`、`cwd`、`gotText`，以及可用时的 `model`。日志写入失败会发出警告，但不会中断提醒或会话。

用以下命令汇总日志：

```bash
node scripts/summarize-silence.mjs [path-to-log]
# 或：npm run summarize:silence -- [path-to-log]
```

脚本默认使用上述日志路径，并报告提醒次数、结果、`gotText=true`/`gotText=false` 计数以及缺失结果。

## 循环防护与干预

循环防护独立于紧凑渲染和静默提醒计数器，监视已完成的助手步骤和流式思考内容。软停滞可由以下任一情况累积：

- 纯推理步骤：思考字符数至少达到 `minReasoningChars`，且没有可见文本和工具调用；
- 实质性重述：当前步骤中至少 `similarityThreshold`（80%）的合格句子单元出现在上一步中。使用包含度，而非 Jaccard。

短暂的纯思考突发既不计入也不清除软计数器。可见文本或工具调用会清除软计数器，可见文本还会清除逐步重述基线。

硬信号具有高置信度，并绕过软停滞累积：

- 推理新颖度：按句子终止符或换行拆分思考内容，丢弃短于 `minReasoningSentenceChars` 的单元，并要求至少有 `minReasoningSentences` 个单元且 `distinct / total < minReasoningNoveltyRatio`；
- 尾部循环：存在长度不超过 `maxRepeatedReasoningCycleChars` 字符的精确重复字符周期，跨度至少 `minRepeatedReasoningCycleChars` 字符，且周期内至少有两个不同字符。

流式更新仅收集临时的硬信号候选；确认和干预在助手步骤完成时进行，因此早期重复但随后恢复的前缀不会中止有用的思考。

在同一步骤中，可见进展优先于硬信号：如果已完成的助手步骤包含可见文本或工具调用，则该步骤中形似硬信号的思考会被抑制。它不会触发 L1/L2/L3 干预，不写入 loopguard 状态行或干预日志记录，并清除软停滞计数器。

每个顶层用户轮次的干预级别：

1. 在 `maxThinkingSteps` 次软停滞之后进行 **L1 引导**：`别再推导了。直接动手，或说清缺什么信息。` 重置软计数器。每轮最多两次 L1 干预。
2. 在两次 L1 干预后又出现 `maxThinkingSteps` 次软停滞，或确认硬信号时进行 **L2 进度报告**：`停。先报：进展、卡点、下一步。报完再继续。` 每轮最多一次 L2 干预。
3. 在 L2 之后出现 `maxThinkingSteps` 次软停滞，或 L2 之后确认硬信号时进行 **L3 中止**。原因会写入可见状态行（`compact-transcript-loopguard`），并通过 `ctx.abort()` 中止当前操作，不自动重试。

当 Pi 通过 `ui_prompt_start`/`ui_prompt_end` 报告由扩展拥有的阻塞式 UI 提示时，L1/L2 消息会排队，并在提示结束后发送。插件不会推断任意 `ask_user_question` 的内部行为。覆盖所有会话，包括执行器会话。

在用户级 `$PI_CODING_AGENT_DIR/compact-transcript.json`（默认 `~/.pi/agent/compact-transcript.json`）中配置循环防护：

```json
{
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

所有字段均为可选。无效值会发出警告，并对该字段回退到默认值。项目 `.pi/compact-transcript.json` 文件不会改变 loop-guard 行为。

干预与下一步结果会以 JSONL 追加写入 `$PI_CODING_AGENT_DIR/compact-transcript-loopguard.jsonl`。干预记录包含 `kind: "intervention"`、`level`（`L1`/`L2`/`L3`）、`reason`、`sessionId`、`timestamp`、`cwd`，以及可选的 `model`；结果记录包含 `kind: "outcome"`、`level`（`L1`/`L2`）、`gotProgress`（下一个已完成助手步骤中的可见文本或工具调用）、`sessionId`、`timestamp`、`cwd`，以及可选的 `model`。日志记录不增加常驻提示词开销。

用以下命令汇总日志的总计和按周计数：

```bash
node scripts/summarize-loopguard.mjs [path-to-log]
# 或：npm run summarize:loopguard -- [path-to-log]
```

脚本报告 L1/L2/L3 干预计数、L1 和 L2 之后的进展（`gotProgress=true`/`false`）、缺失结果，以及按 ISO 周划分的明细。

## 命令

```text
/compact-transcript          # 切换开启/关闭
/compact-transcript on|off   # 显式设置
/compact-transcript status   # 显示当前状态
```

切换会立即重新渲染可见转录，无需重新加载。已完成的写入始终显示写入统计。0.5 之前的模式名称（`balanced`、`aggressive`、`debug`、`disabled`）作为 `on`/`off` 的旧版别名仍被接受。

## 说明

该扩展改变显示方式，并增加可选的静默提醒和循环防护干预——工具执行仍由 pi 以及注册或覆盖工具的其他扩展处理。循环防护不添加系统提示词、提示词段落、工具注册或跨轮次冷却。

紧凑渲染在可用时使用 pi 公开导出的 TUI 组件。突发压缩和思考抑制依赖 pi 当前的 TUI 内部实现；如果未来 pi 版本改变这些内容，受影响的行会回退到 pi 的正常渲染。

## 致谢

- [argszero/cordis-plugin-thinking-loop-guard](https://github.com/argszero/cordis-plugin-thinking-loop-guard) — 仅作为行为参考，并非依赖。
- [avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript) — 本分支所基于的上游项目。
