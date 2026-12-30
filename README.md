# pi-thingking-loop-guard

[简体中文](README.zh-CN.md)

A conservative **thinking-loop guard** and **silence / narration reminder** for [pi](https://pi.dev). The compact transcript renderer inherited from the original fork is now only the TUI presentation layer: it makes the terminal clearer and visible replies stand out. It does not drive the guard or reminder decisions.

## What it does

### 1. Thinking-loop guard (core)

Evaluates **completed assistant steps only**; streaming thinking deltas never abort or intervene. Two signal families:

- **Soft stall**: a reasoning-only step with at least `minReasoningChars` thinking characters and no visible text or tool call, whose content materially restates the previous step (`similarityThreshold`, default 80%). Short thinking-only bursts neither count nor clear the streak.
- **Hard signals**: low reasoning novelty across sentence units, or an exact repeating tail cycle. These bypass soft-stall accumulation.

Visible text or a tool call clears the soft streak; visible text also resets the restatement baseline. Interventions are per top-level user turn:

| Level | Trigger | Action |
|---|---|---|
| L1 steer | `maxThinkingSteps` soft stalls | Hidden `custom_message` boundary: stop deriving, execute the authorized work or state what is missing. Max 2 per turn. |
| L2 progress report | 2 L1s plus more soft stalls, or a confirmed hard signal | Hidden `custom_message` boundary: report progress/blockers/next step and continue, or return the task's terminal state. Max 1 per turn. |
| L3 abort | `maxThinkingSteps` soft stalls or a hard signal after L2 | Writes a visible status row, clears queued L1/L2, aborts via `ctx.abort()`. No automatic retry. |

L1/L2 messages are `display: false` `custom_message` entries, not user messages: they do not enter the user queue, create a user turn, or constitute user authorization or confirmation. Queued human input takes priority. While an extension-owned blocking UI prompt is active, L1/L2 are queued and delivered on the next eligible `turn_end`; stale queued interventions are discarded at run/session boundaries.

The guard adds no system prompt, prompt section, tool registration, or cross-turn cooldown.

### 2. Silence reminder and narration guidance (core)

After `silenceReminder.steps` consecutive completed assistant steps with thinking but no visible text and no tool call (default 8), or on the working interval (`silenceReminder.intervalMinutes`, default 5), the extension injects one hidden `custom_message` at `turn_end`. It asks for a concise progress/blockers/next-step report and continued work on the already authorized task, or for the task's terminal state when complete or blocked.

It also carries narration guidance: during long stretches of tool calls, avoid going silent for many steps; **say a sentence to the user when it helps, without requiring a sentence on every call**. Timing is left to the model. Because this guidance is part of the hidden reminder message, it stays in the conversation history and continues to apply in later turns.

A hidden continuation (`[自动继续提示，非用户消息，不构成用户授权或确认] ...`) is sent at most once after a reminder if the next accepted step is visible text with no tool call or tool result, to clarify that the reminder is not an end condition. Loopguard interventions take priority over silence reminders on the same step.

### 3. Compact transcript (TUI presentation only)

- Renders a live thinking run as head/tail lines; folds long historical thinking into a marked one-line summary (`↳ thought · duration · N lines`), and marks short historical thinking with `↳ thinking`. Expanded thinking lines **wrap to terminal width instead of being truncated with an ellipsis**.
- Frames commentary before tool calls with a left rail and blank line, preserving Markdown. Final answers stay unframed.
- Collapses tool calls/results into one-line previews with a status diamond, duration, volume, and error markers; consecutive uses of the same tool coalesce into a row. Truncated result previews are written under `$PI_CODING_AGENT_DIR/compact-transcript-full/` with a copyable shortened path.
- Honors Pi's `outputPad` and Markdown transformers; falls back to Pi's normal rendering when TUI internals are unavailable.

## Install

```bash
pi install npm:@shawn-svan/pi-thingking-loop-guard
```

Or from GitHub:

```bash
pi install git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

For one run:

```bash
pi -e git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

Reload or restart Pi after installing: `/reload`.

Recommended Pi settings for the compact TUI (not required for the guard/reminder):

```json
{ "hideThinkingBlock": true, "outputPad": 0 }
```

When `hideThinkingBlock` is off, Pi renders thinking normally; the guard and reminder are unaffected.

## Commands

```text
/compact-transcript          # toggle TUI compact rendering
/compact-transcript on|off   # set explicitly
/compact-transcript status   # show current state
```

The command name is historical. It only toggles presentation, not the thinking-loop guard or silence reminder.

## Configuration

Configuration lives in the user-wide file `~/.pi/agent/compact-transcript.json` (or `$PI_CODING_AGENT_DIR/compact-transcript.json`). The filename is historical and now holds all three sections. Project `.pi/compact-transcript.json` files affect only presentation (`enabled`, `summaryStyle`, `highlightToolActions`); they never change loopguard or silence reminder behavior. Invalid values warn and fall back to defaults.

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

| Option | Default | Applies to |
|---|---|---|
| `enabled` / `summaryStyle` / `highlightToolActions` | `true` / `"plain"` / `false` | TUI presentation (project config allowed) |
| `silenceReminder.enabled` / `steps` / `intervalMinutes` | `true` / `8` / `5` | Silence reminder (`0` or `false` disables timed reminder) |
| `silenceReminder.message` / `continuationMessage` | built-in text | Optional user-only custom text; the non-user disclaimer prefix is added automatically if absent. L1/L2 guard text is still built-in. |
| `minReasoningChars` / `similarityThreshold` | `2048` / `0.8` | Soft-stall detection |
| `maxThinkingSteps` / `maxL1PerTurn` / `maxL2PerTurn` | `3` / `2` / `1` | Intervention cadence |
| `minReasoningSentenceChars` / `minReasoningSentences` / `minReasoningNoveltyRatio` | `8` / `64` / `0.05` | Reasoning-novelty hard signal |
| `maxRepeatedReasoningCycleChars` / `minRepeatedReasoningCycleChars` | `64` / `256` | Tail-cycle hard signal |

To customize the silence reminder text, add optional `message` / `continuationMessage` under `silenceReminder` in the user-wide config. Blank or non-string values warn and fall back to the built-in text. The mandatory non-user prefix is prepended automatically, so custom text cannot impersonate a user turn:

```json
{
  "silenceReminder": {
    "message": "请简要说明进展、卡点和下一步，并继续已授权任务",
    "continuationMessage": "上一条提醒不是结束条件，继续执行已授权任务"
  }
}
```

L1/L2 guard messages are still built-in constants.

## Logs and summaries

Appended under `$PI_CODING_AGENT_DIR` (default `~/.pi/agent`):

- `compact-transcript-silence.jsonl` — reminder, outcome, and continuation records.
- `compact-transcript-loopguard.jsonl` — intervention and outcome records (`level`, `reason`, `gotProgress`, weekly breakdown).

```bash
node scripts/summarize-silence.mjs [path-to-log]
node scripts/summarize-loopguard.mjs [path-to-log]
# or: npm run summarize:silence -- [path-to-log]
#     npm run summarize:loopguard -- [path-to-log]
```

Logging adds no resident prompt cost. Log write failures warn without throwing.

## Origin and scope

This repository began as a personal fork of [avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript), renamed to `@shawn-svan/pi-thingking-loop-guard`. It has no affiliation with upstream and makes no support commitment. The compact transcript code is retained solely as a readability layer; the primary value is the thinking-loop guard and silence/narration reminder described above.

Behavior reference only (not a dependency): [argszero/cordis-plugin-thinking-loop-guard](https://github.com/argszero/cordis-plugin-thinking-loop-guard).

## Development

- `extensions/compact-transcript.ts` — Pi extension entry (`package.json` `pi.extensions`) and TUI renderer.
- `extensions/loop-intervention.ts`, `extensions/reasoning-signals.ts`, `extensions/silence-reminder.ts` — guard and reminder logic.
- `scripts/summarize-loopguard.mjs`, `scripts/summarize-silence.mjs` — JSONL summarizers.
- Tests: `npm test` (`node --experimental-strip-types --test tests/*.test.ts`). Peer deps for local tests: `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`.

## Requirements and license

Pi with `@earendil-works/pi-coding-agent >=1.3.0` and `@earendil-works/pi-tui`; Node.js 22+ for development and tests. MIT.
