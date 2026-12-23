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
	createSilenceState,
	DEFAULT_SILENCE_CONFIG,
	parseSilenceConfig,
	SILENCE_REMINDER_MESSAGE,
} from "../extensions/silence-reminder.ts";
import { L1_STEER_MESSAGE } from "../extensions/loop-intervention.ts";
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
const logPath = join(agentDir, "compact-transcript-silence.jsonl");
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

async function emitStep(h: ReturnType<typeof harness>, content: unknown, extra: Record<string, unknown> = {}) {
	return h.emit("turn_end", {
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
}

test("pure state machine counts thinking-only steps, resets on text and tool progress, and handles toolResults", () => {
	assert.ok(!SILENCE_REMINDER_MESSAGE.startsWith("停"));
	assert.match(SILENCE_REMINDER_MESSAGE, /继续执行/);
	assert.match(SILENCE_REMINDER_MESSAGE, /最终状态/);
	assert.match(SILENCE_REMINDER_MESSAGE, /无需等待确认/);
	const state = createSilenceState();
	const config = { enabled: true, steps: 3 };
	assert.equal(advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: thinking() } }, config).kind, "silent");
	assert.equal(state.streak, 1);
	assert.equal(advanceSilenceState(state, { outcome: "completed", message: { role: "assistant", content: visibleText() } }, config).kind, "text");
	assert.equal(state.streak, 0);
	assert.equal(advanceSilenceState(state, { outcome: "aborted", message: { role: "assistant", content: thinking() } }, config).kind, "ignored");
	assert.equal(advanceSilenceState(state, { outcome: "completed", message: { role: "user", content: thinking() } }, config).kind, "ignored");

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
	assert.equal(state.streak, 0);
});

test("defaults trigger at eight silent steps, steer once, and log reminder plus outcome", async () => {
	const h = await start(undefined);
	try {
		await h.emit("agent_start");
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 0, "no reminder before the threshold");
		assert.equal(readLog().length, 0);

		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
		assert.deepEqual(h.sentUserMessages[0], {
			content: SILENCE_REMINDER_MESSAGE,
			options: { deliverAs: "steer" },
		});

		let records = readLog();
		assert.equal(records.length, 1);
		assert.equal(records[0].kind, "reminder");
		assert.equal(records[0].sessionId, "test-session");
		assert.equal(records[0].cwd, process.cwd());
		assert.equal(records[0].steps, 8);
		assert.deepEqual(records[0].model, { provider: "test-provider", id: "test-model" });
		assert.ok(!Number.isNaN(Date.parse(records[0].timestamp)));

		await emitStep(h, thinking("Still thinking."));
		assert.equal(h.sentUserMessages.length, 1, "no second reminder in the same top-level turn");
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
		assert.equal(h.sentUserMessages.length, 0, "tool-call steps never trigger the reminder");

		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 0);
		await emitStep(h, toolCallStep);
		await emitStep(h, thinking());
		await emitStep(h, thinking(), { toolResults: [{ toolCallId: "call-1", content: "done" }] });
		assert.equal(h.sentUserMessages.length, 0, "tool calls and toolResults reset the streak");

		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 0);
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1, "thinking-only steps still trigger at the threshold");
		assert.equal(h.sentUserMessages[0].content, SILENCE_REMINDER_MESSAGE);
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
		assert.equal(h.sentUserMessages.length, 0);
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 0, "text reset the streak");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);

		await emitStep(h, visibleText("Here is the update."));
		assert.equal(readLog().at(-1).gotText, true);
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		for (let i = 0; i < 7; i++) await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 2, "new top-level user turn allows another reminder");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("repeated agent_start does not restore the silence per-turn allowance", async () => {
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);

		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1, "retry/compaction agent_start must not reopen the allowance");

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 2, "a true top-level boundary restores the allowance");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("injected steer messages do not count as a new top-level user turn", async () => {
	const h = await start({});
	try {
		await h.emit("agent_start");
		for (let i = 0; i < 8; i++) await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);

		await h.emit("message_end", {
			message: { role: "user", content: SILENCE_REMINDER_MESSAGE },
		});
		for (let i = 0; i < 8; i++) await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1, "injected steer must not reset the per-turn guard");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("config override, disable, invalid fallback and malformed user config", async () => {
	let h = await start({ silenceReminder: { enabled: true, steps: 2 } });
	try {
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 0);
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
		assert.equal(readLog()[0].steps, 2);
	} finally {
		await h.emit("session_shutdown");
	}

	h = await start({ silenceReminder: { enabled: false, steps: 2 } });
	try {
		await h.emit("agent_start");
		for (let i = 0; i < 6; i++) await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 0);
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
		assert.equal(h.sentUserMessages.length, 0);
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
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
		assert.equal(h.sentUserMessages.length, 0);
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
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
		assert.equal(h.sentUserMessages.length, 0, "project overrides must be ignored for reminders");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1, "executor sessions get the reminder too");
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
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
		assert.deepEqual(readLog().map((record) => record.kind), ["reminder"]);

		const stats = summarizeSilenceJsonl(readFileSync(logPath, "utf8"));
		assert.deepEqual(stats, {
			reminders: 1,
			failures: 0,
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
	writeFileSync(
		mixedPath,
		[
			JSON.stringify({ kind: "reminder", sessionId: "s", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/", steps: 5 }),
			JSON.stringify({ kind: "outcome", sessionId: "s", timestamp: "2026-01-01T00:00:01.000Z", cwd: "/", gotText: true }),
			JSON.stringify({ kind: "reminder", sessionId: "s", timestamp: "2026-01-01T00:00:02.000Z", cwd: "/", steps: 5 }),
			JSON.stringify({ kind: "outcome", sessionId: "s", timestamp: "2026-01-01T00:00:03.000Z", cwd: "/", gotText: false }),
			JSON.stringify({ kind: "failure", sessionId: "s", timestamp: "2026-01-01T00:00:04.000Z", cwd: "/", steps: 5, error: "boom" }),
			"{ malformed",
		].join("\n"),
	);
	const mixed = summarizeSilenceJsonl(readFileSync(mixedPath, "utf8"));
	assert.deepEqual(mixed, {
		reminders: 2,
		failures: 1,
		outcomes: 2,
		gotTextTrue: 1,
		gotTextFalse: 1,
		missingOutcomes: 0,
	});
	const customOutput = execFileSync(process.execPath, [scriptPath, mixedPath], { encoding: "utf8" });
	assert.match(customOutput, /Reminders: 2/);
	assert.match(customOutput, /Failures: 1/);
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

test("log and steer failures warn without breaking the reminder path", async () => {
	let h = await start({ silenceReminder: { steps: 1 } });
	try {
		mkdirSync(logPath);
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1, "reminder still sent when logging fails");
		assert.ok(
			h.notifications.some((entry) => entry.level === "warning" && entry.message.includes("could not write log")),
		);
	} finally {
		rmSync(logPath, { recursive: true, force: true });
		await h.emit("session_shutdown");
	}

	h = await start({ silenceReminder: { steps: 1 } });
	try {
		h.failNextSend(new Error("boom"));
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
		assert.deepEqual(readLog().map((record) => record.kind), ["failure"]);
		assert.equal(readLog()[0].error, "boom");
		assert.ok(
			h.notifications.some(
				(entry) => entry.level === "warning" && entry.message.includes("failed to send reminder") && entry.message.includes("boom"),
			),
		);
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1, "failed reminder is not retried in the same turn");
		assert.deepEqual(readLog().map((record) => record.kind), ["failure"], "no pending outcome for a failed reminder");
	} finally {
		await h.emit("session_shutdown");
	}

	h = await start({ silenceReminder: { steps: 1 } });
	try {
		(h.pi as any).sendUserMessage = () => {
			throw new Error("sync boom");
		};
		await h.emit("agent_start");
		await emitStep(h, thinking());
		assert.ok(
			h.notifications.some((entry) => entry.level === "warning" && entry.message.includes("sync boom")),
		);
	} finally {
		await h.emit("session_shutdown");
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

function reminders(h: ReturnType<typeof harness>) {
	return h.sentUserMessages.filter((message) => message.content === SILENCE_REMINDER_MESSAGE);
}

test("fixed interval reminder fires every five minutes and resets on a new user message", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 100 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		t.mock.timers.tick(FIVE_MINUTES_MS - 1);
		assert.equal(reminders(h).length, 0, "no timer reminder before five minutes");
		t.mock.timers.tick(1);
		assert.equal(reminders(h).length, 1);
		assert.deepEqual(h.sentUserMessages[0], {
			content: SILENCE_REMINDER_MESSAGE,
			options: { deliverAs: "steer" },
		});
		assert.match(h.sentUserMessages[0].content, /汇报/);
		assert.match(h.sentUserMessages[0].content, /继续执行/);
		assert.match(h.sentUserMessages[0].content, /无需等待确认/);
		let records = readLog();
		assert.equal(records.length, 1);
		assert.equal(records[0].kind, "reminder");
		assert.equal(records[0].source, "timer");
		assert.equal(records[0].steps, 100);

		t.mock.timers.tick(FIVE_MINUTES_MS - 1);
		assert.equal(reminders(h).length, 1, "next interval starts after the reminder");
		t.mock.timers.tick(1);
		assert.equal(reminders(h).length, 2);
		records = readLog();
		assert.deepEqual(records.map((record) => record.kind), ["reminder", "reminder"]);
		assert.deepEqual(records.map((record) => record.source), ["timer", "timer"]);

		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "next" });
		t.mock.timers.tick(FIVE_MINUTES_MS - 1);
		assert.equal(reminders(h).length, 2, "new user message restarts the interval");
		t.mock.timers.tick(1);
		assert.equal(reminders(h).length, 3);
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("steps reminder resets the fixed interval timer without an immediate resend", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 1 } });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		t.mock.timers.tick(4 * 60 * 1000);
		await emitStep(h, thinking());
		assert.equal(h.sentUserMessages.length, 1);
		assert.equal(h.sentUserMessages[0].content, SILENCE_REMINDER_MESSAGE);
		assert.equal(readLog()[0].source, "steps");

		t.mock.timers.tick(60 * 1000);
		assert.equal(h.sentUserMessages.length, 1, "original five-minute deadline was reset");
		t.mock.timers.tick(4 * 60 * 1000 - 1);
		assert.equal(h.sentUserMessages.length, 1);
		t.mock.timers.tick(1);
		assert.equal(h.sentUserMessages.length, 2);
		assert.equal(readLog().at(-1).source, "timer");
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("loopguard L1 intervention resets the fixed interval timer", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = await start({ silenceReminder: { steps: 100 }, maxThinkingSteps: 1 });
	try {
		await h.emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "turn" });
		await h.emit("agent_start");
		t.mock.timers.tick(4 * 60 * 1000);
		await emitStep(h, thinking(longReasoning("Timer reset")));
		assert.equal(h.sentUserMessages.length, 1);
		assert.equal(h.sentUserMessages[0].content, L1_STEER_MESSAGE);

		t.mock.timers.tick(60 * 1000);
		assert.equal(h.sentUserMessages.length, 1, "original five-minute deadline was reset by loopguard");
		t.mock.timers.tick(4 * 60 * 1000);
		assert.equal(h.sentUserMessages.length, 2);
		assert.equal(h.sentUserMessages[1].content, SILENCE_REMINDER_MESSAGE);
		assert.equal(readLog().filter((record) => record.kind === "reminder").at(-1).source, "timer");
	} finally {
		await h.emit("session_shutdown");
		t.mock.timers.reset();
	}
});

test("idle, shutdown, and session switches do not send timer reminders", async (t) => {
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
		assert.equal(reminders(h).length, 1);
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
		await emitStep(h, thinking());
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

test("extension loads and runs in an empty directory with no project files", async () => {
	const h = await start(undefined, { cwd: emptyDir });
	try {
		await h.emit("agent_start");
		await emitStep(h, visibleText("loaded"));
		assert.equal(h.sentUserMessages.length, 0);
		assert.equal(h.notifications.filter((entry) => entry.level === "warning").length, 0);
		await h.command("status");
		assert.equal(h.notifications.at(-1)?.message, "Compact transcript: on");
	} finally {
		await h.emit("session_shutdown");
	}
});
