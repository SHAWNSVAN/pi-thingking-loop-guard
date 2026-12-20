# pi-thingking-loop-guard

A compact transcript extension for [pi](https://pi.dev). 

## With the extension

<img width="2131" height="552" alt="With the extension" src="assets/with-extension.png" />

## Without the extension

<img width="2135" height="1275" alt="image" src="https://github.com/user-attachments/assets/b6fe8d3b-9170-435c-b353-98a6aa84fe7b" />

What it does:

- Highlights agent commentary with an accent-colored left rail and a blank line before the tools below it, preserving Markdown formatting. Final answers stay unframed.
- Collapses every tool call/result into a dimmed one-line preview with a status diamond: blinking gray `◆` while running, green on success, red on failure. Failed previews retain higher-contrast text. Durations show at a second or longer.
- Consecutive uses of the same tool coalesce into a single row, e.g. `◆ 4× read src/foo.ts {12 lines · 8s}`. Edit and write previews show git-style counts such as `{+3/-1}` and `{+42/-0}` with additions in green and deletions in red; no diff content is rendered. Failed tools always get their own visible row.
- Each agent run ends with a one-line summary, e.g. `Read 6 files, edited 2, ran 3 commands, 1 failed · 42s`.
- Suppresses `Thinking...` markers when thinking is hidden.
- Works with custom/external tools from other extensions; unknown tools preview their most meaningful string argument (command, code, query, path, url, ...) instead of raw JSON.
- Expanded tool output still uses pi's original renderer, so pi's normal tool expansion works when details matter.
- Detects stalled thinking loops with a conservative signal layer and applies three intervention levels (steer, progress report, abort) without adding a resident system prompt.

## Install

```bash
pi install npm:@shawsvan/pi-thingking-loop-guard
```

Or from GitHub:

```bash
pi install git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

Or try it for one run:

```bash
pi -e git:github.com/SHAWNSVAN/pi-thingking-loop-guard
```

Reload or restart pi after installing:

```text
/reload
```

## Recommended settings

Works best with hidden thinking and no output padding — set in `~/.pi/agent/settings.json` or via `/settings`:

```json
{
  "hideThinkingBlock": true,
  "outputPad": 0
}
```

Thinking suppression only applies when `hideThinkingBlock` is on; with it off, pi renders thinking traces normally. Commentary styling works with either setting. A message is identified as commentary once it contains a tool call, so streaming text stays unframed until that tool call arrives.

## Default configuration

The default can be overridden without editing the extension source:

- User-wide: `~/.pi/agent/compact-transcript.json`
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
| `summaryStyle` | `"plain"`, `"quote"`, `"off"` | `"plain"` | Renders activity summaries as muted text or Markdown blockquotes, or hides them. |
| `highlightToolActions` | `true`, `false` | `false` | Bolds tool names and shell commands for easier scanning. |

Configuration is resolved in this order (highest priority first): current-session `/compact-transcript on|off`, trusted project configuration, user-wide configuration, then the built-in defaults (`enabled: true`, `summaryStyle: "plain"`, `highlightToolActions: false`). Project configuration is ignored unless Pi reports the project as trusted. Missing files, invalid JSON, and unsupported values are ignored and the next fallback is used. Session toggles remain stored in the existing session entries, and legacy mode values remain supported.

## Silence reminder

After 8 consecutive completed assistant steps that contain thinking but no visible text, the extension sends one steer message asking for progress, blockers, and next step (`请汇报当前进展、卡点、下一步。`). The reminder adds no system prompt, prompt section, or tool registration. It applies to every session and model, including executor sessions.

Configure it only in the user-wide file `~/.pi/agent/compact-transcript.json` (or `$PI_CODING_AGENT_DIR/compact-transcript.json`):

```json
{
  "silenceReminder": {
    "enabled": true,
    "steps": 8
  }
}
```

| Option | Values | Default | Description |
| --- | --- | --- | --- |
| `silenceReminder.enabled` | `true`, `false` | `true` | Turns the silence reminder on or off. |
| `silenceReminder.steps` | positive integer | `8` | Consecutive thinking-only assistant steps before one reminder. |

Project `.pi/compact-transcript.json` files never change reminder behavior, even when trusted. Missing or malformed user config falls back to the defaults; invalid reminder values emit a warning and use the default for that field.

A visible-text assistant step resets the silent-step streak. At most one reminder is sent per top-level user turn; the injected steer message does not count as a new top-level turn or restore the allowance. The next top-level user prompt restores the allowance for that turn. A missing outcome is never fabricated: if no assistant step completes after a reminder, the summary reports it as a missing outcome.

Reminder events and the next completed assistant step's outcome are appended as JSONL to `$PI_CODING_AGENT_DIR/compact-transcript-silence.jsonl` (default `~/.pi/agent/compact-transcript-silence.jsonl`). Reminder records contain `kind: "reminder"`, `sessionId`, `timestamp`, `cwd`, `steps`, and `model` when available; outcome records contain `kind: "outcome"`, `sessionId`, `timestamp`, `cwd`, `gotText`, and `model` when available. Log write failures warn and do not stop the reminder or session.

Summarize the log with:

```bash
node scripts/summarize-silence.mjs [path-to-log]
# or: npm run summarize:silence -- [path-to-log]
```

The script defaults to the log path above and reports reminder count, outcomes, `gotText=true`/`gotText=false` counts, and missing outcomes.

## Loop guard and interventions

The loop guard watches completed assistant steps and streaming thinking independently of the compact rendering and silence reminder counters. Soft stalls accumulate from either:

- a reasoning-only step: at least `minReasoningChars` thinking characters with no visible text and no tool call;
- a material restatement: at least `similarityThreshold` (80%) of the current step's qualifying sentence units appear in the previous step. Containment is used, not Jaccard.

Short thinking-only bursts neither count nor clear the soft counter. Visible text or a tool call clears the soft counter, and visible text also clears the per-step restatement baseline.

Hard signals are high-confidence and bypass soft-stall accumulation:

- reasoning novelty: split thinking on sentence terminators or newlines, drop units shorter than `minReasoningSentenceChars`, and require at least `minReasoningSentences` units with `distinct / total < minReasoningNoveltyRatio`;
- tail cycle: an exact repeating character period at most `maxRepeatedReasoningCycleChars` characters long, spanning at least `minRepeatedReasoningCycleChars` characters, with at least two distinct characters in the period.

Stream updates only collect a provisional hard-signal candidate; confirmation and intervention happen when the assistant step completes, so a repetitive early prefix that recovers does not abort useful thinking.

Visible progress dominates hard signals for the same completed step: if a completed assistant step has visible text or a tool call, hard-signal-shaped thinking is suppressed for that step. It triggers no L1/L2/L3 intervention, writes no loopguard status row or intervention log record, and clears the soft-stall counter.

Intervention levels per top-level user turn:

1. **L1 steer** after `maxThinkingSteps` soft stalls: `别再推导了。直接动手，或说清缺什么信息。` Resets the soft counter. Maximum two L1 interventions per turn.
2. **L2 progress report** after two L1 interventions followed by `maxThinkingSteps` more soft stalls, or on a confirmed hard signal: `停。先报：进展、卡点、下一步。报完再继续。` Maximum one L2 intervention per turn.
3. **L3 abort** after `maxThinkingSteps` soft stalls following L2, or a confirmed hard signal following L2. The reason is written to a visible status row (`compact-transcript-loopguard`) and the current operation is aborted through `ctx.abort()` without automatic retry.

While Pi reports an extension-owned blocking UI prompt through `ui_prompt_start`/`ui_prompt_end`, L1/L2 messages are queued and flushed when the prompt ends. The plugin does not infer arbitrary `ask_user_question` internals. Every session, including executor sessions, is covered.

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

Interventions and next-step outcomes are appended as JSONL to `$PI_CODING_AGENT_DIR/compact-transcript-loopguard.jsonl`. Intervention records have `kind: "intervention"`, `level` (`L1`/`L2`/`L3`), `reason`, `sessionId`, `timestamp`, `cwd`, and optional `model`; outcome records have `kind: "outcome"`, `level` (`L1`/`L2`), `gotProgress` (visible text or tool call in the next completed assistant step), `sessionId`, `timestamp`, `cwd`, and optional `model`. Logging adds no resident prompt cost.

Summarize the log with overall and weekly counts:

```bash
node scripts/summarize-loopguard.mjs [path-to-log]
# or: npm run summarize:loopguard -- [path-to-log]
```

The script reports L1/L2/L3 intervention counts, progress after L1 and L2 (`gotProgress=true`/`false`), missing outcomes, and a per-ISO-week breakdown.

## Commands

```text
/compact-transcript          # toggle on/off
/compact-transcript on|off   # set explicitly
/compact-transcript status   # show current state
```

Toggling re-renders the visible transcript immediately — no reload needed. Write stats are always shown for completed writes. Pre-0.5 mode names (`balanced`, `aggressive`, `debug`, `disabled`) are accepted as legacy aliases for `on`/`off`.

## Notes

This extension changes display and adds the optional silence reminder plus the loop guard interventions — tool execution is still handled by pi and any other extensions that registered or override tools. The loop guard adds no system prompt, prompt section, tool registration, or cross-turn cooldown.

Compact rendering uses pi's public exported TUI components where available. Burst compaction and thinking suppression rely on pi's current TUI internals; if a future pi release changes those, the affected rows fall back to pi's normal rendering.

## Acknowledgments

- [argszero/cordis-plugin-thinking-loop-guard](https://github.com/argszero/cordis-plugin-thinking-loop-guard) — behavior reference only; not a dependency.
- [avhagedorn/pi-compact-transcript](https://github.com/avhagedorn/pi-compact-transcript) — upstream project this fork is based on.
