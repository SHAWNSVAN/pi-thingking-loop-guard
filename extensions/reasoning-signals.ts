import { readFileSync } from "node:fs";

export type ReasoningSignalConfig = {
	minReasoningChars: number;
	maxThinkingSteps: number;
	similarityThreshold: number;
	minReasoningSentenceChars: number;
	minReasoningSentences: number;
	minReasoningNoveltyRatio: number;
	maxRepeatedReasoningCycleChars: number;
	minRepeatedReasoningCycleChars: number;
	maxL1PerTurn: number;
	maxL2PerTurn: number;
};

export const DEFAULT_REASONING_SIGNAL_CONFIG: ReasoningSignalConfig = {
	minReasoningChars: 2048,
	maxThinkingSteps: 3,
	similarityThreshold: 0.8,
	minReasoningSentenceChars: 8,
	minReasoningSentences: 64,
	minReasoningNoveltyRatio: 0.05,
	maxRepeatedReasoningCycleChars: 64,
	minRepeatedReasoningCycleChars: 256,
	maxL1PerTurn: 2,
	maxL2PerTurn: 1,
};

export type ReasoningSignalWarning = (message: string) => void;

const noWarning: ReasoningSignalWarning = () => {};

function warn(configWarn: ReasoningSignalWarning, detail: string): void {
	configWarn(`Compact transcript loop guard: ${detail}; using default.`);
}

function integerField(
	source: Record<string, unknown>,
	field: string,
	fallback: number,
	minimum: number,
	configWarn: ReasoningSignalWarning,
): number {
	const value = source[field];
	if (value === undefined) return fallback;
	if (typeof value === "number" && Number.isInteger(value) && value >= minimum) return value;
	warn(configWarn, `"${field}" must be an integer >= ${minimum}`);
	return fallback;
}

function ratioField(
	source: Record<string, unknown>,
	field: string,
	fallback: number,
	configWarn: ReasoningSignalWarning,
): number {
	const value = source[field];
	if (value === undefined) return fallback;
	if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) return value;
	warn(configWarn, `"${field}" must be a number between 0 and 1`);
	return fallback;
}

export function parseReasoningSignalConfig(
	root: unknown,
	configWarn: ReasoningSignalWarning = noWarning,
): ReasoningSignalConfig {
	const defaults = { ...DEFAULT_REASONING_SIGNAL_CONFIG };
	if (root === undefined || root === null) return defaults;
	if (typeof root !== "object" || Array.isArray(root)) {
		warn(configWarn, "config must be a JSON object");
		return defaults;
	}
	const source = root as Record<string, unknown>;
	return {
		minReasoningChars: integerField(source, "minReasoningChars", defaults.minReasoningChars, 1, configWarn),
		maxThinkingSteps: integerField(source, "maxThinkingSteps", defaults.maxThinkingSteps, 1, configWarn),
		similarityThreshold: ratioField(source, "similarityThreshold", defaults.similarityThreshold, configWarn),
		minReasoningSentenceChars: integerField(
			source,
			"minReasoningSentenceChars",
			defaults.minReasoningSentenceChars,
			1,
			configWarn,
		),
		minReasoningSentences: integerField(
			source,
			"minReasoningSentences",
			defaults.minReasoningSentences,
			1,
			configWarn,
		),
		minReasoningNoveltyRatio: ratioField(
			source,
			"minReasoningNoveltyRatio",
			defaults.minReasoningNoveltyRatio,
			configWarn,
		),
		maxRepeatedReasoningCycleChars: integerField(
			source,
			"maxRepeatedReasoningCycleChars",
			defaults.maxRepeatedReasoningCycleChars,
			0,
			configWarn,
		),
		minRepeatedReasoningCycleChars: integerField(
			source,
			"minRepeatedReasoningCycleChars",
			defaults.minRepeatedReasoningCycleChars,
			2,
			configWarn,
		),
		maxL1PerTurn: integerField(source, "maxL1PerTurn", defaults.maxL1PerTurn, 0, configWarn),
		maxL2PerTurn: integerField(source, "maxL2PerTurn", defaults.maxL2PerTurn, 0, configWarn),
	};
}

export function loadReasoningSignalConfig(
	path: string,
	configWarn: ReasoningSignalWarning = noWarning,
): ReasoningSignalConfig {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as { code?: string } | undefined)?.code === "ENOENT") {
			return { ...DEFAULT_REASONING_SIGNAL_CONFIG };
		}
		warn(configWarn, `could not read ${path}`);
		return { ...DEFAULT_REASONING_SIGNAL_CONFIG };
	}
	try {
		return parseReasoningSignalConfig(JSON.parse(text), configWarn);
	} catch {
		warn(configWarn, `${path} is not valid JSON`);
		return { ...DEFAULT_REASONING_SIGNAL_CONFIG };
	}
}

export type AssistantStep = {
	accepted: boolean;
	visibleText: boolean;
	hasToolCall: boolean;
	thinking: string;
};

export function extractThinkingText(message: unknown): string {
	if (!message || typeof message !== "object") return "";
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return "";
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const block = part as Record<string, unknown>;
		if (block.type === "thinking" && typeof block.thinking === "string") {
			parts.push(block.thinking);
		}
	}
	return parts.join("\n");
}

export function classifyAssistantStep(input: {
	message?: unknown;
	outcome?: unknown;
	toolResults?: unknown;
}): AssistantStep {
	const ignored: AssistantStep = {
		accepted: false,
		visibleText: false,
		hasToolCall: false,
		thinking: "",
	};
	if (input.outcome !== undefined && input.outcome !== "completed") return ignored;
	const message = input.message;
	if (!message || typeof message !== "object") return ignored;
	const record = message as Record<string, unknown>;
	if (record.role !== "assistant") return ignored;
	if (record.stopReason === "aborted" || record.stopReason === "error") return ignored;

	let visibleText = false;
	let hasToolCall = Array.isArray(input.toolResults) && input.toolResults.length > 0;
	const thinkingParts: string[] = [];
	const content = record.content;
	if (typeof content === "string") {
		visibleText = content.trim().length > 0;
	} else if (Array.isArray(content)) {
		for (const part of content) {
			if (!part || typeof part !== "object") continue;
			const block = part as Record<string, unknown>;
			if (block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) {
				visibleText = true;
			}
			if (block.type === "toolCall") hasToolCall = true;
			if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.length > 0) {
				thinkingParts.push(block.thinking);
			}
		}
	}
	return {
		accepted: true,
		visibleText,
		hasToolCall,
		thinking: thinkingParts.join("\n"),
	};
}

const SENTENCE_TERMINATOR = /[.!?。！？…\n]/;

export function reasoningUnits(text: string, minChars: number): string[] {
	const units: string[] = [];
	let start = 0;
	for (let index = 0; index < text.length; index++) {
		if (!SENTENCE_TERMINATOR.test(text[index]!)) continue;
		const unit = text.slice(start, index + 1).trim();
		start = index + 1;
		if (unit.length >= minChars) units.push(unit);
	}
	const trailing = text.slice(start).trim();
	if (trailing.length >= minChars) units.push(trailing);
	return units;
}

export type NoveltyStats = {
	total: number;
	distinct: number;
	ratio: number;
};

export function noveltyStats(text: string, config: ReasoningSignalConfig): NoveltyStats {
	const units = reasoningUnits(text, config.minReasoningSentenceChars);
	const distinct = new Set(units).size;
	const total = units.length;
	return { total, distinct, ratio: total === 0 ? 1 : distinct / total };
}

export function detectNoveltyHard(text: string, config: ReasoningSignalConfig): boolean {
	const stats = noveltyStats(text, config);
	return stats.total >= config.minReasoningSentences && stats.ratio < config.minReasoningNoveltyRatio;
}

export function containment(current: ReadonlySet<string>, previous: ReadonlySet<string>): number {
	if (current.size === 0 || previous.size === 0) return 0;
	let shared = 0;
	for (const unit of current) {
		if (previous.has(unit)) shared += 1;
	}
	return shared / current.size;
}

export function detectMaterialRestatement(
	currentThinking: string,
	previousThinking: string | undefined,
	config: ReasoningSignalConfig,
): boolean {
	if (!previousThinking || !currentThinking) return false;
	const currentUnits = reasoningUnits(currentThinking, config.minReasoningSentenceChars);
	if (currentUnits.length < config.minReasoningSentences) return false;
	const previousUnits = reasoningUnits(previousThinking, config.minReasoningSentenceChars);
	if (previousUnits.length === 0) return false;
	const currentSet = new Set(currentUnits);
	const previousSet = new Set(previousUnits);
	return containment(currentSet, previousSet) >= config.similarityThreshold;
}

function periodicTail(text: string, maxPeriod: number, minSpan: number): number {
	if (maxPeriod < 1 || text.length < minSpan) return 0;
	for (let period = 1; period <= maxPeriod && period <= text.length; period++) {
		const template = text.slice(text.length - period);
		if (new Set(template).size < 2) continue;
		const need = Math.max(minSpan, 2 * period) - period;
		const limit = Math.min(text.length - period, need);
		let matched = 0;
		while (
			matched < limit &&
			text[text.length - period - 1 - matched] === text[text.length - 1 - matched]
		) {
			matched += 1;
		}
		if (matched >= need) return matched + period;
	}
	return 0;
}

export function trailingReasoningCycle(text: string, config: ReasoningSignalConfig): number {
	return periodicTail(
		text,
		config.maxRepeatedReasoningCycleChars,
		config.minRepeatedReasoningCycleChars,
	);
}

export type HardSignalReason = "tail-cycle" | "novelty";
export type SoftStallReason = "reasoning-only" | "repeated-material";

export function detectHardSignal(
	thinking: string,
	config: ReasoningSignalConfig,
): HardSignalReason | undefined {
	if (!thinking) return undefined;
	if (trailingReasoningCycle(thinking, config) > 0) return "tail-cycle";
	if (detectNoveltyHard(thinking, config)) return "novelty";
	return undefined;
}

export type CompletedStepSignals = {
	progress: boolean;
	hardReason?: HardSignalReason;
	softReason?: SoftStallReason;
};

export function evaluateCompletedStep(
	step: { visibleText: boolean; hasToolCall: boolean; thinking: string; previousThinking?: string },
	config: ReasoningSignalConfig,
): CompletedStepSignals {
	const progress = step.visibleText || step.hasToolCall;
	const hardReason = detectHardSignal(step.thinking, config);
	if (progress) return { progress, ...(hardReason ? { hardReason } : {}) };

	let softReason: SoftStallReason | undefined;
	if (detectMaterialRestatement(step.thinking, step.previousThinking, config)) {
		softReason = "repeated-material";
	} else if (step.thinking.length >= config.minReasoningChars) {
		softReason = "reasoning-only";
	}
	return {
		progress,
		...(hardReason ? { hardReason } : {}),
		...(softReason ? { softReason } : {}),
	};
}

const CYCLE_CHECK_STRIDE = 32;

export class ReasoningStreamMonitor {
	private text = "";
	private pending = "";
	private seen = new Set<string>();
	private total = 0;
	private lastCycleCheck = 0;
	private candidate: HardSignalReason | undefined;
	private readonly config: ReasoningSignalConfig;

	constructor(config: ReasoningSignalConfig) {
		this.config = config;
	}

	get provisional(): HardSignalReason | undefined {
		return this.candidate;
	}

	get textLength(): number {
		return this.text.length;
	}

	reset(): void {
		this.text = "";
		this.pending = "";
		this.seen = new Set();
		this.total = 0;
		this.lastCycleCheck = 0;
		this.candidate = undefined;
	}

	sync(fullText: string): HardSignalReason | undefined {
		if (!fullText) return this.candidate;
		if (fullText === this.text) return this.candidate;
		if (fullText.startsWith(this.text)) return this.push(fullText.slice(this.text.length));
		this.reset();
		return this.push(fullText);
	}

	push(delta: string): HardSignalReason | undefined {
		if (!delta) return this.candidate;
		this.text += delta;
		this.pending += delta;
		let start = 0;
		for (let index = 0; index < this.pending.length; index++) {
			if (!SENTENCE_TERMINATOR.test(this.pending[index]!)) continue;
			const unit = this.pending.slice(start, index + 1).trim();
			start = index + 1;
			if (unit.length < this.config.minReasoningSentenceChars) continue;
			this.total += 1;
			this.seen.add(unit);
		}
		this.pending = this.pending.slice(start);

		if (this.candidate) return this.candidate;
		if (this.text.length - this.lastCycleCheck < CYCLE_CHECK_STRIDE) return this.candidate;
		this.lastCycleCheck = this.text.length;
		if (trailingReasoningCycle(this.text, this.config) > 0) {
			this.candidate = "tail-cycle";
			return this.candidate;
		}
		if (
			this.total >= this.config.minReasoningSentences &&
			this.seen.size / this.total < this.config.minReasoningNoveltyRatio
		) {
			this.candidate = "novelty";
		}
		return this.candidate;
	}
}
