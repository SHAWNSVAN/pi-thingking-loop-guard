# pi-thingking-loop-guard

[English](README.md)

一个面向 [pi](https://pi.dev) 的紧凑转录扩展，带有保守的思考循环防护和独立的静默提醒。本 fork 基于
[avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript)。

## 功能

- 用强调色左侧竖线和工具下方的一行空行突出显示智能体评注，同时保留 Markdown 格式。最终回答不加边框。
- 将每次工具调用/结果折叠为单行预览：工具调用流水弱化为 `dim` + `muted`，工具结果保持正常字重，错误结果保持正常字重并使用 `error` 色。状态菱形表示状态：运行时 `◆`/`◇` 灰色闪烁，成功为绿色，失败为红色，失败结果带 `error` 标记。结果超过 40 字符时显示体量（行数 · 字符数），长预览在成功时封顶 500 字符、失败时封顶 2000 字符；耗时达到一秒或更长时显示时长。行缩进遵循 Pi 的 `outputPad` 配置。
- 预览被截断时，完整结果文本写入 `$PI_CODING_AGENT_DIR/compact-transcript-full/`（默认 `~/.pi/agent/compact-transcript-full/`），折叠行显示可复制、以 `~` 缩短的路径。短结果不写文件，写入失败会静默降级且不影响渲染。
- 连续使用同一工具会合并为一行，例如 `◆ 4× read src/foo.ts {12 lines · 1.2k chars · 8s}`。思考块会结束当前 burst：被思考隔开的同工具调用保持可见；同一助手回合内没有思考间隔的连续同工具调用仍会合并。编辑和写入预览显示 git 风格的计数，例如 `{+3/-1}` 和 `{+42/-0}`，新增为绿色、删除为红色；不渲染差异内容。失败的工具始终单独显示一行。
- `ask_user_question` 行显示单行问题摘要（`[header] question`），多题时显示首题加计数，不再输出原始 JSON；超长问题时封顶并保留全文路径。
- 多工具智能体运行结束时显示一行摘要，例如 `Read 6 files, edited 2, ran 3 commands, 1 failed · 42s`。单工具运行不显示摘要。
- 助手内容顶层段之间保留 1 个空行，块内不额外插入空行，自定义助手行遵循 Pi 的 `outputPad` 缩进。开启 `hideThinkingBlock` 时，没有工具调用间隔的连续已结束或恢复思考块（允许空 text 分隔、中间夹短思考块）合并为一个思考条目：合并后总行数超过 3 行时折叠为一行加粗、不加下划线、弱化为 `dim` + `muted` 的 `↳ thought · N lines` 占位（N 为合并后的有效非空行数），不超过 3 行的孤立短条目直接显示正文，并在正文前显示同样式的 `↳ thinking` 标记；实时流式记录了思考开始到结束的耗时时显示为 `↳ thought · Xs · N lines`，历史恢复或没有计时数据时回落为 `↳ thought · N lines`，不会伪造 `0s`。点击占位可展开/折叠思考内容。正在流式输出的最新思考段直接显示在消息内，相邻且无工具调用间隔的思考块会并入该段，非空行不超过 6 行时全部展示，超过 6 行时按合并内容显示头 3 行、`… N lines total` 和尾 3 行。`thinking_end` 后当前头尾仍保持可见，直到下一个思考块开始、可见助手正文开始、工具调用开始、新的助手/用户消息开始、`agent_end` 或会话恢复时，该段才转为历史占位。思考内容可见时由 Pi 正常渲染。本扩展不把思考全文写入本地文件，也不提供思考全文路径显示。
- 兼容其他扩展提供的自定义/外部工具；未知工具会预览其最有意义的字符串参数（命令、代码、查询、路径、URL 等），而不是原始 JSON。
- 展开的 `edit` 结果渲染结构化差异：宽度 120 及以上左右分栏显示旧/新内容，18..119 使用统一视图，8..17 使用紧凑视图，低于 8 显示单行摘要；带行号、词级强调和宽度裁剪，并限制为 30 行且显示省略提示。展开的 `write`、其他工具、缺失或无法解析的差异、错误结果以及折叠行仍使用 Pi 原有的渲染器。
- 通过保守的信号层检测停滞的思考循环，并施加三级干预（引导、进度报告、中止），且不添加常驻系统提示词或工具注册。
- 在连续多个包含思考但没有可见文本和工具调用的已完成助手步骤后，或 agent 工作期间每 5 分钟，发送静默提醒，独立于紧凑渲染和循环防护计数器。

## 安装

```bash
pi install npm:@shawn-svan/pi-thingking-loop-guard
```

或从 GitHub 安装：

```bash
pi install git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

或单次运行试用：

```bash
pi -e git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

安装后重新加载或重启 Pi：

```text
/reload
```

## 环境要求

- Pi coding agent，需提供 `@earendil-works/pi-coding-agent >=0.79.7` 和 `@earendil-works/pi-tui`。
- 推荐设置 `hideThinkingBlock: true` 和 `outputPad: 0` 以获得最紧凑的显示，但并非必需。
- 开发和测试需要 Node.js 22 或更新版本。
- 紧凑渲染在可用时使用 Pi 公开导出的 TUI 组件。突发压缩和思考抑制依赖 Pi 当前的 TUI 内部实现；如果未来 Pi 版本改变这些内容，受影响的行会回退到 Pi 的正常渲染。

## 用法

### 紧凑转录

![启用扩展时的紧凑转录](assets/with-extension.png)

推荐的 Pi 设置（`~/.pi/agent/settings.json` 或 `/settings`）：

```json
{
  "hideThinkingBlock": true,
  "outputPad": 0
}
```

仅当 `hideThinkingBlock` 开启时才会接管思考块显示；关闭时 Pi 会正常渲染思考轨迹。开启时，历史思考条目渲染为合并占位或带标记的短正文，当前流式思考段按上述规则在消息内显示头尾；思考全文不落本地文件，也没有路径显示（只有被截断的工具结果保留全文文件）。评注样式在两种设置下均可工作。消息在包含工具调用后才被识别为评注，因此流式文本在工具调用到达前保持不加边框。

### 命令

```text
/compact-transcript          # 切换开启/关闭
/compact-transcript on|off   # 显式设置
/compact-transcript status   # 显示当前状态
```

切换会立即重新渲染可见转录，无需重新加载。已完成的写入始终显示写入统计。

### 静默提醒

在连续 8 个已完成且包含思考但没有可见文本和工具调用的助手步骤后，扩展会在 `turn_end` 边界注入一条隐藏上下文消息，要求简要说明进展、卡点和下一步并继续当前已授权的任务，任务完成或受阻时直接返回任务契约的最终状态；同时引导模型在长时间工具调用中偶尔用面向用户的话说明，何时开口由模型判断，不要求每次调用都说明（`[自动进度提醒，非用户消息，不构成用户授权或确认] ...`）。它是 `display: false` 的 `custom_message` 条目，不是用户消息：不进入用户消息队列、不触发顶层用户轮次，也不构成用户授权或确认。Pi 会在执行边界续跑前优先检查排队的用户 steering/followUp 消息，因此排队的人类输入优先于隐藏续跑。该提醒不添加系统提示词、提示词段落或工具注册。它适用于所有会话和模型，包括执行器会话。

提醒后的下一个已接受助手步骤如果只有可见文本、没有工具调用也没有工具结果，扩展会在同一个 `turn_end` 边界注入一条隐藏续跑上下文消息（`[自动继续提示，非用户消息，不构成用户授权或确认] ...`），说明上一条自动提醒不是结束条件。每条提醒最多产生一次隐藏续跑。工具动作、中止/错误步骤或新的顶层用户轮次（会清除续跑 token）不会产生续跑。

agent 工作期间还会每隔 5 分钟到期同一提醒，从最近一次用户消息或提醒/干预开始计时。定时器回调只标记到期并清除当前定时器；下一次 `turn_end` 将其消费为隐藏提醒，投递后重新开始完整间隔。发送 steps 提醒、时间提醒或循环防护 L1/L2 干预后都会重新开始 5 分钟计时；时间提醒还会重置静默步骤计数。agent 空闲（`agent_end`）、`session_shutdown` 和会话切换时会清除定时器，且定时器不会阻止进程退出。陈旧的到期标记会在 `agent_end`、`session_shutdown`/会话开始、`before_agent_start`、新用户输入、`ui_prompt_start`，以及被循环防护干预或 L3 中止抑制时被丢弃。阻塞 UI 提示（`ui_prompt_start`/`ui_prompt_end`）挂起期间会暂停两类提醒，提示结束时清除静默步骤计数，并在 agent 仍在运行时从提示结束时刻重新开始完整间隔计时。新用户消息会重置计时。包含可见文本或工具调用的助手步骤会重置静默步骤计数。工具调用包括 `toolCall` 内容块或非空 `toolResults`。只有思考、既没有可见文本也没有工具调用的步骤仍会累积到阈值。每个顶层用户轮次最多投递一次步骤阈值提醒（时间提醒不受此限）。只有真正的顶层运行边界（`before_agent_start`）会恢复该轮次的提醒和循环防护额度；重试、压缩恢复、排队续跑和 `agent.continue()` 触发的低层 `agent_start` 不会。绝不会伪造缺失的结果：如果提醒后没有助手步骤完成，摘要会将其报告为缺失结果。

对于同一个已完成步骤，循环防护先于静默提醒判断。只要循环防护产生干预（包括排队中的 L1/L2 或 L3 中止），该步骤就不返回静默提醒或续跑边界；定时到期标记和一次性续跑 token 会被丢弃或消费，新到期的步骤提醒会推迟到之后没有循环防护干预的步骤。已存在的待结算静默结果仍会被记录。L3 中止不返回任何静默边界且不续跑。

提醒事件、下一个已完成助手步骤的结果以及续跑会以 JSONL 追加写入。提醒记录包含 `kind: "reminder"`、`sessionId`、`timestamp`、`cwd`、`steps`、可选的 `source`（`"steps"` 或 `"timer"`），以及可用时的 `model`；结果记录包含 `kind: "outcome"`、`sessionId`、`timestamp`、`cwd`、`gotText`，以及可用时的 `model`；续跑记录包含 `kind: "continuation"`、`sessionId`、`timestamp`、`cwd`，以及可用时的 `model`。日志写入失败会发出警告，但不会中断边界返回或会话。

本扩展不读写 Orca inbox。Orca 的进度预览不是 mail，只有真正发信或 Orca 原生唤醒才会产生新输入。

### 循环防护与干预

循环防护仅评估已完成的助手步骤，独立于紧凑渲染和静默提醒计数器。流式思考增量在步骤完成前不会触发干预。软停滞可由以下任一情况累积：

- 纯推理步骤：思考字符数至少达到 `minReasoningChars`，且没有可见文本和工具调用；
- 实质性重述：当前步骤中至少 `similarityThreshold`（80%）的合格句子单元出现在上一步中。使用包含度，而非 Jaccard。

短暂的纯思考突发既不计入也不清除软计数器。可见文本或工具调用（`toolCall` 内容块或非空 `toolResults`）会清除软计数器，可见文本还会清除逐步重述基线。

硬信号具有高置信度，并绕过软停滞累积：

- 推理新颖度：按句子终止符或换行拆分思考内容，丢弃短于 `minReasoningSentenceChars` 的单元，并要求至少有 `minReasoningSentences` 个单元且 `distinct / total < minReasoningNoveltyRatio`；
- 尾部循环：存在长度不超过 `maxRepeatedReasoningCycleChars` 字符的精确重复字符周期，跨度至少 `minRepeatedReasoningCycleChars` 字符，且周期内至少有两个不同字符。

在同一步骤中，可见进展优先于硬信号：如果已完成的助手步骤包含可见文本或工具调用，则该步骤中形似硬信号的思考会被抑制。它不会触发 L1/L2/L3 干预，不写入 loopguard 状态行或干预日志记录，并清除软停滞计数器。

每个顶层用户轮次的干预级别：

1. **L1 引导**：连续 `maxThinkingSteps` 次软停顿后投递 `[自动循环守护提醒，非用户消息，不构成用户授权或确认] 别再推导了。直接动手执行当前已授权的操作，或说清缺什么信息。`，以隐藏的 `custom_message` `turn_end` 边界条目（`display: false`）投递，绝不作为用户消息，因此不进入用户队列也不构成授权。同时重置软计数器。每轮最多两次 L1 干预。
2. **L2 进度报告**：在两次 L1 干预后又连续 `maxThinkingSteps` 次软停滞，或确认硬信号时投递 `[自动循环守护提醒，非用户消息，不构成用户授权或确认] 请简要说明当前进展、卡点和下一步，并继续当前已授权的任务；任务完成或受阻时直接返回任务要求的最终状态。`，同样以隐藏 `custom_message` 边界条目（`display: false`）投递，不是用户消息。每轮最多一次 L2 干预。
3. **L3 中止**：在 L2 后又连续 `maxThinkingSteps` 次软停滞，或 L2 后确认硬信号时触发。原因会写入可见状态行（`compact-transcript-loopguard`），清空排队的 L1/L2 干预，不返回静默边界，并通过 `ctx.abort()` 中止当前操作，不会自动重试。

每轮循环防护额度只在真正的顶层运行边界（`before_agent_start`）重置。重试、压缩恢复、排队续跑和 `agent.continue()` 触发的低层 `agent_start` 会保留当前额度。

当 Pi 通过 `ui_prompt_start`/`ui_prompt_end` 报告由扩展持有的阻塞 UI 提示时，L1/L2 干预会排队。`ui_prompt_end` 不会发送或 flush 它们；下一次不在 `promptActive` 且未触发 L3 中止的 `turn_end` 会把排队干预作为带 `continue: true` 的隐藏 `custom_message` 边界条目投递，记录每次干预并标记已投递。同回合中排队的同级别干预与新干预按 custom type 去重共享一个隐藏条目，但两条干预都会被记录。陈旧的排队干预会在 `agent_end`、`session_shutdown`、`before_agent_start` 和会话切换时丢弃，绝不会注入之后的用户轮次。提示挂起期间暂停静默提醒：清除定时器，不发送时间提醒或步骤提醒，挂起期间触发的定时器重置也不会安排新的计时。提示结束时将静默步骤计数清零；如果 agent 仍在运行，则从该时刻重新开始一个完整间隔的计时；如果 agent 已空闲，则不启动计时。同一个已完成步骤上，只要存在 L1/L2 干预（本次或 flush 的排队干预），就抑制静默提醒/续跑边界，消费或丢弃定时到期标记和一次性续跑 token，只返回 loopguard 隐藏条目和 `continue: true`。插件不会推断任意 `ask_user_question` 的内部行为。覆盖所有会话，包括执行器会话。

干预及下一步结果会以 JSONL 追加写入。干预记录包含 `kind: "intervention"`、`level`（`L1`/`L2`/`L3`）、`reason`、`sessionId`、`timestamp`、`cwd`，以及可选的 `model`；结果记录包含 `kind: "outcome"`、`level`（`L1`/`L2`）、`gotProgress`（下一个已完成助手步骤中是否有可见文本或工具调用，包括 `toolCall` 内容块或非空 `toolResults`）、`sessionId`、`timestamp`、`cwd`，以及可选的 `model`。不存在 `sendUserMessage()` 投递路径或发送失败记录；日志写入失败会发出警告但不抛错，隐藏边界投递仍会继续。日志记录不增加常驻提示成本。

循环防护不添加系统提示词、提示词段落、工具注册或跨轮次冷却。

## 配置

### 默认配置

无需编辑扩展源码即可覆盖默认的紧凑转录配置：

- 用户级：`~/.pi/agent/compact-transcript.json`（或 `$PI_CODING_AGENT_DIR/compact-transcript.json`）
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
| `enabled` | `true`、`false` | `true` | 启用紧凑渲染和运行摘要。 |
| `summaryStyle` | `"plain"`、`"quote"`、`"off"` | `"plain"` | 将活动摘要渲染为弱化文本或 Markdown 引用块，或将其隐藏。 |
| `highlightToolActions` | `true`、`false` | `false` | 加粗工具名称和 shell 命令，便于扫读。 |

配置按以下顺序解析（优先级从高到低）：当前会话的 `/compact-transcript on|off`、受信任项目配置、用户级配置，最后是内置默认值（`enabled: true`、`summaryStyle: "plain"`、`highlightToolActions: false`）。除非 Pi 报告项目受信任，否则忽略项目配置。缺失文件、无效 JSON 和不支持的值会被忽略，并采用下一级回退。会话开关仍存储在现有会话条目中。

### 静默提醒配置

只能在用户级文件 `~/.pi/agent/compact-transcript.json`（或 `$PI_CODING_AGENT_DIR/compact-transcript.json`）中配置静默提醒：

```json
{
  "silenceReminder": {
    "enabled": true,
    "steps": 8,
    "intervalMinutes": 5
  }
}
```

| 选项 | 取值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `silenceReminder.enabled` | `true`、`false` | `true` | 开启或关闭静默提醒。 |
| `silenceReminder.steps` | 正整数 | `8` | 发送一次提醒前连续包含思考但没有可见文本和工具调用的已完成助手步骤数量。 |
| `silenceReminder.intervalMinutes` | 非负数字或 `false` | `5` | agent 工作期间的固定提醒间隔（分钟）；`0` 或 `false` 关闭时间提醒。 |

项目 `.pi/compact-transcript.json` 文件即使受信任也绝不会改变提醒行为。缺失或格式错误的用户配置会回退到默认值；无效的提醒值会发出警告，并对该字段使用默认值。

### 循环防护配置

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

所有字段均为可选。无效值会发出警告，并对该字段回退到默认值。项目 `.pi/compact-transcript.json` 文件不会改变循环防护行为。

### 日志与汇总

日志追加写入 `$PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`）：

- `compact-transcript-silence.jsonl`：提醒、结果和续跑记录（历史失败记录仍可被汇总脚本读取）。
- `compact-transcript-loopguard.jsonl`：干预和结果记录（历史失败记录仍可被汇总脚本读取）。

汇总静默日志：

```bash
node scripts/summarize-silence.mjs [path-to-log]
# 或：npm run summarize:silence -- [path-to-log]
```

脚本默认使用静默日志路径，并报告提醒次数、失败次数、结果、`gotText=true`/`gotText=false` 计数以及缺失结果。

汇总循环防护日志的总计和按周计数：

```bash
node scripts/summarize-loopguard.mjs [path-to-log]
# 或：npm run summarize:loopguard -- [path-to-log]
```

脚本报告 L1/L2/L3 干预计数、历史 L1/L2 发送失败记录（当前代码不再产生）、L1 和 L2 之后的进展（`gotProgress=true`/`false`）、缺失结果，以及按 ISO 周划分的明细。

## 上游与本 fork 的修改

本仓库是
[avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript)
的个人 fork，重命名为 `pi-thingking-loop-guard`（`@shawn-svan/pi-thingking-loop-guard`）。
与上游无隶属关系，不承诺支持。

本 fork 的修改：

- 增加保守的思考循环防护，包括软停滞与硬信号检测、L1/L2/L3 干预、JSONL 日志和日志汇总脚本。它仅评估已完成的助手步骤；流式思考增量不会触发干预。它不添加常驻系统提示词、提示词段落、工具注册或跨轮次冷却。
- 增加独立的静默提醒，用于连续包含思考但没有可见文本和工具调用的已完成助手步骤，通过用户级配置启用，并拥有独立的 JSONL 日志和汇总脚本。
- 将包和仓库重命名为 `@shawn-svan/pi-thingking-loop-guard` / `SHAWNSVAN/pi-thingking-loop-guard`。
- 保留上游的紧凑转录渲染、评注边框、工具预览与合并以及运行摘要。

仅作为行为参考（并非依赖）：
[argszero/cordis-plugin-thinking-loop-guard](https://github.com/argszero/cordis-plugin-thinking-loop-guard)。

## 开发

- `extensions/compact-transcript.ts` 是 Pi 扩展入口（`package.json` 的 `pi.extensions`）。
- `extensions/loop-intervention.ts`、`extensions/reasoning-signals.ts` 和 `extensions/silence-reminder.ts` 包含循环防护和提醒逻辑。
- `scripts/summarize-loopguard.mjs` 和 `scripts/summarize-silence.mjs` 用于汇总各自的 JSONL 日志。
- 运行测试前安装 peer 依赖：`npm install --no-save --no-audit --no-fund @earendil-works/pi-coding-agent @earendil-works/pi-tui`。
- 运行 `npm test`（等价于 `node --experimental-strip-types --test tests/*.test.ts`）。CI 使用 Node.js 22。

## 许可证

MIT。Copyright (c) 2026 Alan Hagedorn；见 [LICENSE](LICENSE)。
