import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import {
	beginTopLevelLoopguardTurn,
	createLoopguardInterventionEntry,
	createLoopguardState,
	flushQueuedInterventions,
	L1_STEER_MESSAGE,
	L2_REPORT_MESSAGE,
	LOOPGUARD_L1_CUSTOM_TYPE,
	LOOPGUARD_L2_CUSTOM_TYPE,
	LOOPGUARD_STATUS_KEY,
	markInterventionDelivered,
	processLoopguardStep,
	setLoopguardPromptActive,
} from "../extensions/loop-intervention.ts";
import { DEFAULT_REASONING_SIGNAL_CONFIG } from "../extensions/reasoning-signals.ts";
import { SILENCE_REMINDER_MESSAGE } from "../extensions/silence-reminder.ts";
import {
	formatLoopguardSummary,
	resolveLoopguardLogPath,
	summarizeLoopguardJsonl,
} from "../scripts/summarize-loopguard.mjs";
import { harness } from "./helpers.ts";

const root = mkdtempSync(join(tmpdir(), "compact-transcript-loopguard-"));
const agentDir = join(root, "agent");
const projectDir = join(root, "project");
mkdirSync(agentDir, { recursive: true });
mkdirSync(join(projectDir, ".pi"), { recursive: true });
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

const configPath = join(agentDir, "compact-transcript.json");
const logPath = join(agentDir, "compact-transcript-loopguard.jsonl");
const silenceLogPath = join(agentDir, "compact-transcript-silence.jsonl");
const scriptPath = fileURLToPath(new URL("../scripts/summarize-loopguard.mjs", import.meta.url));

after(() => {
	if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	rmSync(root, { recursive: true, force: true });
});

const config = { ...DEFAULT_REASONING_SIGNAL_CONFIG };

function longReasoning(tag: string, count = 30): string {
	const lines: string[] = [];
	for (let i = 0; i < count; i++) {
		lines.push(
			`${tag} pass ${i} inspects module ${i} and verifies invariant ${i} against requirement ${i} with concrete checks.`,
		);
	}
	return lines.join("\n");
}

function step(thinking: string, extra: { visibleText?: string; toolCall?: boolean } = {}) {
	const content: any[] = [{ type: "thinking", thinking }];
	if (extra.visibleText) content.push({ type: "text", text: extra.visibleText });
	if (extra.toolCall) content.push({ type: "toolCall", id: "call-1", name: "read", arguments: {} });
	return { visibleText: Boolean(extra.visibleText), hasToolCall: Boolean(extra.toolCall), thinking, content };
}

function setUserConfig(value: unknown): void {
	rmSync(configPath, { force: true });
	if (value !== undefined) writeFileSync(configPath, JSON.stringify(value));
}

function clearLogs(): void {
	rmSync(logPath, { force: true });
	rmSync(silenceLogPath, { force: true });
}

function readLog(path = logPath): any[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

async function start(userConfig: unknown = { silenceReminder: { enabled: false } }) {
	setUserConfig(userConfig);
	clearLogs();
	const h = harness();
	await h.startSession();
	return h;
}

const boundaryHistory = new WeakMap<object, any[]>();

async function emitStep(h: ReturnType<typeof harness>, content: unknown, extra: Record<string, unknown> = {}) {
	const result = await h.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		message: {
			role: "assistant",
			content,
			provider: "test-provider",
			model: "test-model",
			...extra,
		},
	});
	const history = boundaryHistory.get(h) ?? [];
	history.push(result);
	boundaryHistory.set(h, history);
	return result;
}

function boundaryEntriesOfType(h: ReturnType<typeof harness>, customType: string) {
	return (boundaryHistory.get(h) ?? [])
		.flatMap((result) => (Array.isArray(result?.entries) ? result.entries : []))
		.filter((entry: any) => entry?.customType === customType);
}

function l1Entries(h: ReturnType<typeof harness>) {
	return boundaryEntriesOfType(h, LOOPGUARD_L1_CUSTOM_TYPE);
}

function l2Entries(h: ReturnType<typeof harness>) {
	return boundaryEntriesOfType(h, LOOPGUARD_L2_CUSTOM_TYPE);
}

function entriesOfType(result: any, customType: string) {
	return (Array.isArray(result?.entries) ? result.entries : []).filter(
		(entry: any) => entry?.customType === customType,
	);
}

const thinkingContent = (text: string) => [{ type: "thinking", thinking: text }];
const visibleContent = (text: string) => [{ type: "text", text }];

test("intervention messages are explicit non-user reminders and entries are hidden custom messages", () => {
	for (const message of [L1_STEER_MESSAGE, L2_REPORT_MESSAGE]) {
		assert.ok(!message.startsWith("停"));
		assert.ok(message.startsWith("[自动循环守护提醒，非用户消息，不构成用户授权或确认]"));
		assert.ok(!message.includes("无需等待确认"));
	}
	assert.match(L1_STEER_MESSAGE, /直接动手/);
	assert.match(L1_STEER_MESSAGE, /缺什么信息/);
	assert.match(L2_REPORT_MESSAGE, /进展/);
	assert.match(L2_REPORT_MESSAGE, /卡点/);
	assert.match(L2_REPORT_MESSAGE, /下一步/);
	assert.match(L2_REPORT_MESSAGE, /已授权/);
	assert.match(L2_REPORT_MESSAGE, /最终状态/);
	assert.deepEqual(createLoopguardInterventionEntry("L1"), {
		type: "custom_message",
		customType: LOOPGUARD_L1_CUSTOM_TYPE,
		content: L1_STEER_MESSAGE,
		display: false,
	});
	assert.deepEqual(createLoopguardInterventionEntry("L2"), {
		type: "custom_message",
		customType: LOOPGUARD_L2_CUSTOM_TYPE,
		content: L2_REPORT_MESSAGE,
		display: false,
	});
});

test("pure state machine escalates L1 to L2 to L3 and enforces per-turn caps", () => {
	const state = createLoopguardState();
	let counter = 0;
	const stall = () => step(longReasoning(`Escalation ${counter++}`));

	let result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, undefined);
	result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, undefined);
	result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, "L1");
	assert.equal(result.intervention?.message, L1_STEER_MESSAGE);
	assert.equal(result.intervention?.queued, false);
	assert.equal(state.softStalls, 0);
	assert.equal(state.l1Count, 1);

	for (let i = 0; i < 3; i++) result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, "L1");
	assert.equal(state.l1Count, 2);

	result = { intervention: undefined };
	for (let i = 0; i < 3; i++) result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, "L2");
	assert.equal(result.intervention?.message, L2_REPORT_MESSAGE);
	assert.equal(state.l2Count, 1);

	result = { intervention: undefined };
	for (let i = 0; i < 3; i++) result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, "L3");
	assert.equal(state.aborted, true);

	result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention, undefined, "an aborted turn does not fire again");

	beginTopLevelLoopguardTurn(state);
	assert.equal(state.aborted, false);
	assert.equal(state.l1Count, 0);
	result = { intervention: undefined };
	for (let i = 0; i < 3; i++) result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, "L1", "new top-level turn restores the L1 allowance");
});

test("soft counter ignores short bursts, clears on progress, and resets restatement baseline", () => {
	const state = createLoopguardState();
	let counter = 0;
	const stall = () => step(longReasoning(`Progress ${counter++}`));

	processLoopguardStep(state, stall(), config);
	processLoopguardStep(state, stall(), config);
	assert.equal(state.softStalls, 2);
	const shortBurst = processLoopguardStep(state, step("A short burst."), config);
	assert.equal(shortBurst.softReason, undefined);
	assert.equal(state.softStalls, 2, "short bursts neither count nor clear");

	processLoopguardStep(state, step(longReasoning("Progress visible"), { visibleText: "Done for now." }), config);
	assert.equal(state.softStalls, 0);
	assert.equal(state.previousThinking, undefined);

	let result = processLoopguardStep(state, stall(), config);
	result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention, undefined, "visible progress reset the previous stalls");
	result = processLoopguardStep(state, stall(), config);
	assert.equal(result.intervention?.level, "L1");

	processLoopguardStep(state, stall(), config);
	processLoopguardStep(state, step(longReasoning("Tool progress"), { toolCall: true }), config);
	assert.equal(state.softStalls, 0, "a tool call clears the soft counter");
});

test("visible progress suppresses hard signals and clears the soft counter", () => {
	const state = createLoopguardState();
	const cycle = "abc".repeat(100);
	processLoopguardStep(state, step(longReasoning("Stall before text")), config);
	processLoopguardStep(state, step(longReasoning("Stall before text 2")), config);
	assert.equal(state.softStalls, 2);

	const withText = processLoopguardStep(state, step(cycle, { visibleText: "Progress" }), config);
	assert.equal(withText.hardReason, undefined);
	assert.equal(withText.intervention, undefined);
	assert.equal(state.softStalls, 0);

	processLoopguardStep(state, step(longReasoning("Stall before tool")), config);
	processLoopguardStep(state, step(longReasoning("Stall before tool 2")), config);
	assert.equal(state.softStalls, 2);

	const withTool = processLoopguardStep(state, step(cycle, { toolCall: true }), config);
	assert.equal(withTool.hardReason, undefined);
	assert.equal(withTool.intervention, undefined);
	assert.equal(state.softStalls, 0);

	state.l2Count = 1;
	state.softStalls = 2;
	const afterL2 = processLoopguardStep(state, step(cycle, { visibleText: "Still progress" }), config);
	assert.equal(afterL2.hardReason, undefined);
	assert.equal(afterL2.intervention, undefined);
	assert.equal(state.aborted, false);
	assert.equal(state.softStalls, 0);
});

test("hard signals trigger L2 directly and L3 after L2 without automatic retry", () => {
	const state = createLoopguardState();
	const hard = step("abc".repeat(100));
	const result = processLoopguardStep(state, hard, config);
	assert.equal(result.hardReason, "tail-cycle");
	assert.equal(result.intervention?.level, "L2", "hard signal skips L1");
	assert.equal(result.intervention?.message, L2_REPORT_MESSAGE);
	const second = processLoopguardStep(state, hard, config);
	assert.equal(second.intervention?.level, "L3");
	assert.equal(state.aborted, true);

	const afterAbort = processLoopguardStep(state, hard, config);
	assert.equal(afterAbort.intervention, undefined);
});

test("interventions queue while a UI prompt is active and flush on prompt end", () => {
	const state = createLoopguardState();
	setLoopguardPromptActive(state, true);
	let result;
	for (let i = 0; i < 3; i++) {
		result = processLoopguardStep(state, step(longReasoning(`Queued ${i}`)), config);
	}
	assert.equal(result?.intervention?.level, "L1");
	assert.equal(result?.intervention?.queued, true);
	assert.equal(state.pendingMessages.length, 1);
	assert.deepEqual(flushQueuedInterventions(state), [{ level: "L1", reason: "reasoning-only" }]);
	assert.equal(state.pendingMessages.length, 0);
	flushQueuedInterventions(state);
	state.pendingMessages.push({ level: "L2", reason: "stale" });
	beginTopLevelLoopguardTurn(state);
	assert.equal(state.pendingMessages.length, 0, "new top-level turn discards stale queued interventions");
	markInterventionDelivered(state, "L1");
	const outcome = processLoopguardStep(state, step(longReasoning("Queued outcome")), config);
	assert.deepEqual(outcome.outcomes, [{ level: "L1", gotProgress: false }]);
});

test("hard-signal-shaped thinking with text or a tool call is progress end-to-end", async () => {
	const h = await start();
	try {
		await h.emit("agent_start");
		const cycle = "abc".repeat(100);
		await emitStep(h, [...thinkingContent(cycle), ...visibleContent("Fixed the issue.")]);
		await emitStep(h, [
			...thinkingContent(cycle),
			{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
		]);
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(h.aborts, 0);
		assert.equal(
			h.statuses.filter(
				(entry) => entry.key === LOOPGUARD_STATUS_KEY && entry.text !== undefined,
			).length,
			0,
		);
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);

		await emitStep(h, thinkingContent(longReasoning("After progress 1")));
		await emitStep(h, thinkingContent(longReasoning("After progress 2")));
		assert.equal(h.sentUserMessages.length, 0, "progress cleared the soft stall counter");
		const l1Boundary = await emitStep(h, thinkingContent(longReasoning("After progress 3")));
		assert.equal(l1Boundary?.continue, true);
		assert.deepEqual(entriesOfType(l1Boundary, LOOPGUARD_L1_CUSTOM_TYPE), [createLoopguardInterventionEntry("L1")]);
		assert.equal(h.sentUserMessages.length, 0, "loopguard interventions use hidden boundaries, not user messages");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("hard signal detection is applied at the completed step", async () => {
	const h = await start();
	try {
		await h.emit("agent_start");
		const cycle = "abc".repeat(100);
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_delta", delta: cycle },
			message: { role: "assistant", content: [{ type: "thinking", thinking: cycle }] },
		});
		assert.equal(h.sentUserMessages.length, 0, "thinking updates must not intervene");
		assert.equal(h.aborts, 0);

		await emitStep(h, thinkingContent(longReasoning("Recovered")));
		assert.equal(h.sentUserMessages.length, 0, "resolved prefix is not confirmed");
		assert.equal(h.aborts, 0);

		const l2Boundary = await emitStep(h, thinkingContent(cycle));
		assert.equal(l2Boundary?.continue, true);
		assert.deepEqual(entriesOfType(l2Boundary, LOOPGUARD_L2_CUSTOM_TYPE), [createLoopguardInterventionEntry("L2")]);
		assert.equal(h.sentUserMessages.length, 0, "L2 report is a hidden boundary, not a user message");

		const abortBoundary = await emitStep(h, thinkingContent(cycle));
		assert.equal(abortBoundary, undefined, "L3 abort returns no boundary");
		assert.equal(h.aborts, 1);
		assert.ok(
			h.statuses.some(
				(entry) =>
					entry.key === LOOPGUARD_STATUS_KEY &&
					typeof entry.text === "string" &&
					entry.text.includes("L3 abort") &&
					entry.text.includes("tail-cycle"),
			),
		);
		const interventions = readLog().filter((record) => record.kind === "intervention");
		assert.deepEqual(
			interventions.map((record) => record.level),
			["L2", "L3"],
		);

		await emitStep(h, thinkingContent(cycle));
		assert.equal(h.aborts, 1, "no automatic retry or repeated abort");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("queued L1 waits for the next non-prompt turn_end, then delivers hidden boundary and logs progress", async () => {
	const h = await start();
	try {
		await h.emit("agent_start");
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
		for (let i = 0; i < 3; i++) await emitStep(h, thinkingContent(longReasoning(`Prompt ${i}`)));
		assert.equal(h.sentUserMessages.length, 0, "queued while prompt is active");
		assert.equal(l1Entries(h).length, 0, "queued intervention is not delivered during prompt");
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);

		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
		assert.equal(h.sentUserMessages.length, 0, "prompt end does not send user messages");
		assert.equal(l1Entries(h).length, 0, "prompt end does not flush hidden boundaries");
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);

		const queuedBoundary = await emitStep(h, thinkingContent("Short follow-up."));
		assert.equal(queuedBoundary?.continue, true);
		assert.deepEqual(entriesOfType(queuedBoundary, LOOPGUARD_L1_CUSTOM_TYPE), [
			createLoopguardInterventionEntry("L1"),
		]);
		assert.equal(h.sentUserMessages.length, 0);
		let records = readLog();
		assert.equal(records.length, 1);
		assert.equal(records[0].kind, "intervention");
		assert.equal(records[0].level, "L1");
		assert.equal(records[0].reason, "reasoning-only");
		assert.equal(records[0].sessionId, "test-session");
		assert.deepEqual(records[0].model, { provider: "test-provider", id: "test-model" });

		await emitStep(h, visibleContent("I fixed the issue."));
		records = readLog();
		assert.equal(records.length, 2);
		assert.equal(records[1].kind, "outcome");
		assert.equal(records[1].level, "L1");
		assert.equal(records[1].gotProgress, true);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("hard signal queues L2 while prompt is active and delivers hidden boundary only on next turn_end", async () => {
	const h = await start();
	try {
		await h.emit("agent_start");
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "confirm" });
		const cycle = "xyz".repeat(100);
		const promptStepBoundary = await emitStep(h, thinkingContent(cycle));
		assert.equal(promptStepBoundary, undefined, "no loopguard boundary while prompt is active");
		assert.equal(h.sentUserMessages.length, 0);
		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "confirm" });
		assert.equal(h.sentUserMessages.length, 0, "prompt end must not send queued L2 as a user message");
		assert.equal(l2Entries(h).length, 0);
		const queuedBoundary = await emitStep(h, thinkingContent("Short follow-up."));
		assert.equal(queuedBoundary?.continue, true);
		assert.deepEqual(entriesOfType(queuedBoundary, LOOPGUARD_L2_CUSTOM_TYPE), [
			createLoopguardInterventionEntry("L2"),
		]);
		assert.equal(h.sentUserMessages.length, 0);
		const interventions = readLog().filter((record) => record.kind === "intervention");
		assert.equal(interventions.length, 1);
		assert.equal(interventions[0].level, "L2");
		assert.equal(interventions[0].reason, "tail-cycle");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("L1/L2/L3 escalation works end-to-end and logs outcomes after L1 and L2", async () => {
	const h = await start();
	let counter = 0;
	const stall = () => emitStep(h, thinkingContent(longReasoning(`E2E ${counter++}`)));
	try {
		await h.emit("agent_start");
		for (let i = 0; i < 3; i++) await stall();
		assert.equal(l1Entries(h).at(-1)?.content, L1_STEER_MESSAGE);
		assert.equal(l1Entries(h).at(-1)?.display, false);

		await emitStep(h, visibleContent("Progress after the first steer."));
		let records = readLog();
		assert.equal(records.at(-1)?.kind, "outcome");
		assert.equal(records.at(-1)?.level, "L1");
		assert.equal(records.at(-1)?.gotProgress, true);

		for (let i = 0; i < 3; i++) await stall();
		for (let i = 0; i < 3; i++) await stall();
		assert.equal(l2Entries(h).at(-1)?.content, L2_REPORT_MESSAGE);
		assert.equal(l2Entries(h).at(-1)?.display, false);
		assert.equal(h.sentUserMessages.length, 0);

		await stall();
		records = readLog();
		assert.equal(records.at(-1)?.kind, "outcome");
		assert.equal(records.at(-1)?.level, "L2");
		assert.equal(records.at(-1)?.gotProgress, false);

		for (let i = 0; i < 2; i++) await stall();
		assert.equal(h.aborts, 1);
		const levels = readLog()
			.filter((record) => record.kind === "intervention")
			.map((record) => record.level);
		assert.deepEqual(levels, ["L1", "L1", "L2", "L3"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("silence reminder and loop guard counters remain independent", async () => {
	const h = await start({ silenceReminder: { enabled: true, steps: 2 } });
	try {
		await h.emit("agent_start");
		const toolStep = [...thinkingContent("Short thought."), { type: "toolCall", id: "c1", name: "read", arguments: {} }];
		await emitStep(h, toolStep);
		await emitStep(h, toolStep);
		assert.equal(h.sentUserMessages.length, 0, "thinking plus tool calls are progress for the silence reminder");
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);

		await emitStep(h, thinkingContent("Short thought."));
		const reminderBoundary = await emitStep(h, thinkingContent("Short thought."));
		assert.equal(h.sentUserMessages.length, 0, "silence reminder is a hidden boundary, not a user message");
		assert.equal(reminderBoundary?.continue, true);
		assert.equal(reminderBoundary?.entries?.length, 1);
		assert.equal(reminderBoundary.entries[0].type, "custom_message");
		assert.equal(reminderBoundary.entries[0].display, false);
		assert.equal(reminderBoundary.entries[0].content, SILENCE_REMINDER_MESSAGE);
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);

		let l1Boundary;
		for (let i = 0; i < 3; i++) l1Boundary = await emitStep(h, thinkingContent(longReasoning(`Independent ${i}`)));
		assert.equal(l1Boundary?.continue, true);
		assert.deepEqual(entriesOfType(l1Boundary, LOOPGUARD_L1_CUSTOM_TYPE), [createLoopguardInterventionEntry("L1")]);
		assert.equal(h.sentUserMessages.length, 0, "loop guard did not share the silence streak or send user messages");
		assert.equal(readLog(silenceLogPath).filter((record) => record.kind === "reminder").length, 1);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("agent_start retries do not reset loopguard allowances but before_agent_start does", async () => {
	const h = await start();
	let counter = 0;
	const stall = () => emitStep(h, thinkingContent(longReasoning(`Retry ${counter++}`)));
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		for (let i = 0; i < 3; i++) await stall();
		assert.equal(l1Entries(h).at(-1)?.content, L1_STEER_MESSAGE);
		for (let i = 0; i < 3; i++) await stall();
		assert.equal(l1Entries(h).length, 2);
		assert.equal(l1Entries(h).at(-1)?.content, L1_STEER_MESSAGE);

		await h.emit("agent_start");
		for (let i = 0; i < 3; i++) await stall();
		assert.equal(l2Entries(h).at(-1)?.content, L2_REPORT_MESSAGE, "retry boundary must not reopen L1 allowance");

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		for (let i = 0; i < 3; i++) await stall();
		assert.equal(l1Entries(h).at(-1)?.content, L1_STEER_MESSAGE, "true top-level boundary restores allowance");
		assert.equal(h.sentUserMessages.length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("loopguard log write failure warns and still returns hidden boundary", async () => {
	const h = await start();
	let counter = 0;
	const stall = () => emitStep(h, thinkingContent(longReasoning(`LogFail ${counter++}`)));
	try {
		mkdirSync(logPath, { recursive: true });
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		let boundary;
		for (let i = 0; i < 3; i++) boundary = await stall();
		assert.equal(boundary?.continue, true);
		assert.deepEqual(entriesOfType(boundary, LOOPGUARD_L1_CUSTOM_TYPE), [createLoopguardInterventionEntry("L1")]);
		assert.equal(h.sentUserMessages.length, 0);
		assert.ok(
			h.notifications.some(
				(entry) => entry.level === "warning" && entry.message.includes("could not write log"),
			),
		);
		await emitStep(h, visibleContent("Progress after hidden intervention."));
		assert.equal(h.aborts, 0);
	} finally {
		rmSync(logPath, { recursive: true, force: true });
		await h.emit("session_shutdown");
	}
});

test("stale queued loopguard interventions are discarded on agent_end, before_agent_start, and session shutdown", async () => {
	const triggerQueuedL1 = async (h: ReturnType<typeof harness>) => {
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
		for (let i = 0; i < 3; i++) await emitStep(h, thinkingContent(longReasoning(`Stale ${i}`)));
		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
	};

	let h = await start();
	try {
		await h.emit("agent_start");
		await triggerQueuedL1(h);
		await h.emit("agent_end");
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		assert.equal(await emitStep(h, thinkingContent("Short thought.")), undefined);
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);
	} finally {
		await h.emit("session_shutdown");
	}

	h = await start();
	try {
		await h.emit("agent_start");
		await triggerQueuedL1(h);
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		assert.equal(await emitStep(h, thinkingContent("Short thought.")), undefined);
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);
	} finally {
		await h.emit("session_shutdown");
	}

	h = await start();
	try {
		await h.emit("agent_start");
		await triggerQueuedL1(h);
		await h.emit("session_shutdown");
		await h.startSession("reload");
		await h.emit("agent_start");
		assert.equal(await emitStep(h, thinkingContent("Short thought.")), undefined);
		assert.equal(readLog().filter((record) => record.kind === "intervention").length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("queued and same-turn same-level loopguard interventions dedupe entries while logging each intervention", async () => {
	const h = await start({ silenceReminder: { enabled: false }, maxL2PerTurn: 2 });
	const cycle = "abc".repeat(100);
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
		await emitStep(h, thinkingContent(cycle));
		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
		const boundary = await emitStep(h, thinkingContent(cycle));
		assert.equal(boundary?.continue, true);
		assert.deepEqual(boundary.entries.map((entry: any) => entry.customType), [LOOPGUARD_L2_CUSTOM_TYPE]);
		assert.equal(boundary.entries.length, 1, "same-level queued and current entries are deduped");
		const interventions = readLog().filter((record) => record.kind === "intervention");
		assert.deepEqual(interventions.map((record) => record.level), ["L2", "L2"]);
		assert.ok(interventions.every((record) => record.reason === "tail-cycle"));
		assert.equal(h.sentUserMessages.length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("L3 abort returns undefined and clears queued loopguard interventions", async () => {
	const h = await start({ silenceReminder: { enabled: false }, maxL2PerTurn: 1 });
	const cycle = "abc".repeat(100);
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
		await emitStep(h, thinkingContent(cycle));
		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
		const abortBoundary = await emitStep(h, thinkingContent(cycle));
		assert.equal(abortBoundary, undefined);
		assert.equal(h.aborts, 1);
		assert.deepEqual(
			readLog().filter((record) => record.kind === "intervention").map((record) => record.level),
			["L3"],
		);
		await h.emit("agent_start");
		assert.equal(await emitStep(h, thinkingContent("Short thought.")), undefined, "queue was cleared by L3 abort");
		assert.equal(l2Entries(h).length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("equal silence and loopguard thresholds keep only loopguard and defer silence reminder", async () => {
	const h = await start({ silenceReminder: { enabled: true, steps: 3 } });
	let counter = 0;
	const stall = () => emitStep(h, thinkingContent(longReasoning(`Precedence ${counter++}`)));
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		let l1Boundary;
		for (let i = 0; i < 3; i++) l1Boundary = await stall();
		assert.equal(l1Boundary?.continue, true);
		assert.deepEqual(entriesOfType(l1Boundary, LOOPGUARD_L1_CUSTOM_TYPE), [createLoopguardInterventionEntry("L1")]);
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(readLog(silenceLogPath).filter((record) => record.kind === "reminder").length, 0);

		const deferredBoundary = await emitStep(h, thinkingContent("Short thought."));
		assert.equal(h.sentUserMessages.length, 0, "deferred silence reminder stays a hidden boundary");
		assert.equal(deferredBoundary?.continue, true);
		assert.equal(deferredBoundary?.entries?.length, 1);
		assert.equal(deferredBoundary.entries[0].type, "custom_message");
		assert.equal(deferredBoundary.entries[0].display, false);
		assert.equal(deferredBoundary.entries[0].content, SILENCE_REMINDER_MESSAGE, "deferred reminder fires on a later step");
		assert.deepEqual(readLog(silenceLogPath).map((record) => record.kind), ["reminder"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("pending silence outcome is recorded when loopguard intervenes on the same step", async () => {
	const h = await start({ silenceReminder: { enabled: true, steps: 1 }, maxThinkingSteps: 1 });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		const reminderBoundary = await emitStep(h, thinkingContent("Short thought."));
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(reminderBoundary?.continue, true);
		assert.equal(reminderBoundary?.entries?.[0]?.content, SILENCE_REMINDER_MESSAGE);
		assert.deepEqual(readLog(silenceLogPath).map((record) => record.kind), ["reminder"]);

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		const interventionBoundary = await emitStep(h, thinkingContent(longReasoning("Pending outcome")));
		assert.equal(interventionBoundary?.continue, true);
		assert.deepEqual(entriesOfType(interventionBoundary, LOOPGUARD_L1_CUSTOM_TYPE), [
			createLoopguardInterventionEntry("L1"),
		]);
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(entriesOfType(interventionBoundary, "compact-transcript-silence-reminder").length, 0);
		assert.equal(entriesOfType(interventionBoundary, "compact-transcript-silence-continuation").length, 0);
		const silenceRecords = readLog(silenceLogPath);
		assert.deepEqual(silenceRecords.map((record) => record.kind), ["reminder", "outcome"]);
		assert.equal(silenceRecords[1].gotText, false, "pending silence outcome survives loopguard intervention");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("loop guard config is user-level only and invalid values warn and fall back", async () => {
	const h = await start({
		silenceReminder: { enabled: false },
		minReasoningChars: 120,
		maxThinkingSteps: 2,
		minReasoningNoveltyRatio: 2,
	});
	try {
		await h.emit("agent_start");
		assert.ok(
			h.notifications.some(
				(entry) =>
					entry.level === "warning" &&
					entry.message.includes("minReasoningNoveltyRatio") &&
					entry.message.includes("using default"),
			),
		);
		const shortLong = longReasoning("Short config", 2);
		assert.ok(shortLong.length >= 120);
		await emitStep(h, thinkingContent(shortLong));
		await emitStep(h, thinkingContent(longReasoning("Short config second", 2)));
		assert.equal(l1Entries(h)[0]?.content, L1_STEER_MESSAGE, "maxThinkingSteps override applies");
		assert.equal(h.sentUserMessages.length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("extension runtime source has no sendUserMessage path", () => {
	const extensionsDir = fileURLToPath(new URL("../extensions", import.meta.url));
	const files = readdirSync(extensionsDir).filter((file) => file.endsWith(".ts"));
	assert.ok(files.length > 0);
	for (const file of files) {
		const source = readFileSync(join(extensionsDir, file), "utf8");
		assert.equal(source.includes("sendUserMessage"), false, `${file} must not call sendUserMessage`);
	}
});

test("summary script counts weekly L1/L2/L3 and progress after L1/L2", () => {
	const lines = [
		{
			kind: "intervention",
			level: "L1",
			reason: "reasoning-only",
			sessionId: "s1",
			timestamp: "2026-01-05T10:00:00.000Z",
			cwd: "/tmp",
		},
		{
			kind: "outcome",
			level: "L1",
			gotProgress: true,
			sessionId: "s1",
			timestamp: "2026-01-05T10:01:00.000Z",
			cwd: "/tmp",
		},
		{
			kind: "intervention",
			level: "L2",
			reason: "tail-cycle",
			sessionId: "s1",
			timestamp: "2026-01-05T10:02:00.000Z",
			cwd: "/tmp",
		},
		{
			kind: "outcome",
			level: "L2",
			gotProgress: false,
			sessionId: "s1",
			timestamp: "2026-01-05T10:03:00.000Z",
			cwd: "/tmp",
		},
		{
			kind: "intervention",
			level: "L3",
			reason: "tail-cycle",
			sessionId: "s1",
			timestamp: "2026-01-05T10:04:00.000Z",
			cwd: "/tmp",
		},
		{
			kind: "failure",
			level: "L2",
			reason: "tail-cycle",
			error: "boom",
			sessionId: "s1",
			timestamp: "2026-01-05T10:05:00.000Z",
			cwd: "/tmp",
		},
		{
			kind: "intervention",
			level: "L1",
			reason: "reasoning-only",
			sessionId: "s2",
			timestamp: "2026-01-12T10:00:00.000Z",
			cwd: "/tmp",
		},
	];
	const stats = summarizeLoopguardJsonl(lines.map((line) => JSON.stringify(line)).join("\n"));
	assert.equal(stats.L1, 2);
	assert.equal(stats.L2, 1);
	assert.equal(stats.L3, 1);
	assert.equal(stats.l1ProgressTrue, 1);
	assert.equal(stats.l1ProgressFalse, 0);
	assert.equal(stats.missingL1Outcomes, 1);
	assert.equal(stats.l2ProgressTrue, 0);
	assert.equal(stats.l2ProgressFalse, 1);
	assert.equal(stats.missingL2Outcomes, 0);
	assert.equal(stats.failedL1, 0);
	assert.equal(stats.failedL2, 1);
	assert.equal(stats.failures, 1);
	const weeks = Object.keys(stats.weeks);
	assert.equal(weeks.length, 2);
	assert.equal(stats.weeks[weeks[0]].L1 + stats.weeks[weeks[1]].L1, 2);
	assert.match(formatLoopguardSummary(stats), /By week:/);

	writeFileSync(logPath, lines.map((line) => JSON.stringify(line)).join("\n"));
	const output = execFileSync(process.execPath, [scriptPath, logPath], { encoding: "utf8" });
	assert.match(output, /Interventions: L1=2 L2=1 L3=1/);
	assert.match(output, /Failures: L1=0 L2=1/);
	assert.match(output, /After L1: progress=true 1, progress=false 0, missing 1/);
	assert.match(output, /After L2: progress=true 0, progress=false 1, missing 0/);
	assert.equal(resolveLoopguardLogPath("custom.jsonl"), "custom.jsonl");
});
