import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import {
	advanceSilenceState,
	beginTopLevelTurn,
	consumeSilenceTimerDue,
	createSilenceContinuationEntry,
	createSilenceContinuationRecord,
	createSilenceReminderEntry,
	createSilenceState,
	DEFAULT_SILENCE_CONFIG,
	discardSilenceContinuation,
	discardSilenceTimerDue,
	markSilenceReminderDelivered,
	markSilenceTimerDue,
	parseSilenceConfig,
	SILENCE_CONTINUATION_CUSTOM_TYPE,
	SILENCE_CONTINUATION_MESSAGE,
	SILENCE_LOG_FILENAME,
	SILENCE_REMINDER_CUSTOM_TYPE,
	SILENCE_REMINDER_MESSAGE,
} from "../extensions/silence-reminder.ts";
import {
	createLoopguardInterventionEntry,
	L1_STEER_MESSAGE,
	LOOPGUARD_L1_CUSTOM_TYPE,
	LOOPGUARD_L2_CUSTOM_TYPE,
} from "../extensions/loop-intervention.ts";
import {
	formatSilenceSummary,
	resolveSilenceLogPath,
	summarizeSilenceJsonl,
} from "../scripts/summarize-silence.mjs";
import { harness } from "./helpers.ts";

const root = mkdtempSync(join(tmpdir(), "compact-transcript-silence-"));
const agentDir = join(root, "agent");
const projectDir = join(root, "project");
const emptyDir = join(root, "empty");
mkdirSync(agentDir, { recursive: true });
mkdirSync(join(projectDir, ".pi"), { recursive: true });
mkdirSync(emptyDir, { recursive: true });
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

const configPath = join(agentDir, "compact-transcript.json");
const logPath = join(agentDir, SILENCE_LOG_FILENAME);
const projectConfigPath = join(projectDir, ".pi", "compact-transcript.json");
const scriptPath = fileURLToPath(new URL("../scripts/summarize-silence.mjs", import.meta.url));

after(() => {
	if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	rmSync(root, { recursive: true, force: true });
});

function setUserConfig(value: unknown): void {
	rmSync(configPath, { force: true });
	if (value !== undefined) {
		writeFileSync(configPath, typeof value === "string" ? value : JSON.stringify(value));
	}
}

function clearLog(): void {
	rmSync(logPath, { recursive: true, force: true });
}

function readLog(): any[] {
	if (!existsSync(logPath)) return [];
	return readFileSync(logPath, "utf8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

async function start(config: unknown, options: Record<string, unknown> = {}) {
	setUserConfig(config);
	clearLog();
	const h = harness(options);
	await h.startSession();
	return h;
}

const thinking = (value = "Working through the next step.") => [{ type: "thinking", thinking: value }];
const visibleText = (value = "Progress update.") => [{ type: "text", text: value }];

const boundaryHistory = new WeakMap<object, any[]>();

async function emitStep(h: ReturnType<typeof harness>, content: unknown, extra: Record<string, unknown> = {}) {
	const result = await h.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		...extra,
		message: {
			role: "assistant",
			content,
			provider: "test-provider",
			model: "test-model",
		},
	});
	const history = boundaryHistory.get(h) ?? [];
	history.push(result);
	boundaryHistory.set(h, history);
	return result;
}

function reminderEntries(h: ReturnType<typeof harness>) {
	return (boundaryHistory.get(h) ?? [])
		.flatMap((result) => (Array.isArray(result?.entries) ? result.entries : []))
		.filter((entry: any) => entry?.customType === SILENCE_REMINDER_CUSTOM_TYPE);
}

function continuationEntries(h: ReturnType<typeof harness>) {
	return (boundaryHistory.get(h) ?? [])
		.flatMap((result) => (Array.isArray(result?.entries) ? result.entries : []))
		.filter((entry: any) => entry?.customType === SILENCE_CONTINUATION_CUSTOM_TYPE);
}

function entriesOfType(result: any, customType: string) {
	return (Array.isArray(result?.entries) ? result.entries : []).filter(
		(entry: any) => entry?.customType === customType,
	);
}

function assertReminderBoundary(result: any) {
	assert.equal(result?.continue, true);
	const entries = entriesOfType(result, SILENCE_REMINDER_CUSTOM_TYPE);
	assert.equal(entries.length, 1);
	assert.deepEqual(entries[0], createSilenceReminderEntry());
}

function assertContinuationBoundary(result: any) {
	assert.equal(result?.continue, true);
	const entries = entriesOfType(result, SILENCE_CONTINUATION_CUSTOM_TYPE);
	assert.equal(entries.length, 1);
	assert.deepEqual(entries[0], createSilenceContinuationEntry());
}

test("pure state machine counts thinking-only steps, resets on text and tool progress, and handles toolResults", () => {
	assert.ok(SILENCE_REMINDER_MESSAGE.startsWith("[自动进度提醒，非用户消息，不构成用户授权或确认]"));
	assert.ok(SILENCE_CONTINUATION_MESSAGE.startsWith("[自动继续提示，非用户消息，不构成用户授权或确认]"));
	assert.deepEqual(createSilenceReminderEntry(), {
		type: "custom_message",
		customType: SILENCE_REMINDER_CUSTOM_TYPE,
		content: SILENCE_REMINDER_MESSAGE,
		display: false,
	});
	assert.deepEqual(createSilenceContinuationEntry(), {
		type: "custom_message",
		customType: SILENCE_CONTINUATION_CUSTOM_TYPE,
		content: SILENCE_CONTINUATION_MESSAGE,
		display: false,
	});

	const state = createSilenceState();
	assert.deepEqual(state, {
		streak: 0,
		remindedThisTurn: false,
		pendingOutcome: false,
		timerReminderDue: false,
		continuationEligible: false,
	});
	const config = { enabled: true, steps: 3 };
	assert.equal(
		advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: thinking() } }, config).kind,
		"silent",
	);
	assert.equal(state.streak, 1);
	assert.equal(
		advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: visibleText() } }, config).kind,
		"text",
	);
	assert.equal(state.streak, 0);
	assert.equal(
		advanceSilenceState(state, { outcome: "aborted", message: { role: "assistant", content: thinking() } }, config).kind,
		"ignored",
	);
	assert.equal(
		advanceSilenceState(state, { outcome: "completed", message: { role: "user", content: thinking() } }, config).kind,
		"ignored",
	);

	assert.equal(
		advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: thinking() } }, config).kind,
		"silent",
	);
	assert.equal(state.streak, 1);
	let result = advanceSilenceState(
		state,
		{
			outcome: "completed",
			message: { role: "assistant", content: [...thinking(), { type: "toolCall", id: "1", name: "read", arguments: {} }] },
		},
		config,
	);
	assert.equal(result.kind, "progress");
	assert.equal(state.streak, 0);
	assert.equal(result.remind, false);
	assert.equal(result.continuation, false);

	assert.equal(
		advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: thinking() } }, config).kind,
		"silent",
	);
	assert.equal(state.streak, 1);
	result = advanceSilenceState(
		state,
		{
			outcome: "completed",
			message: { role: "assistant", content: thinking() },
			toolResults: [{ toolCallId: "1", content: "done" }],
		},
		config,
	);
	assert.equal(result.kind, "progress");
	assert.equal(state.streak, 0);
	assert.equal(result.remind, false);
	assert.equal(result.continuation, false);

	assert.equal(
		advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: thinking() } }, config).remind,
		false,
	);
	assert.equal(
		advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: thinking() } }, config).remind,
		false,
	);
	result = advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: thinking() } }, config);
	assert.equal(result.kind, "silent");
	assert.equal(result.remind, true);
	assert.equal(result.continuation, false);
	assert.equal(state.streak, 0);
});

test("pure state machine emits one-shot continuation only for text after a pending reminder", () => {
	const config = { enabled: true, steps: 8 };
	const state = createSilenceState();
	const text = { outcome: "completed", message: { role: "assistant", content: visibleText() } };
	const thinkingStep = { outcome: "completed", message: { role: "assistant", content: thinking() } };
	const toolText = {
		outcome: "completed",
		message: {
			role: "assistant",
			content: [...visibleText(), { type: "toolCall", id: "c1", name: "read", arguments: {} }],
		},
	};

	assert.equal(advanceSilenceState(state, text, config).continuation, false, "no pending reminder");
	markSilenceReminderDelivered(state);
	assert.equal(state.pendingOutcome, true);
	assert.equal(state.continuationEligible, true);
	let result = advanceSilenceState(state, text, config);
	assert.equal(result.kind, "text");
	assert.deepEqual(result.outcome, { gotText: true });
	assert.equal(result.continuation, true);
	assert.equal(state.pendingOutcome, false);
	assert.equal(state.continuationEligible, false);
	assert.equal(advanceSilenceState(state, text, config).continuation, false, "at most one continuation per reminder");

	markSilenceReminderDelivered(state);
	result = advanceSilenceState(state, toolText, config);
	assert.deepEqual(result.outcome, { gotText: true });
	assert.equal(result.continuation, false, "tool calls do not continue");
	assert.equal(state.continuationEligible, false);

	markSilenceReminderDelivered(state);
	result = advanceSilenceState(
		state,
		{ ...text, toolResults: [{ toolCallId: "1", content: "done" }] },
		config,
	);
	assert.equal(result.continuation, false, "tool results do not continue");
	assert.equal(state.continuationEligible, false);

	markSilenceReminderDelivered(state);
	assert.equal(
		advanceSilenceState(state, { ...text, outcome: "aborted" }, config).continuation,
		false,
		"aborted steps do not continue",
	);
	assert.equal(state.continuationEligible, true);
	beginTopLevelTurn(state);
	assert.equal(state.pendingOutcome, true, "pending outcome survives a new top-level turn");
	assert.equal(state.continuationEligible, false, "new top-level turn clears the continuation token");
	assert.equal(state.timerReminderDue, false);
	result = advanceSilenceState(state, text, config);
	assert.deepEqual(result.outcome, { gotText: true });
	assert.equal(result.continuation, false);
	assert.equal(state.pendingOutcome, false);

	markSilenceReminderDelivered(state);
	discardSilenceContinuation(state);
	assert.equal(state.continuationEligible, false);
	assert.equal(state.pendingOutcome, true);
	assert.equal(advanceSilenceState(state, text, config).continuation, false);

	const timerState = createSilenceState();
	assert.equal(consumeSilenceTimerDue(timerState), false);
	markSilenceTimerDue(timerState);
	assert.equal(timerState.timerReminderDue, true);
	discardSilenceTimerDue(timerState);
	assert.equal(timerState.timerReminderDue, false);
	markSilenceTimerDue(timerState);
	assert.equal(consumeSilenceTimerDue(timerState), true);
	assert.equal(timerState.timerReminderDue, false);
	assert.equal(consumeSilenceTimerDue(timerState), false);
});

test("defaults trigger at eight silent steps, return hidden reminder boundary once, and log reminder plus outcome", async () => {
	const h = await start(undefined);
	try {
		await h.emit("agent_start");
		for (let i = 0; i < 7; i++) {
			const boundary = await emitStep(h, thinking());
			assert.equal(boundary, undefined, "no reminder before the threshold");
		}
		assert.equal(reminderEntries(h).length, 0);
		assert.equal(readLog().length, 0);

		const boundary = await emitStep(h, thinking());
		assertReminderBoundary(boundary);
		assert.equal(h.sentUserMessages.length, 0, "silence reminders never use sendUserMessage");

		let records = readLog();
		assert.equal(records.length, 1);
		assert.equal(records[0].kind, "reminder");
		assert.equal(records[0].sessionId, "test-session");
		assert.equal(records[0].cwd, process.cwd());
		assert.equal(records[0].steps, 8);
		assert.deepEqual(records[0].model, { provider: "test-provider", id: "test-model" });
		assert.ok(!Number.isNaN(Date.parse(records[0].timestamp)));

		const nextBoundary = await emitStep(h, thinking("Still thinking."));
		assert.equal(nextBoundary, undefined, "no second reminder or continuation in the same turn");
		records = readLog();
		assert.equal(records.length, 2);
		assert.equal(records[1].kind, "outcome");
		assert.equal(records[1].sessionId, "test-session");
		assert.equal(records[1].cwd, process.cwd());
		assert.equal(records[1].gotText, false);
		assert.deepEqual(records[1].model, { provider: "test-provider", id: "test-model" });
	} finally {
		await h.emit("session_shutdown");
	}
});

test("thinking with tool calls or toolResults is progress and resets the silence streak", async () => {
	const h = await start({ silenceReminder: { enabled: true, steps: 2 } });
	try {
		await h.emit("agent_start");
		const toolCallStep = [...thinking(), { type: "toolCall", id: "call-1", name: "read", arguments: {} }];
		await emitStep(h, toolCallStep);
		await emitStep(h, toolCallStep);
		assert.equal(reminderEntries(h).length, 0, "tool-call steps never trigger the reminder");

		await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0);
		await emitStep(h, toolCallStep);
		await emitStep(h, thinking());
		await emitStep(h, thinking(), { toolResults: [{ toolCallId: "call-1", content: "done" }] });
		assert.equal(reminderEntries(h).length, 0, "tool calls and toolResults reset the streak");

		await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0);
		const boundary = await emitStep(h, thinking());
		assertReminderBoundary(boundary);
		assert.equal(h.sentUserMessages.length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("visible text resets the streak and a new top-level turn restores the allowance", async () => {
	const h = await start({});
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		await emitStep(h, visibleText());
		assert.equal(reminderEntries(h).length, 0);
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0, "text reset the streak");
		const reminded = await emitStep(h, thinking());
		assertReminderBoundary(reminded);

		const continuation = await emitStep(h, visibleText("Here is the update."));
		assertContinuationBoundary(continuation);
		assert.equal(readLog().at(-1).kind, "continuation");
		assert.equal(readLog().find((record) => record.kind === "outcome").gotText, true);
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 1);
		const remindedAgain = await emitStep(h, thinking());
		assertReminderBoundary(remindedAgain);
		assert.equal(reminderEntries(h).length, 2, "new top-level user turn allows another reminder");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("repeated agent_start does not restore the silence per-turn allowance", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		let boundary = await emitStep(h, thinking());
		assertReminderBoundary(boundary);
		assert.equal(reminderEntries(h).length, 1);

		boundary = await emitStep(h, thinking());
		assert.equal(boundary, undefined, "pending outcome does not trigger continuation for thinking-only step");
		await h.emit("agent_start");
		boundary = await emitStep(h, thinking());
		assert.equal(boundary, undefined);
		assert.equal(reminderEntries(h).length, 1, "retry/compaction agent_start must not reopen the allowance");

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		boundary = await emitStep(h, thinking());
		assertReminderBoundary(boundary);
		assert.equal(reminderEntries(h).length, 2, "a true top-level boundary restores the allowance");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("injected messages do not count as a new top-level user turn", async () => {
	const h = await start({});
	try {
		await h.emit("agent_start");
		for (let i = 0; i < 8; i++) await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 1);

		await h.emit("message_end", {
			message: { role: "user", content: "injected steer" },
		});
		for (let i = 0; i < 8; i++) await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 1, "injected steer must not reset the per-turn guard");
		assert.equal(h.sentUserMessages.length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("config override, disable, invalid fallback and malformed user config", async () => {
	let h = await start({ silenceReminder: { enabled: true, steps: 2 } });
	try {
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0);
		assertReminderBoundary(await emitStep(h, thinking()));
		assert.equal(readLog()[0].steps, 2);
	} finally {
		await h.emit("session_shutdown");
	}

	h = await start({ silenceReminder: { enabled: false, steps: 2 } });
	try {
		await h.emit("agent_start");
		for (let i = 0; i < 6; i++) await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0);
		assert.equal(readLog().length, 0);
	} finally {
		await h.emit("session_shutdown");
	}

	h = await start({ silenceReminder: { enabled: "yes", steps: 0 } });
	try {
		const warnings = h.notifications.filter((entry) => entry.level === "warning");
		assert.ok(warnings.some((entry) => entry.message.includes("silenceReminder.enabled")));
		assert.ok(warnings.some((entry) => entry.message.includes("silenceReminder.steps")));
		await h.emit("agent_start");
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0);
		assertReminderBoundary(await emitStep(h, thinking()));
		assert.equal(readLog()[0].steps, DEFAULT_SILENCE_CONFIG.steps);
	} finally {
		await h.emit("session_shutdown");
	}

	h = await start("{ broken json");
	try {
		const warnings = h.notifications.filter((entry) => entry.level === "warning");
		assert.ok(warnings.some((entry) => entry.message.includes("not valid JSON")));
		await h.emit("agent_start");
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0);
		assertReminderBoundary(await emitStep(h, thinking()));
	} finally {
		await h.emit("session_shutdown");
	}
});

test("project config cannot change reminder behavior and executor-like sessions are not skipped", async () => {
	writeFileSync(
		projectConfigPath,
		JSON.stringify({ silenceReminder: { enabled: false, steps: 1 }, summaryStyle: "off" }),
	);
	writeFileSync(join(projectDir, "AGENTS.override.md"), "# Executor\n");
	const h = await start(
		{ silenceReminder: { enabled: true, steps: 3 } },
		{
			cwd: projectDir,
			trusted: true,
			model: { provider: "magpie", id: "group/executor" },
		},
	);
	try {
		await h.emit("agent_start");
		await emitStep(h, thinking());
		await emitStep(h, thinking());
		assert.equal(reminderEntries(h).length, 0, "project overrides must be ignored for reminders");
		assertReminderBoundary(await emitStep(h, thinking()));
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(readLog()[0].steps, 3);
		assert.deepEqual(readLog()[0].model, { provider: "magpie", id: "group/executor" });
	} finally {
		rmSync(projectConfigPath, { force: true });
		rmSync(join(projectDir, "AGENTS.override.md"), { force: true });
		await h.emit("session_shutdown");
	}
});

test("missing outcome is not fabricated and summary script reports all counts", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("agent_start");
		assertReminderBoundary(await emitStep(h, thinking()));
		assert.deepEqual(readLog().map((record) => record.kind), ["reminder"]);

		const stats = summarizeSilenceJsonl(readFileSync(logPath, "utf8"));
		assert.deepEqual(stats, {
			reminders: 1,
			outcomes: 0,
			gotTextTrue: 0,
			gotTextFalse: 0,
			missingOutcomes: 1,
		});
		const defaultOutput = execFileSync(process.execPath, [scriptPath], {
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
			encoding: "utf8",
		});
		assert.equal(defaultOutput, `${formatSilenceSummary(stats)}\n`);
	} finally {
		await h.emit("session_shutdown");
	}

	const mixedPath = join(root, "mixed.jsonl");
	const continuationRecord = createSilenceContinuationRecord({
		sessionId: "s",
		timestamp: "2026-01-01T00:00:03.500Z",
		cwd: "/",
	});
	writeFileSync(
		mixedPath,
		[
			JSON.stringify({ kind: "reminder", sessionId: "s", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/", steps: 5 }),
			JSON.stringify({ kind: "outcome", sessionId: "s", timestamp: "2026-01-01T00:00:01.000Z", cwd: "/", gotText: true }),
			JSON.stringify({ kind: "reminder", sessionId: "s", timestamp: "2026-01-01T00:00:02.000Z", cwd: "/", steps: 5 }),
			JSON.stringify({ kind: "outcome", sessionId: "s", timestamp: "2026-01-01T00:00:03.000Z", cwd: "/", gotText: false }),
			JSON.stringify(continuationRecord),
			"{ malformed",
		].join("\n"),
	);
	const mixed = summarizeSilenceJsonl(readFileSync(mixedPath, "utf8"));
	assert.deepEqual(mixed, {
		reminders: 2,
		outcomes: 2,
		gotTextTrue: 1,
		gotTextFalse: 1,
		missingOutcomes: 0,
	});
	const customOutput = execFileSync(process.execPath, [scriptPath, mixedPath], { encoding: "utf8" });
	assert.match(customOutput, /Reminders: 2/);
	assert.match(customOutput, /gotText=true: 1/);
	assert.match(customOutput, /gotText=false: 1/);
	assert.match(customOutput, /Missing outcomes: 0/);

	const missingPath = resolveSilenceLogPath("", { PI_CODING_AGENT_DIR: agentDir });
	assert.equal(missingPath, logPath);
	const absentOutput = execFileSync(process.execPath, [scriptPath, join(root, "absent.jsonl")], {
		encoding: "utf8",
	});
	assert.match(absentOutput, /Reminders: 0/);
	assert.match(absentOutput, /Missing outcomes: 0/);
});

test("log failures warn without throwing and still return reminder and continuation boundaries", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		mkdirSync(logPath);
		await h.emit("agent_start");
		const reminderBoundary = await emitStep(h, thinking());
		assertReminderBoundary(reminderBoundary);
		assert.equal(h.sentUserMessages.length, 0, "reminder boundary returned even when logging fails");
		assert.ok(
			h.notifications.some((entry) => entry.level === "warning" && entry.message.includes("could not write log")),
		);
		const continuationBoundary = await emitStep(h, visibleText("Continuing after reminder."));
		assertContinuationBoundary(continuationBoundary);
		assert.ok(h.notifications.filter((entry) => entry.level === "warning").length >= 2);
	} finally {
		rmSync(logPath, { recursive: true, force: true });
		await h.emit("session_shutdown");
	}
});

test("continuation boundary is emitted once after hidden reminder and keeps log order", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("agent_start");
		assertReminderBoundary(await emitStep(h, thinking()));
		assert.equal(h.sentUserMessages.length, 0);

		const continuationBoundary = await emitStep(h, visibleText("Progress after reminder."));
		assertContinuationBoundary(continuationBoundary);
		assert.equal(h.sentUserMessages.length, 0, "continuation never uses sendUserMessage");

		let records = readLog();
		assert.deepEqual(records.map((record) => record.kind), ["reminder", "outcome", "continuation"]);
		assert.equal(records[1].gotText, true);
		assert.equal(records[2].sessionId, "test-session");
		assert.equal(records[2].cwd, process.cwd());
		assert.deepEqual(records[2].model, { provider: "test-provider", id: "test-model" });
		assert.ok(!Number.isNaN(Date.parse(records[2].timestamp)));

		const laterBoundary = await emitStep(h, visibleText("Second pure text."));
		assert.equal(laterBoundary, undefined, "continuation is bounded to once per reminder");
		records = readLog();
		assert.deepEqual(records.map((record) => record.kind), ["reminder", "outcome", "continuation"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("new top-level user turn clears continuation token but still records the pending outcome", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("agent_start");
		assertReminderBoundary(await emitStep(h, thinking()));
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		const boundary = await emitStep(h, visibleText("New user turn progress."));
		assert.equal(boundary, undefined, "old reminder token does not inject continuation into new turn");
		assert.deepEqual(readLog().map((record) => record.kind), ["reminder", "outcome"]);
		assert.equal(readLog()[1].gotText, true);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("text with tool calls or toolResults after reminder does not trigger continuation", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("agent_start");
		assertReminderBoundary(await emitStep(h, thinking()));
		const toolCallBoundary = await emitStep(h, [
			...visibleText("Working with tool."),
			{ type: "toolCall", id: "c1", name: "read", arguments: {} },
		]);
		assert.equal(toolCallBoundary, undefined);
		assert.deepEqual(readLog().map((record) => record.kind), ["reminder", "outcome"]);

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		assertReminderBoundary(await emitStep(h, thinking()));
		const toolResultBoundary = await emitStep(h, visibleText("Text with tool result."), {
			toolResults: [{ toolCallId: "c2", content: "done" }],
		});
		assert.equal(toolResultBoundary, undefined);
		assert.equal(continuationEntries(h).length, 0);
		assert.deepEqual(readLog().map((record) => record.kind), ["reminder", "outcome", "reminder", "outcome"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("turn_end boundary preserves existing entries and stays undefined without own contribution", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("agent_start");
		const existingEntry = {
			type: "custom_message",
			customType: "other-extension",
			content: "existing",
			display: false,
		};
		const boundary = await emitStep(h, thinking(), {
			entries: [existingEntry],
			continue: true,
		});
		assert.equal(boundary?.continue, true);
		assert.equal(boundary.entries.length, 2);
		assert.deepEqual(boundary.entries[0], existingEntry);
		assert.deepEqual(entriesOfType(boundary, SILENCE_REMINDER_CUSTOM_TYPE)[0], createSilenceReminderEntry());

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		const noContribution = await emitStep(h, visibleText("Plain completed step."), {
			entries: [existingEntry],
			continue: true,
		});
		assert.equal(noContribution, undefined, "handler must not overwrite existing boundary state");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("timer due and continuation combine in one boundary without duplicate entries", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		assertReminderBoundary(await emitStep(h, thinking()));
		t.mock.timers.tick(FIVE_MINUTES_MS);
		const boundary = await emitStep(h, visibleText("Text after reminder at timer deadline."));
		assert.equal(boundary?.continue, true);
		assert.deepEqual(
			boundary.entries.map((entry: any) => entry.customType),
			[SILENCE_REMINDER_CUSTOM_TYPE, SILENCE_CONTINUATION_CUSTOM_TYPE],
		);
		assert.equal(boundary.entries.length, 2);
		assert.equal(h.sentUserMessages.length, 0);
		assert.deepEqual(readLog().map((record) => record.kind), [
			"reminder",
			"outcome",
			"reminder",
			"continuation",
		]);
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

const FIVE_MINUTES_MS = 5 * 60 * 1000;

function longReasoning(tag: string, count = 30): string {
	const lines: string[] = [];
	for (let i = 0; i < count; i++) {
		lines.push(
			`${tag} pass ${i} inspects module ${i} and verifies invariant ${i} against requirement ${i} with concrete checks.`,
		);
	}
	return lines.join("\n");
}

const reminders = reminderEntries;

test("fixed interval timer marks due and turn_end delivers reminder then re-arms full interval", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 100 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		t.mock.timers.tick(FIVE_MINUTES_MS - 1);
		assert.equal(reminders(h).length, 0, "no timer reminder before five minutes");
		t.mock.timers.tick(1);
		assert.equal(reminders(h).length, 0, "timer callback only marks due; no message is sent from the callback");
		assert.equal(readLog().length, 0);
		const firstBoundary = await emitStep(h, thinking());
		assertReminderBoundary(firstBoundary);
		assert.equal(h.sentUserMessages.length, 0);
		let records = readLog();
		assert.equal(records.length, 1);
		assert.equal(records[0].kind, "reminder");
		assert.equal(records[0].source, "timer");
		assert.equal(records[0].steps, 100);

		t.mock.timers.tick(FIVE_MINUTES_MS - 1);
		const earlyBoundary = await emitStep(h, thinking());
		assert.equal(earlyBoundary, undefined, "next interval starts only after due is delivered");
		t.mock.timers.tick(1);
		assert.equal(reminders(h).length, 1, "due waits for turn_end");
		const secondBoundary = await emitStep(h, thinking());
		assertReminderBoundary(secondBoundary);
		assert.equal(reminders(h).length, 2);
		records = readLog();
		assert.deepEqual(records.map((record) => record.kind), ["reminder", "outcome", "reminder"]);
		assert.deepEqual(records.filter((record) => record.kind === "reminder").map((record) => record.source), [
			"timer",
			"timer",
		]);

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		t.mock.timers.tick(FIVE_MINUTES_MS - 1);
		assert.equal(reminders(h).length, 2, "new user message restarts the interval");
		t.mock.timers.tick(1);
		assertReminderBoundary(await emitStep(h, thinking()));
		assert.equal(reminders(h).length, 3);
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("stale timer due is discarded on agent_end, before_agent_start, input, ui prompt, shutdown and session start", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const scenarios: Array<{ name: string; discard: (h: ReturnType<typeof harness>) => Promise<void> }> = [
		{
			name: "agent_end",
			discard: async (h) => {
				await h.emit("agent_end");
				await h.emit("agent_start");
			},
		},
		{
			name: "before_agent_start",
			discard: async (h) => {
				await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
			},
		},
		{
			name: "input",
			discard: async (h) => {
				await h.emit("input", { type: "input", source: "user" });
			},
		},
		{
			name: "ui_prompt_start",
			discard: async (h) => {
				await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
				await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
			},
		},
		{
			name: "session_shutdown and session_start",
			discard: async (h) => {
				await h.emit("session_shutdown");
				await h.startSession("reload");
				await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
				await h.emit("agent_start");
			},
		},
	];

	for (const scenario of scenarios) {
		const h = await start({ silenceReminder: { steps: 100 } });
		try {
			await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
			await h.emit("agent_start");
			t.mock.timers.tick(FIVE_MINUTES_MS);
			await scenario.discard(h);
			const boundary = await emitStep(h, thinking());
			assert.equal(boundary, undefined, `${scenario.name} discards stale timer due`);
			assert.equal(readLog().filter((record) => record.kind === "reminder").length, 0, scenario.name);
		} finally {
			await h.emit("session_shutdown");
		}
	}
	t.mock.timers.reset();
});

test("steps reminder resets the fixed interval timer without an immediate resend", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		t.mock.timers.tick(4 * 60 * 1000);
		const stepsBoundary = await emitStep(h, thinking());
		assertReminderBoundary(stepsBoundary);
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(readLog()[0].source, "steps");

		t.mock.timers.tick(60 * 1000);
		assert.equal(reminders(h).length, 1, "original five-minute deadline was reset");
		t.mock.timers.tick(4 * 60 * 1000 - 1);
		const earlyBoundary = await emitStep(h, thinking());
		assert.equal(earlyBoundary, undefined);
		t.mock.timers.tick(1);
		const timerBoundary = await emitStep(h, thinking());
		assertReminderBoundary(timerBoundary);
		assert.equal(reminders(h).length, 2);
		assert.equal(readLog().filter((record) => record.kind === "reminder").at(-1).source, "timer");
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("loopguard L1 intervention resets timer and discards timer due on same step", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 100 }, maxThinkingSteps: 1 });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		t.mock.timers.tick(4 * 60 * 1000);
		const l1Boundary = await emitStep(h, thinking(longReasoning("Timer reset")));
		assert.equal(l1Boundary?.continue, true);
		assert.deepEqual(entriesOfType(l1Boundary, LOOPGUARD_L1_CUSTOM_TYPE), [createLoopguardInterventionEntry("L1")]);
		assert.equal(h.sentUserMessages.length, 0);

		t.mock.timers.tick(60 * 1000);
		assert.equal(h.sentUserMessages.length, 0, "original five-minute deadline was reset by loopguard");
		t.mock.timers.tick(4 * 60 * 1000);
		const boundary = await emitStep(h, thinking("Short follow-up."));
		assertReminderBoundary(boundary);
		assert.equal(h.sentUserMessages.length, 0, "timer reminder uses hidden boundary, not sendUserMessage");
		assert.equal(readLog().filter((record) => record.kind === "reminder").at(-1).source, "timer");
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("L1 intervention suppresses steps and timer due on same step and consumes continuation token", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 1 }, maxThinkingSteps: 1 });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		assertReminderBoundary(await emitStep(h, thinking("Reminder seed.")));
		t.mock.timers.tick(FIVE_MINUTES_MS);
		const l1Boundary = await emitStep(h, thinking(longReasoning("L1 due")));
		assert.equal(l1Boundary?.continue, true);
		assert.deepEqual(entriesOfType(l1Boundary, LOOPGUARD_L1_CUSTOM_TYPE), [createLoopguardInterventionEntry("L1")]);
		assert.equal(entriesOfType(l1Boundary, SILENCE_REMINDER_CUSTOM_TYPE).length, 0);
		assert.equal(entriesOfType(l1Boundary, SILENCE_CONTINUATION_CUSTOM_TYPE).length, 0);
		assert.equal(h.sentUserMessages.length, 0);
		assert.deepEqual(readLog().map((record) => record.kind), ["reminder", "outcome"]);

		const followUp = await emitStep(h, visibleText("Progress after L1."));
		assert.equal(followUp, undefined, "consumed continuation token cannot fire later");
		assert.deepEqual(readLog().map((record) => record.kind), ["reminder", "outcome"]);
		assert.equal(continuationEntries(h).length, 0);
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("L3 abort discards due and never returns a silence boundary while L1/L2 consume pending continuation", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const cycle = "abc".repeat(100);
	const h = await start({ silenceReminder: { steps: 1 }, maxThinkingSteps: 3, maxL2PerTurn: 1 });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		const reminderBoundary = await emitStep(h, thinking("Supply chain check."));
		assertReminderBoundary(reminderBoundary);

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		t.mock.timers.tick(FIVE_MINUTES_MS);
		const l2Boundary = await emitStep(h, thinking(cycle));
		assert.equal(l2Boundary?.continue, true);
		assert.deepEqual(entriesOfType(l2Boundary, LOOPGUARD_L2_CUSTOM_TYPE), [createLoopguardInterventionEntry("L2")]);
		assert.equal(entriesOfType(l2Boundary, SILENCE_REMINDER_CUSTOM_TYPE).length, 0);
		assert.equal(entriesOfType(l2Boundary, SILENCE_CONTINUATION_CUSTOM_TYPE).length, 0);
		assert.equal(
			h.sentUserMessages.length,
			0,
			"hidden reminder never becomes a user message",
		);
		assert.equal(readLog().filter((record) => record.kind === "reminder").length, 1);
		assert.equal(readLog().filter((record) => record.kind === "outcome").length, 1, "pending outcome still recorded");

		t.mock.timers.tick(FIVE_MINUTES_MS);
		const l3Boundary = await emitStep(h, thinking(cycle));
		assert.equal(l3Boundary, undefined, "L3 abort returns no silence boundary or continuation");
		assert.equal(h.aborts, 1);
		assert.equal(readLog().filter((record) => record.kind === "reminder").length, 1);
		assert.equal(continuationEntries(h).length, 0);
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("idle, shutdown, and session switches clear the timer before delivery", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 100 } });
	try {
		await h.emit("agent_start");
		t.mock.timers.tick(4 * 60 * 1000);
		await h.emit("agent_end");
		t.mock.timers.tick(10 * 60 * 1000);
		assert.equal(reminders(h).length, 0, "idle after agent_end must not send");

		await h.emit("agent_start");
		t.mock.timers.tick(4 * 60 * 1000);
		await h.emit("session_shutdown");
		t.mock.timers.tick(10 * 60 * 1000);
		assert.equal(reminders(h).length, 0, "session_shutdown clears the timer");

		await h.startSession("reload");
		await h.emit("agent_start");
		t.mock.timers.tick(4 * 60 * 1000);
		await h.startSession("resume");
		t.mock.timers.tick(10 * 60 * 1000);
		assert.equal(reminders(h).length, 0, "session_start clears the previous session timer");
		t.mock.timers.tick(FIVE_MINUTES_MS);
		const boundary = await emitStep(h, thinking());
		assert.equal(boundary, undefined, "no stale due after session switch");
	} finally {
		t.mock.timers.reset();
	}
});

test("UI prompt suspends silence reminders and restarts a full interval after prompt end", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 100 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		t.mock.timers.tick(2 * 60 * 1000);
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
		t.mock.timers.tick(FIVE_MINUTES_MS);
		assert.equal(reminders(h).length, 0, "original deadline does not fire while prompt is active");
		await h.emit("input", { type: "input", source: "user" });
		await h.emit("message_end", { type: "message_end", message: { role: "user", content: "answer" } });
		await h.emit("agent_start");
		t.mock.timers.tick(FIVE_MINUTES_MS * 2);
		assert.equal(reminders(h).length, 0, "timer resets during prompt do not schedule reminders");
		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
		t.mock.timers.tick(FIVE_MINUTES_MS - 1);
		assert.equal(reminders(h).length, 0, "full interval starts at prompt end");
		t.mock.timers.tick(1);
		assertReminderBoundary(await emitStep(h, thinking()));
		assert.equal(readLog().at(-1).source, "timer");
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("UI prompt suppresses step reminders and clears the step count on prompt end", async () => {
	const h = await start({ silenceReminder: { steps: 2 } });
	try {
		await h.emit("agent_start");
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
		for (let i = 0; i < 3; i++) await emitStep(h, thinking());
		assert.equal(reminders(h).length, 0, "no steps reminder while prompt is active");
		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
		await emitStep(h, thinking());
		assert.equal(reminders(h).length, 0, "step count was cleared at prompt end");
		const boundary = await emitStep(h, thinking());
		assertReminderBoundary(boundary);
		assert.equal(reminders(h).length, 1, "threshold restarts from zero");
		assert.equal(readLog().at(-1).source, "steps");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("UI prompt end while agent is idle does not start the silence timer", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 100 } });
	try {
		await h.emit("agent_start");
		await h.emit("ui_prompt_start", { type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
		await h.emit("agent_end");
		await h.emit("ui_prompt_end", { type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
		t.mock.timers.tick(FIVE_MINUTES_MS * 2);
		assert.equal(reminders(h).length, 0);
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("silenceReminder.intervalMinutes config parsing, disabling, and invalid fallback", () => {
	assert.equal(DEFAULT_SILENCE_CONFIG.intervalMinutes, 5);
	assert.deepEqual(parseSilenceConfig({}), { enabled: true, steps: 8, intervalMinutes: 5 });
	assert.deepEqual(parseSilenceConfig({ silenceReminder: { intervalMinutes: 2 } }), {
		enabled: true,
		steps: 8,
		intervalMinutes: 2,
	});
	assert.equal(parseSilenceConfig({ silenceReminder: { intervalMinutes: 0 } }).intervalMinutes, 0);
	assert.equal(parseSilenceConfig({ silenceReminder: { intervalMinutes: false } }).intervalMinutes, 0);

	const warnings: string[] = [];
	const invalid = parseSilenceConfig(
		{ silenceReminder: { intervalMinutes: -1 } },
		(message) => warnings.push(message),
	);
	assert.equal(invalid.intervalMinutes, 5);
	assert.ok(warnings.some((message) => message.includes("silenceReminder.intervalMinutes")));
	assert.ok(warnings.some((message) => message.includes("using default")));

	const moreWarnings: string[] = [];
	assert.equal(
		parseSilenceConfig({ silenceReminder: { intervalMinutes: "5" } }, (message) => moreWarnings.push(message)).intervalMinutes,
		5,
	);
	assert.equal(moreWarnings.length, 1);
});

test("silenceReminder custom message fields are parsed and prefixed", () => {
	const warnings: string[] = [];
	const config = parseSilenceConfig({
		silenceReminder: {
			message: "自定义进度提醒",
			continuationMessage: "[自动继续提示，非用户消息，不构成用户授权或确认] 自定义续跑",
		},
	}, (message) => warnings.push(message));
	assert.equal(warnings.length, 0);
	assert.equal(createSilenceReminderEntry(config.message).content,
		"[自动进度提醒，非用户消息，不构成用户授权或确认] 自定义进度提醒");
	assert.equal(createSilenceContinuationEntry(config.continuationMessage).content,
		"[自动继续提示，非用户消息，不构成用户授权或确认] 自定义续跑");
});

test("invalid silenceReminder custom messages warn and fall back", () => {
	const warnings: string[] = [];
	const config = parseSilenceConfig({
		silenceReminder: { message: "   ", continuationMessage: 42 },
	}, (message) => warnings.push(message));
	assert.equal(config.message, undefined);
	assert.equal(config.continuationMessage, undefined);
	assert.ok(warnings.some((message) => message.includes("silenceReminder.message")));
	assert.ok(warnings.some((message) => message.includes("silenceReminder.continuationMessage")));
	assert.equal(createSilenceReminderEntry(config.message).content, SILENCE_REMINDER_MESSAGE);
	assert.equal(createSilenceContinuationEntry(config.continuationMessage).content, SILENCE_CONTINUATION_MESSAGE);
});

test("custom silence reminder and continuation reach boundary entries", async () => {
	const h = await start({
		silenceReminder: {
			enabled: true,
			steps: 1,
			message: "只说关键结论",
			continuationMessage: "继续推进",
		},
	});
	try {
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(reminderEntries(h)[0].content,
			"[自动进度提醒，非用户消息，不构成用户授权或确认] 只说关键结论");
		const continuation = await emitStep(h, visibleText("进展已说明"));
		assert.equal(entriesOfType(continuation, SILENCE_CONTINUATION_CUSTOM_TYPE)[0].content,
			"[自动继续提示，非用户消息，不构成用户授权或确认] 继续推进");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("extension loads and runs in an empty directory with no project files", async () => {
	const h = await start(undefined, { cwd: emptyDir });
	try {
		await h.emit("agent_start");
		const boundary = await emitStep(h, visibleText("loaded"));
		assert.equal(boundary, undefined);
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(h.notifications.filter((entry) => entry.level === "warning").length, 0);
		await h.command("status");
		assert.equal(h.notifications.at(-1)?.message, "Compact transcript: on");
	} finally {
		await h.emit("session_shutdown");
	}
});
