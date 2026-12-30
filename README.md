# pi-thingking-loop-guard

[简体中文](README.zh-CN.md)

A compact transcript extension for [pi](https://pi.dev) with a conservative
thinking-loop guard and an independent silence reminder. This fork is based on
[avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript).

## Features

- Highlights agent commentary with an accent-colored left rail and a blank line before the tools below it, preserving Markdown formatting. Final answers stay unframed.
- Collapses every tool call/result into a one-line preview: the tool call flow is dimmed and muted while results keep normal weight, and errors keep normal weight with `error` color. A status diamond shows state: blinking gray `◆`/`◇` while running, green on success, red on failure. Failed results carry an `error` marker. Completed results with more than 40 characters also show their volume (`lines · chars`), and long previews are capped at 500 characters on success and 2000 on failure; durations show at a second or longer. Rows honor Pi's `outputPad` for left indentation.
- When a result preview is truncated, the full result text is written under `$PI_CODING_AGENT_DIR/compact-transcript-full/` (default `~/.pi/agent/compact-transcript-full/`) and the row shows the copyable, `~`-shortened path. Short results write no file, and write failures degrade silently without hiding the row.
- Consecutive uses of the same tool coalesce into a single row, e.g. `◆ 4× read src/foo.ts {12 lines · 1.2k chars · 8s}`. A thinking block ends the current burst, so same-tool calls separated by thinking stay visible; calls within one assistant turn without thinking between them still coalesce. Edit and write previews show git-style counts such as `{+3/-1}` and `{+42/-0}` with additions in green and deletions in red; no diff content is rendered. Failed tools always get their own visible row.
- `ask_user_question` rows show a single-line question summary (`[header] question`), with the first question plus a count when several are asked, instead of raw JSON; long questions are capped and keep a full-text path.
- Multi-tool agent runs end with a one-line summary, e.g. `Read 6 files, edited 2, ran 3 commands, 1 failed · 42s`. Single-tool runs do not get a summary.
- Assistant content blocks are separated by one blank line, with no extra blank lines inside a block, and custom assistant rows honor Pi's `outputPad` indentation. When `hideThinkingBlock` is enabled, consecutive finished or restored `thinking` blocks with no tool call between them (including empty text separators and short blocks in the middle) merge into one thinking entry: merged runs over 3 lines collapse to one bold, dimmed/muted, non-underlined `↳ thought · N lines` placeholder (N is the number of non-empty lines in the merged run), while isolated short runs of up to 3 lines stay direct with a matching `↳ thinking` marker before their body lines; live streaming timing adds `· Xs` (`↳ thought · Xs · N lines`), while restored history without timing data falls back to `↳ thought · N lines` and never shows a fabricated `0s`. Clicking the placeholder expands or collapses the thinking block. The latest streaming thinking run stays visible in the message: adjacent thinking blocks without a tool call between them merge into that run, up to 6 non-empty lines are shown in full, and longer merged runs show the first 3 lines, `… N lines total`, and the last 3 lines. After `thinking_end` the current head/tail stay visible until the next thinking block starts, visible assistant text starts, a tool call starts, a new assistant/user message starts, `agent_end`, or session resume; the segment then becomes a history placeholder. With thinking visible, Pi renders it normally. Thinking full text is not written to local files and has no path display in this extension.
- Works with custom/external tools from other extensions; unknown tools preview their most meaningful string argument (command, code, query, path, url, ...) instead of raw JSON.
- Expanded `edit` results render a structured diff: split old/new columns at width 120+, unified at 18..119, compact at 8..17, and a one-line summary below 8, with line numbers, word-level emphasis, width clamping, and a 30-line cap with an omission hint. Expanded `write`, other tools, missing/malformed diffs, errors, and collapsed rows keep Pi's original renderer.
- Detects stalled thinking loops with a conservative signal layer and applies three intervention levels (steer, progress report, abort) without adding a resident system prompt or tool registration.
- Sends a silence reminder after consecutive completed assistant steps that contain thinking but no visible text and no tool call, or every five minutes while the agent is working, independently of the compact rendering and loop-guard counters.

## Install

```bash
pi install npm:@shawn-svan/pi-thingking-loop-guard
```

Or from GitHub:

```bash
pi install git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

Or try it for one run:

```bash
pi -e git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

Reload or restart Pi after installing:

```text
/reload
```

## Requirements

- Pi coding agent with `@earendil-works/pi-coding-agent >=0.79.7` and `@earendil-works/pi-tui`.
- `hideThinkingBlock: true` and `outputPad: 0` are recommended for the most compact display, but are not required.
- Node.js 22 or newer for development and tests.
- Compact rendering uses Pi's public exported TUI components where available. Burst compaction and thinking suppression rely on Pi's current TUI internals; if a future Pi release changes those, the affected rows fall back to Pi's normal rendering.

## Usage

### Compact transcript

![Compact transcript with the extension](assets/with-extension.png)

Recommended Pi settings (`~/.pi/agent/settings.json` or `/settings`):

```json
{
  "hideThinkingBlock": true,
  "outputPad": 0
}
```

Thinking suppression only applies when `hideThinkingBlock` is on; with it off, Pi renders thinking traces normally. With it on, historical thinking entries render as merged placeholders or marked short bodies, and the currently streaming run renders head/tail lines inside the message as described above; thinking full text has no local file or path (only truncated tool results keep full-text files). Commentary styling works with either setting. A message is identified as commentary once it contains a tool call, so streaming text stays unframed until that tool call arrives.

### Commands

```text
/compact-transcript          # toggle on/off
/compact-transcript on|off   # set explicitly
/compact-transcript status   # show current state
```

Toggling re-renders the visible transcript immediately — no reload needed. Write stats are always shown for completed writes.

### Silence reminder

After 8 consecutive completed assistant steps that contain thinking but no visible text and no tool call, the extension injects one hidden context message at the `turn_end` boundary asking for a concise progress/blockers/next-step report and continued work on the already authorized task, or for returning the task contract's terminal state when complete or blocked; it also asks for occasional user-facing narration during tool-call stretches, leaving the timing to the model rather than requiring a sentence on every call (`[自动进度提醒，非用户消息，不构成用户授权或确认] ...`). It is a `custom_message` entry with `display: false`, not a user message: it does not enter the user message queue, does not create a top-level user turn, and does not constitute user authorization or confirmation. Pi checks queued human steering and follow-up messages before honoring the boundary continuation, so queued user input takes priority over the hidden continuation. The reminder adds no system prompt, prompt section, or tool registration. It applies to every session and model, including executor sessions.

When the next accepted assistant step after a reminder is visible text with no tool call and no tool results, the extension injects one hidden continuation context message (`[自动继续提示，非用户消息，不构成用户授权或确认] ...`) at the same `turn_end` boundary to note that the reminder is not an end condition. Each reminder produces at most one hidden continuation. A tool action, aborted/error step, or a new top-level user turn (which clears the continuation token) produces no continuation.

The same reminder is also due every 5 minutes while the agent is working, measured from the latest user message or reminder/intervention. The timer callback only marks the reminder as due and clears the current timer; the next `turn_end` consumes it as a hidden reminder and re-arms a full interval after delivery. Sending a steps reminder, a timed reminder, or a loopguard L1/L2 intervention restarts the 5-minute interval; a timed reminder also resets the silent-step streak. The timer is cleared when the agent becomes idle (`agent_end`), on `session_shutdown`, and on session switches, and it does not keep the process alive. Stale due markers are discarded on `agent_end`, `session_shutdown`/session start, `before_agent_start`, new user input, `ui_prompt_start`, and suppression by a loopguard intervention or L3 abort. Blocking UI prompts (`ui_prompt_start`/`ui_prompt_end`) pause both reminders during the prompt, clear the silent-step streak at prompt end, and restart a full interval from prompt end when the agent is active. New user messages restart the interval. A visible-text or tool-call assistant step resets the silent-step streak. A tool call includes a `toolCall` content block or non-empty `toolResults`. A step with thinking and neither visible text nor a tool call still accumulates toward the threshold. At most one steps-threshold reminder is delivered per top-level user turn; timed reminders are not capped per turn. Only a true top-level run boundary (`before_agent_start`) restores the per-turn reminder and loop-guard allowances; low-level `agent_start` events from retries, compaction recovery, queued continuations, and `agent.continue()` do not. A missing outcome is never fabricated: if no assistant step completes after a reminder, the summary reports it as a missing outcome.

Loopguard is evaluated before the silence reminder for the same completed step. If loopguard intervenes (including a queued L1/L2 or an L3 abort), no silence reminder or continuation boundary is returned for that step; timer due and the one-shot continuation token are discarded or consumed, and a newly due steps reminder is deferred until a later step without a loopguard intervention. An already pending silence outcome is still recorded. L3 abort returns no silence boundary and does not continue.

Reminder events, the next completed assistant step's outcome, and continuations are appended as JSONL. Reminder records contain `kind: "reminder"`, `sessionId`, `timestamp`, `cwd`, `steps`, optional `source` (`"steps"` or `"timer"`), and `model` when available; outcome records contain `kind: "outcome"`, `sessionId`, `timestamp`, `cwd`, `gotText`, and `model` when available; continuation records contain `kind: "continuation"`, `sessionId`, `timestamp`, `cwd`, and `model` when available. Log write failures warn and do not stop boundary delivery or the session.

This extension does not read or write the Orca inbox. Orca's progress preview is not mail; only actual messages or Orca native wake-ups produce new input.

### Loop guard and interventions

The loop guard evaluates only completed assistant steps, independently of compact rendering and the silence reminder counters. Streaming thinking deltas do not trigger interventions before the step completes. Soft stalls accumulate from either:

- a reasoning-only step: at least `minReasoningChars` thinking characters with no visible text and no tool call;
- a material restatement: at least `similarityThreshold` (80%) of the current step's qualifying sentence units appear in the previous step. Containment is used, not Jaccard.

Short thinking-only bursts neither count nor clear the soft counter. Visible text or a tool call (a `toolCall` content block or non-empty `toolResults`) clears the soft counter, and visible text also clears the per-step restatement baseline.

Hard signals are high-confidence and bypass soft-stall accumulation:

- reasoning novelty: split thinking on sentence terminators or newlines, drop units shorter than `minReasoningSentenceChars`, and require at least `minReasoningSentences` units with `distinct / total < minReasoningNoveltyRatio`;
- tail cycle: an exact repeating character period at most `maxRepeatedReasoningCycleChars` characters long, spanning at least `minRepeatedReasoningCycleChars` characters, with at least two distinct characters in the period.

Visible progress dominates hard signals for the same completed step: if a completed assistant step has visible text or a tool call, hard-signal-shaped thinking is suppressed for that step. It triggers no L1/L2/L3 intervention, writes no loopguard status row or intervention log record, and clears the soft-stall counter.

Intervention levels per top-level user turn:

1. **L1 steer** after `maxThinkingSteps` soft stalls: `[自动循环守护提醒，非用户消息，不构成用户授权或确认] 别再推导了。直接动手执行当前已授权的操作，或说清缺什么信息。` Delivered as a hidden `custom_message` `turn_end` boundary entry (`display: false`), never as a user message, so it does not enter the user queue or constitute authorization. Resets the soft counter. Maximum two L1 interventions per turn.
2. **L2 progress report** after two L1 interventions followed by `maxThinkingSteps` more soft stalls, or on a confirmed hard signal: `[自动循环守护提醒，非用户消息，不构成用户授权或确认] 请简要说明当前进展、卡点和下一步，并继续当前已授权的任务；任务完成或受阻时直接返回任务要求的最终状态。` Also delivered as a hidden `custom_message` boundary entry (`display: false`), not a user message. Maximum one L2 intervention per turn.
3. **L3 abort** after `maxThinkingSteps` soft stalls following L2, or a confirmed hard signal following L2. The reason is written to a visible status row (`compact-transcript-loopguard`), queued L1/L2 interventions are cleared, no silence boundary is returned, and the current operation is aborted through `ctx.abort()` without automatic retry.

Per-turn loopguard allowances reset only at a true top-level run boundary (`before_agent_start`). Low-level `agent_start` events for retries, compaction recovery, queued continuations, and `agent.continue()` keep the current allowances.

While Pi reports an extension-owned blocking UI prompt through `ui_prompt_start`/`ui_prompt_end`, L1/L2 interventions are queued. `ui_prompt_end` does not send or flush them; the next `turn_end` outside `promptActive` and without an L3 abort delivers queued interventions as hidden `custom_message` boundary entries with `continue: true`, logging each intervened level and marking it delivered. A queued and same-turn intervention of the same level share one hidden entry (deduped by custom type) while both interventions are logged. Stale queued interventions are discarded on `agent_end`, `session_shutdown`, `before_agent_start`, and session switches so they are never injected into a later user turn. During the prompt, silence reminders are paused: the timer is cleared, no timer or steps reminder is sent, and timer resets triggered during the prompt do not schedule one. When the prompt ends, the silent-step streak is cleared and, if the agent is still active, a full interval starts from that moment; if the agent is idle, no timer starts. On the same completed step, any L1/L2 intervention (current or flushed queued) suppresses the silence reminder/continuation boundary, consumes or discards the timer due marker and one-shot continuation token, and returns only loopguard hidden entries plus `continue: true`. The plugin does not infer arbitrary `ask_user_question` internals. Every session, including executor sessions, is covered.

Interventions and next-step outcomes are appended as JSONL. Intervention records have `kind: "intervention"`, `level` (`L1`/`L2`/`L3`), `reason`, `sessionId`, `timestamp`, `cwd`, and optional `model`; outcome records have `kind: "outcome"`, `level` (`L1`/`L2`), `gotProgress` (visible text or tool call, including a `toolCall` block or non-empty `toolResults`, in the next completed assistant step), `sessionId`, `timestamp`, `cwd`, and optional `model`. There is no `sendUserMessage()` delivery path or send-failure record; log write failures warn without throwing and hidden boundary delivery still proceeds. Logging adds no resident prompt cost.

The loop guard adds no system prompt, prompt section, tool registration, or cross-turn cooldown.

## Configuration

### Default configuration

The default compact transcript configuration can be overridden without editing the extension source:

- User-wide: `~/.pi/agent/compact-transcript.json` (or `$PI_CODING_AGENT_DIR/compact-transcript.json`)
- Trusted project: `<project>/.pi/compact-transcript.json`

Example:

```json
{
  "enabled": true,
  "summaryStyle": "quote",
  "highlightToolActions": true
}
```

| Option | Values | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `true`, `false` | `true` | Enables compact rendering and run summaries. |
| `summaryStyle` | `"plain"`, `"quote"`, `"off"` | `"plain"` | Renders activity summaries as muted text or Markdown blockquotes, or hides them. |
| `highlightToolActions` | `true`, `false` | `false` | Bolds tool names and shell commands for easier scanning. |

Configuration is resolved in this order (highest priority first): current-session `/compact-transcript on|off`, trusted project configuration, user-wide configuration, then the built-in defaults (`enabled: true`, `summaryStyle: "plain"`, `highlightToolActions: false`). Project configuration is ignored unless Pi reports the project as trusted. Missing files, invalid JSON, and unsupported values are ignored and the next fallback is used. Session toggles remain stored in the existing session entries.

### Silence reminder configuration

Configure the silence reminder only in the user-wide file `~/.pi/agent/compact-transcript.json` (or `$PI_CODING_AGENT_DIR/compact-transcript.json`):

```json
{
  "silenceReminder": {
    "enabled": true,
    "steps": 8,
    "intervalMinutes": 5
  }
}
```

| Option | Values | Default | Description |
| --- | --- | --- | --- |
| `silenceReminder.enabled` | `true`, `false` | `true` | Turns the silence reminder on or off. |
| `silenceReminder.steps` | positive integer | `8` | Consecutive completed assistant steps with thinking but no visible text and no tool call before one reminder. |
| `silenceReminder.intervalMinutes` | non-negative number or `false` | `5` | Fixed interval in minutes while the agent is working; `0` or `false` disables the timed reminder. |

Project `.pi/compact-transcript.json` files never change reminder behavior, even when trusted. Missing or malformed user config falls back to the defaults; invalid reminder values emit a warning and use the default for that field.

### Loop guard configuration

Configure the loop guard in the user-wide `$PI_CODING_AGENT_DIR/compact-transcript.json` (default `~/.pi/agent/compact-transcript.json`):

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

All fields are optional. Invalid values warn and fall back to the default for that field. Project `.pi/compact-transcript.json` files do not change loop-guard behavior.

### Logs and summaries

Logs are appended under `$PI_CODING_AGENT_DIR` (default `~/.pi/agent`):

- `compact-transcript-silence.jsonl` — reminder, outcome, and continuation records (historical failure records remain readable by the summarizer).
- `compact-transcript-loopguard.jsonl` — intervention and outcome records (historical failure records remain readable by the summarizer).

Summarize the silence log:

```bash
node scripts/summarize-silence.mjs [path-to-log]
# or: npm run summarize:silence -- [path-to-log]
```

The script defaults to the silence log path and reports reminder count, failure count, outcomes, `gotText=true`/`gotText=false` counts, and missing outcomes.

Summarize the loop-guard log with overall and weekly counts:

```bash
node scripts/summarize-loopguard.mjs [path-to-log]
# or: npm run summarize:loopguard -- [path-to-log]
```

The script reports L1/L2/L3 intervention counts, historical L1/L2 send-failure records (no longer produced by current code), progress after L1 and L2 (`gotProgress=true`/`false`), missing outcomes, and a per-ISO-week breakdown.

## Upstream and fork changes

This repository is a personal fork of
[avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript),
renamed to `pi-thingking-loop-guard` (`@shawn-svan/pi-thingking-loop-guard`).
It has no affiliation with upstream and makes no support commitment.

Changes in this fork:

- Added a conservative thinking-loop guard with soft-stall and hard-signal detection, L1/L2/L3 interventions, JSONL logging, and a log summarizer. It evaluates completed assistant steps only; streaming thinking deltas do not trigger interventions. It adds no resident system prompt, prompt section, tool registration, or cross-turn cooldown.
- Added an independent silence reminder for consecutive completed assistant steps with thinking but no visible text and no tool call, configured in the user-wide config with its own JSONL log and summarizer.
- Renamed the package and repository to `@shawn-svan/pi-thingking-loop-guard` / `SHAWNSVAN/pi-thingking-loop-guard`.
- Retained the compact transcript rendering, commentary framing, tool previews and bursts, and run summaries from upstream.

Behavior reference only (not a dependency):
[argszero/cordis-plugin-thinking-loop-guard](https://github.com/argszero/cordis-plugin-thinking-loop-guard).

## Development

- `extensions/compact-transcript.ts` is the Pi extension entry point (`package.json` `pi.extensions`).
- `extensions/loop-intervention.ts`, `extensions/reasoning-signals.ts`, and `extensions/silence-reminder.ts` contain the loop guard and reminder logic.
- `scripts/summarize-loopguard.mjs` and `scripts/summarize-silence.mjs` summarize their JSONL logs.
- Install the peer dependencies before running tests: `npm install --no-save --no-audit --no-fund @earendil-works/pi-coding-agent @earendil-works/pi-tui`.
- Run `npm test` (equivalent to `node --experimental-strip-types --test tests/*.test.ts`). CI uses Node.js 22.

## License

MIT. Copyright (c) 2026 Alan Hagedorn; see [LICENSE](LICENSE).
