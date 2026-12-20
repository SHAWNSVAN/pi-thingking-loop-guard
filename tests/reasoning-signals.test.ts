import assert from "node:assert/strict";
import test from "node:test";
import {
	classifyAssistantStep,
	DEFAULT_REASONING_SIGNAL_CONFIG,
	detectHardSignal,
	detectMaterialRestatement,
	detectNoveltyHard,
	evaluateCompletedStep,
	extractThinkingText,
	loadReasoningSignalConfig,
	noveltyStats,
	parseReasoningSignalConfig,
	ReasoningStreamMonitor,
	reasoningUnits,
	trailingReasoningCycle,
} from "../extensions/reasoning-signals.ts";

const config = { ...DEFAULT_REASONING_SIGNAL_CONFIG };

function uniqueSentences(count: number, prefix = "Step"): string {
	const lines: string[] = [];
	for (let i = 0; i < count; i++) {
		lines.push(
			`${prefix} ${i} inspects component ${i} and verifies behavior ${i} against requirement ${i} before moving on.`,
		);
	}
	return lines.join("\n");
}

function fixtureNormalReasoning(): string {
	return uniqueSentences(90, "Reasoning");
}

function fixtureMarkdownTable(): string {
	const rows = ["| id | name | status |", "| --- | --- | --- |"];
	for (let i = 0; i < 80; i++) {
		rows.push(`| row-${i} | service-${i} | state-${i} healthy |`);
	}
	return rows.join("\n");
}

function fixtureJsonDump(): string {
	const records: string[] = [];
	for (let i = 0; i < 40; i++) {
		records.push(
			JSON.stringify(
				{
					id: i,
					kind: "item",
					name: `record-${String(i).padStart(2, "0")}`,
					value: 100 + i,
				},
				null,
				2,
			),
		);
	}
	return records.join("\n");
}

function fixtureCss(): string {
	const rules: string[] = [];
	for (let i = 0; i < 80; i++) {
		rules.push(`.row-${i} { color: #${String(i).padStart(6, "0")}; width: ${i + 1}px; }`);
	}
	return rules.join("\n");
}

function fixtureLogs(): string {
	const lines: string[] = [];
	for (let i = 0; i < 80; i++) {
		lines.push(`2026-12-20T12:00:${String(i % 60).padStart(2, "0")}Z INFO request-${i} completed in ${i + 1}ms`);
	}
	return lines.join("\n");
}

const generatedFixtures = {
	normal: fixtureNormalReasoning(),
	table: fixtureMarkdownTable(),
	json: fixtureJsonDump(),
	css: fixtureCss(),
	logs: fixtureLogs(),
};

test("config defaults and user-level parsing", () => {
	assert.deepEqual(parseReasoningSignalConfig(undefined), DEFAULT_REASONING_SIGNAL_CONFIG);
	assert.deepEqual(
		parseReasoningSignalConfig({
			minReasoningChars: 1024,
			maxThinkingSteps: 2,
			similarityThreshold: 0.7,
			minReasoningSentenceChars: 6,
			minReasoningSentences: 10,
			minReasoningNoveltyRatio: 0.1,
			maxRepeatedReasoningCycleChars: 32,
			minRepeatedReasoningCycleChars: 128,
			maxL1PerTurn: 1,
			maxL2PerTurn: 2,
		}),
		{
			minReasoningChars: 1024,
			maxThinkingSteps: 2,
			similarityThreshold: 0.7,
			minReasoningSentenceChars: 6,
			minReasoningSentences: 10,
			minReasoningNoveltyRatio: 0.1,
			maxRepeatedReasoningCycleChars: 32,
			minRepeatedReasoningCycleChars: 128,
			maxL1PerTurn: 1,
			maxL2PerTurn: 2,
		},
	);
	const warnings: string[] = [];
	const parsed = parseReasoningSignalConfig(
		{ minReasoningChars: "2048", similarityThreshold: 2, maxThinkingSteps: 0 },
		(message) => warnings.push(message),
	);
	assert.equal(parsed.minReasoningChars, 2048);
	assert.equal(parsed.similarityThreshold, 0.8);
	assert.equal(parsed.maxThinkingSteps, 3);
	assert.equal(warnings.length, 3);
	const loaded = loadReasoningSignalConfig("/definitely/missing/config.json");
	assert.deepEqual(loaded, DEFAULT_REASONING_SIGNAL_CONFIG);
});

test("reasoning-only step counts only long thinking with no text or tool call", () => {
	const long = uniqueSentences(60, "Explore");
	assert.ok(long.length >= config.minReasoningChars);
	const positive = evaluateCompletedStep(
		{ visibleText: false, hasToolCall: false, thinking: long },
		config,
	);
	assert.equal(positive.softReason, "reasoning-only");
	assert.equal(positive.hardReason, undefined);

	const short = evaluateCompletedStep(
		{ visibleText: false, hasToolCall: false, thinking: "A short burst of thought." },
		config,
	);
	assert.equal(short.softReason, undefined, "short bursts are neutral");

	const withText = evaluateCompletedStep(
		{ visibleText: true, hasToolCall: false, thinking: long },
		config,
	);
	assert.equal(withText.progress, true);
	assert.equal(withText.softReason, undefined);
	assert.equal(withText.hardReason, undefined);

	const withTool = evaluateCompletedStep(
		{ visibleText: false, hasToolCall: true, thinking: long },
		config,
	);
	assert.equal(withTool.progress, true);
	assert.equal(withTool.softReason, undefined);
	assert.equal(withTool.hardReason, undefined);
});

test("visible progress suppresses hard signals in the same completed step", () => {
	const cycle = "abc".repeat(100);
	for (const extra of [
		{ visibleText: true, hasToolCall: false },
		{ visibleText: false, hasToolCall: true },
	]) {
		const result = evaluateCompletedStep({ ...extra, thinking: cycle }, config);
		assert.equal(result.progress, true);
		assert.equal(result.hardReason, undefined);
		assert.equal(result.softReason, undefined);
	}
});

test("material restatement uses containment of qualifying sentences", () => {
	const previous = uniqueSentences(100, "Previous");
	const previousSentences = reasoningUnits(previous, config.minReasoningSentenceChars);
	const currentSentences = previousSentences.slice(0, 64);
	const positive = currentSentences.join("\n");
	assert.equal(detectMaterialRestatement(positive, previous, config), true);
	assert.ok(currentSentences.length < previousSentences.length, "Jaccard would be far below 0.8");

	const mixed = [...previousSentences.slice(0, 32), ...uniqueSentences(32, "Fresh").split("\n")].join("\n");
	assert.equal(detectMaterialRestatement(mixed, previous, config), false);

	const shortRestatement = previousSentences.slice(0, 5).join("\n");
	assert.equal(detectMaterialRestatement(shortRestatement, previous, config), false);

	assert.equal(detectMaterialRestatement(positive, undefined, config), false);

	const step = evaluateCompletedStep(
		{
			visibleText: false,
			hasToolCall: false,
			thinking: positive,
			previousThinking: previous,
		},
		config,
	);
	assert.equal(step.softReason, "repeated-material");
});

test("novelty hard signal detects exhausted material and ignores normal/generated fixtures", () => {
	const repeated = Array.from({ length: 72 }, () => "The same constraint is re-evaluated again.").join("\n");
	const stats = noveltyStats(repeated, config);
	assert.ok(stats.total >= config.minReasoningSentences);
	assert.ok(stats.ratio < config.minReasoningNoveltyRatio);
	assert.equal(detectNoveltyHard(repeated, config), true);

	const normalStats = noveltyStats(fixtureNormalReasoning(), config);
	assert.ok(normalStats.ratio > 0.9);
	assert.equal(detectNoveltyHard(fixtureNormalReasoning(), config), false);

	for (const [name, fixture] of Object.entries(generatedFixtures)) {
		const measured = noveltyStats(fixture, config);
		assert.ok(
			measured.total < config.minReasoningSentences || measured.ratio >= 0.35,
			`${name} novelty ${measured.ratio} should stay >= 0.35 or below the unit floor`,
		);
		assert.equal(detectNoveltyHard(fixture, config), false, `${name} must not trip novelty`);
		assert.equal(detectHardSignal(fixture, config), undefined, `${name} must not trip a hard signal`);
	}
});

test("generated negative fixtures with enough units keep novelty >= 0.35", () => {
	for (const name of ["normal", "table", "json", "css", "logs"]) {
		const fixture = generatedFixtures[name as keyof typeof generatedFixtures];
		const measured = noveltyStats(fixture, config);
		assert.ok(measured.total >= config.minReasoningSentences, `${name} fixture must exceed unit floor`);
		assert.ok(measured.ratio >= 0.35, `${name} novelty ${measured.ratio} < 0.35`);
	}
});

test("tail cycle detects short exact periods and rejects dividers and near repeats", () => {
	const cycle = "好的，继续。".repeat(60);
	assert.ok(trailingReasoningCycle(cycle, config) >= config.minRepeatedReasoningCycleChars);
	assert.equal(detectHardSignal(cycle, config), "tail-cycle");

	const divider = "=".repeat(400);
	assert.equal(trailingReasoningCycle(divider, config), 0, "one-character period is rejected");
	assert.equal(detectHardSignal(divider, config), undefined);

	const nearRepeat = `${"abcd".repeat(70)}abce${"abcd".repeat(20)}`;
	assert.equal(trailingReasoningCycle(nearRepeat, config), 0, "near repeats are not exact cycles");

	const noveltyOnly = [
		"The first long sentence describes the invariant that must remain true across every retry.",
		"The second long sentence describes the ordering guarantee between queued messages and turns.",
		"The third long sentence describes how the abort path stops the current operation cleanly.",
	]
		.join("\n")
		.repeat(30);
	assert.equal(trailingReasoningCycle(noveltyOnly, config), 0);
	assert.equal(detectHardSignal(noveltyOnly, config), "novelty");
});

test("completed step classification ignores aborted, error, and non-assistant messages", () => {
	const content = [
		{ type: "thinking", thinking: "First thought." },
		{ type: "text", text: "Visible answer." },
		{ type: "toolCall", id: "1", name: "read", arguments: {} },
	];
	const message = { role: "assistant", content, stopReason: "stop" };
	const classified = classifyAssistantStep({ message, outcome: "completed" });
	assert.deepEqual(classified, {
		accepted: true,
		visibleText: true,
		hasToolCall: true,
		thinking: "First thought.",
	});
	assert.equal(extractThinkingText(message), "First thought.");
	assert.equal(classifyAssistantStep({ message, outcome: "aborted" }).accepted, false);
	assert.equal(classifyAssistantStep({ message: { ...message, stopReason: "error" } }).accepted, false);
	assert.equal(classifyAssistantStep({ message: { role: "user", content: "hi" } }).accepted, false);
	assert.equal(
		classifyAssistantStep({ message: { role: "assistant", content: [{ type: "text", text: "ok" }] }, toolResults: [{}] })
			.hasToolCall,
		true,
	);
});

test("stream monitor collects provisional candidates while completed detection confirms final text", () => {
	const monitor = new ReasoningStreamMonitor(config);
	const cycle = "abc".repeat(100);
	for (let i = 0; i < cycle.length; i += 20) monitor.push(cycle.slice(i, i + 20));
	assert.equal(monitor.provisional, "tail-cycle");
	assert.ok(monitor.textLength >= 300);

	const resolved = `${cycle}\n${uniqueSentences(90, "Recovered")}`;
	assert.equal(detectHardSignal(resolved, config), undefined, "early repetition is not confirmed after real progress");

	monitor.reset();
	const repeated = Array.from({ length: 72 }, () => "一样的句子反复出现。").join("\n");
	monitor.sync(repeated);
	assert.ok(monitor.provisional === "novelty" || monitor.provisional === "tail-cycle");
	assert.equal(detectHardSignal(repeated, config) !== undefined, true);
});
