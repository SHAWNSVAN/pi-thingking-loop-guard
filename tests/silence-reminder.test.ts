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
	SILENCE_REMINDER_MESSAGE,
} from "../extensions/silence-reminder.ts";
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
