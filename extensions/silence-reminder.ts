import { readFileSync } from "node:fs";

export type SilenceReminderConfig = {
	enabled: boolean;
	steps: number;
	intervalMinutes: number;
	message?: string;
	continuationMessage?: string;
};

export const DEFAULT_SILENCE_CONFIG: SilenceReminderConfig = {
	enabled: true,
	steps: 8,
	intervalMinutes: 5,
};

export type SilenceReminderTrigger = "steps" | "timer";

export const SILENCE_CONFIG_FIELD = "silenceReminder";
export const SILENCE_LOG_FILENAME = "compact-transcript-silence.jsonl";
export const SILENCE_REMINDER_CUSTOM_TYPE = "compact-transcript-silence-reminder";
export const SILENCE_CONTINUATION_CUSTOM_TYPE = "compact-transcript-silence-continuation";
export const SILENCE_REMINDER_PREFIX = "[自动进度提醒，非用户消息，不构成用户授权或确认]";
export const SILENCE_CONTINUATION_PREFIX = "[自动继续提示，非用户消息，不构成用户授权或确认]";
export const SILENCE_REMINDER_MESSAGE =
	`${SILENCE_REMINDER_PREFIX} 请简要说明当前进展、卡点和下一步，并继续当前已授权的任务；任务完成或受阻时直接返回任务要求的最终状态。在本回合剩下的步骤和后续几个回合里，别长时间只有工具调用而没有一句面向用户的话；何时开口由你判断，不必每次调用都说明。`;
export const SILENCE_CONTINUATION_MESSAGE =
	`${SILENCE_CONTINUATION_PREFIX} 上一条自动提醒不是结束条件。若任务仍在进行，继续当前已授权的任务并调用工具推进；若任务已完成或受阻，直接返回任务要求的最终状态并停止。`;

export type SilenceBoundaryEntry = {
	type: "custom_message";
	customType: string;
	content: string;
	display: false;
};

export function withSilencePrefix(prefix: string, text: string): string {
	const trimmed = text.trim();
	return trimmed.startsWith(prefix) ? trimmed : `${prefix} ${trimmed}`;
}

export function createSilenceReminderEntry(message: string = SILENCE_REMINDER_MESSAGE): SilenceBoundaryEntry {
	return {
		type: "custom_message",
		customType: SILENCE_REMINDER_CUSTOM_TYPE,
		content: message,
		display: false,
	};
}

export function createSilenceContinuationEntry(message: string = SILENCE_CONTINUATION_MESSAGE): SilenceBoundaryEntry {
	return {
		type: "custom_message",
		customType: SILENCE_CONTINUATION_CUSTOM_TYPE,
		content: message,
		display: false,
	};
}

export type SilenceWarning = (message: string) => void;

const noWarning: SilenceWarning = () => {};

function configWarning(warn: SilenceWarning, detail: string): void {
	warn(`Compact transcript silence reminder: ${detail}; using default.`);
}

function parseCustomMessage(
	source: Record<string, unknown>,
	key: "message" | "continuationMessage",
	prefix: string,
	warn: SilenceWarning,
): string | undefined {
	const raw = source[key];
	if (raw === undefined) return undefined;
	if (typeof raw !== "string" || !raw.trim()) {
		configWarning(warn, `"${SILENCE_CONFIG_FIELD}.${key}" must be a non-empty string`);
		return undefined;
	}
	return withSilencePrefix(prefix, raw);
}

export function parseSilenceConfig(root: unknown, warn: SilenceWarning = noWarning): SilenceReminderConfig {
	const fallback = { ...DEFAULT_SILENCE_CONFIG };
	if (root === undefined || root === null) return fallback;
	if (typeof root !== "object" || Array.isArray(root)) {
		configWarning(warn, "config must be a JSON object");
		return fallback;
	}
	const raw = (root as Record<string, unknown>)[SILENCE_CONFIG_FIELD];
	if (raw === undefined) return fallback;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		configWarning(warn, `"${SILENCE_CONFIG_FIELD}" must be an object`);
		return fallback;
	}

	const source = raw as Record<string, unknown>;
	let enabled = fallback.enabled;
	if (source.enabled !== undefined) {
		if (typeof source.enabled === "boolean") {
			enabled = source.enabled;
		} else {
			configWarning(warn, `"${SILENCE_CONFIG_FIELD}.enabled" must be boolean`);
		}
	}

	let steps = fallback.steps;
	if (source.steps !== undefined) {
		if (typeof source.steps === "number" && Number.isInteger(source.steps) && source.steps > 0) {
			steps = source.steps;
		} else {
			configWarning(warn, `"${SILENCE_CONFIG_FIELD}.steps" must be a positive integer`);
		}
	}

	let intervalMinutes = fallback.intervalMinutes;
	if (source.intervalMinutes !== undefined) {
		if (source.intervalMinutes === false) {
			intervalMinutes = 0;
		} else if (
			typeof source.intervalMinutes === "number" &&
			Number.isFinite(source.intervalMinutes) &&
			source.intervalMinutes >= 0
		) {
			intervalMinutes = source.intervalMinutes;
		} else {
			configWarning(warn, `"${SILENCE_CONFIG_FIELD}.intervalMinutes" must be a non-negative number or false`);
		}
	}

	const result: SilenceReminderConfig = { enabled, steps, intervalMinutes };
	const message = parseCustomMessage(source, "message", SILENCE_REMINDER_PREFIX, warn);
	if (message !== undefined) result.message = message;
	const continuationMessage = parseCustomMessage(
		source,
		"continuationMessage",
		SILENCE_CONTINUATION_PREFIX,
		warn,
	);
	if (continuationMessage !== undefined) result.continuationMessage = continuationMessage;
	return result;
}

export function loadSilenceConfig(path: string, warn: SilenceWarning = noWarning): SilenceReminderConfig {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as { code?: string } | undefined)?.code === "ENOENT") return { ...DEFAULT_SILENCE_CONFIG };
		configWarning(warn, `could not read ${path}`);
		return { ...DEFAULT_SILENCE_CONFIG };
	}
	try {
		return parseSilenceConfig(JSON.parse(text), warn);
	} catch {
		configWarning(warn, `${path} is not valid JSON`);
		return { ...DEFAULT_SILENCE_CONFIG };
	}
}

export type SilenceReminderState = {
	streak: number;
	remindedThisTurn: boolean;
	pendingOutcome: boolean;
	timerReminderDue: boolean;
	continuationEligible: boolean;
};

export function createSilenceState(): SilenceReminderState {
	return {
		streak: 0,
		remindedThisTurn: false,
		pendingOutcome: false,
		timerReminderDue: false,
		continuationEligible: false,
	};
}

export function beginTopLevelTurn(state: SilenceReminderState): void {
	state.remindedThisTurn = false;
	state.timerReminderDue = false;
	state.continuationEligible = false;
}

export function markSilenceReminderDelivered(state: SilenceReminderState): void {
	state.pendingOutcome = true;
	state.continuationEligible = true;
}

export function markSilenceTimerDue(state: SilenceReminderState): void {
	state.timerReminderDue = true;
}

export function discardSilenceTimerDue(state: SilenceReminderState): void {
	state.timerReminderDue = false;
}

export function consumeSilenceTimerDue(state: SilenceReminderState): boolean {
	if (!state.timerReminderDue) return false;
	state.timerReminderDue = false;
	return true;
}

export function discardSilenceContinuation(state: SilenceReminderState): void {
	state.continuationEligible = false;
}

export type SilenceStepInput = {
	message?: unknown;
	outcome?: unknown;
	toolResults?: unknown;
};

export type SilenceStepResult = {
	kind: "ignored" | "text" | "progress" | "silent" | "neutral";
	outcome?: { gotText: boolean };
	remind: boolean;
	continuation: boolean;
};

type StepClassification = {
	accepted: boolean;
	visibleText: boolean;
	hasToolCall: boolean;
	thinking: boolean;
};

function classifyAssistantStep(input: SilenceStepInput): StepClassification {
	const ignored = { accepted: false, visibleText: false, hasToolCall: false, thinking: false };
	if (input.outcome !== undefined && input.outcome !== "completed") return ignored;
	const message = input.message;
	if (!message || typeof message !== "object") return ignored;
	const record = message as Record<string, unknown>;
	if (record.role !== "assistant") return ignored;
	if (record.stopReason === "aborted" || record.stopReason === "error") return ignored;

	let visibleText = false;
	let hasToolCall = Array.isArray(input.toolResults) && input.toolResults.length > 0;
	let thinking = false;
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
			if (block.type === "toolCall") {
				hasToolCall = true;
			}
			if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim().length > 0) {
				thinking = true;
			}
		}
	}
	return { accepted: true, visibleText, hasToolCall, thinking };
}

export function advanceSilenceState(
	state: SilenceReminderState,
	input: SilenceStepInput,
	config: SilenceReminderConfig,
	options: { suppressReminder?: boolean } = {},
): SilenceStepResult {
	const step = classifyAssistantStep(input);
	if (!step.accepted) return { kind: "ignored", remind: false, continuation: false };

	let outcome: { gotText: boolean } | undefined;
	const consumedPendingOutcome = state.pendingOutcome;
	if (state.pendingOutcome) {
		outcome = { gotText: step.visibleText };
		state.pendingOutcome = false;
	}
	const continuationEligible = state.continuationEligible;
	state.continuationEligible = false;
	const continuation = consumedPendingOutcome && continuationEligible && step.visibleText && !step.hasToolCall;

	if (step.visibleText || step.hasToolCall) {
		state.streak = 0;
		return { kind: step.visibleText ? "text" : "progress", outcome, remind: false, continuation };
	}
	if (!step.thinking) {
		return { kind: "neutral", outcome, remind: false, continuation };
	}

	state.streak += 1;
	if (config.enabled && !state.remindedThisTurn && state.streak >= config.steps) {
		if (options.suppressReminder) return { kind: "silent", outcome, remind: false, continuation };
		state.remindedThisTurn = true;
		state.streak = 0;
		return { kind: "silent", outcome, remind: true, continuation };
	}
	return { kind: "silent", outcome, remind: false, continuation };
}

export type SilenceModelInfo = {
	provider?: string;
	id?: string;
};

export function modelInfoFrom(source: unknown): SilenceModelInfo | undefined {
	if (!source || typeof source !== "object") return undefined;
	const record = source as Record<string, unknown>;
	const provider = typeof record.provider === "string" && record.provider ? record.provider : undefined;
	const id =
		typeof record.id === "string" && record.id
			? record.id
			: typeof record.model === "string" && record.model
				? record.model
				: undefined;
	if (!provider && !id) return undefined;
	return {
		...(provider ? { provider } : {}),
		...(id ? { id } : {}),
	};
}

export type SilenceReminderRecord = {
	kind: "reminder";
	sessionId: string;
	timestamp: string;
	cwd: string;
	steps: number;
	source?: SilenceReminderTrigger;
	model?: SilenceModelInfo;
};

export type SilenceOutcomeRecord = {
	kind: "outcome";
	sessionId: string;
	timestamp: string;
	cwd: string;
	gotText: boolean;
	model?: SilenceModelInfo;
};

export type SilenceContinuationRecord = {
	kind: "continuation";
	sessionId: string;
	timestamp: string;
	cwd: string;
	model?: SilenceModelInfo;
};

export function createSilenceReminderRecord(input: {
	sessionId: string;
	timestamp: string;
	cwd: string;
	steps: number;
	source?: SilenceReminderTrigger;
	model?: SilenceModelInfo;
}): SilenceReminderRecord {
	return {
		kind: "reminder",
		sessionId: input.sessionId,
		timestamp: input.timestamp,
		cwd: input.cwd,
		steps: input.steps,
		...(input.source ? { source: input.source } : {}),
		...(input.model ? { model: input.model } : {}),
	};
}

export function createSilenceOutcomeRecord(input: {
	sessionId: string;
	timestamp: string;
	cwd: string;
	gotText: boolean;
	model?: SilenceModelInfo;
}): SilenceOutcomeRecord {
	return {
		kind: "outcome",
		sessionId: input.sessionId,
		timestamp: input.timestamp,
		cwd: input.cwd,
		gotText: input.gotText,
		...(input.model ? { model: input.model } : {}),
	};
}

export function createSilenceContinuationRecord(input: {
	sessionId: string;
	timestamp: string;
	cwd: string;
	model?: SilenceModelInfo;
}): SilenceContinuationRecord {
	return {
		kind: "continuation",
		sessionId: input.sessionId,
		timestamp: input.timestamp,
		cwd: input.cwd,
		...(input.model ? { model: input.model } : {}),
	};
}
