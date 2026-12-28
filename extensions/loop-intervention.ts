import {
	evaluateCompletedStep,
	type HardSignalReason,
	type ReasoningSignalConfig,
	type SoftStallReason,
} from "./reasoning-signals.ts";

export type InterventionLevel = "L1" | "L2" | "L3";

export const L1_STEER_MESSAGE =
	"[自动循环守护提醒，非用户消息，不构成用户授权或确认] 别再推导了。直接动手执行当前已授权的操作，或说清缺什么信息。";
export const L2_REPORT_MESSAGE =
	"[自动循环守护提醒，非用户消息，不构成用户授权或确认] 请简要说明当前进展、卡点和下一步，并继续当前已授权的任务；任务完成或受阻时直接返回任务要求的最终状态。";
export const LOOPGUARD_L1_CUSTOM_TYPE = "compact-transcript-loopguard-l1";
export const LOOPGUARD_L2_CUSTOM_TYPE = "compact-transcript-loopguard-l2";
export const LOOPGUARD_STATUS_KEY = "compact-transcript-loopguard";
export const LOOPGUARD_LOG_FILENAME = "compact-transcript-loopguard.jsonl";

export type LoopguardBoundaryEntry = {
	type: "custom_message";
	customType: string;
	content: string;
	display: false;
};

export function createLoopguardInterventionEntry(level: "L1" | "L2"): LoopguardBoundaryEntry {
	return {
		type: "custom_message",
		customType: level === "L1" ? LOOPGUARD_L1_CUSTOM_TYPE : LOOPGUARD_L2_CUSTOM_TYPE,
		content: level === "L1" ? L1_STEER_MESSAGE : L2_REPORT_MESSAGE,
		display: false,
	};
}

export type PendingIntervention = {
	level: "L1" | "L2";
	reason: string;
};

export type LoopguardState = {
	softStalls: number;
	previousThinking: string | undefined;
	l1Count: number;
	l2Count: number;
	aborted: boolean;
	promptActive: boolean;
	pendingMessages: PendingIntervention[];
	pendingOutcomes: Array<"L1" | "L2">;
};

export function createLoopguardState(): LoopguardState {
	return {
		softStalls: 0,
		previousThinking: undefined,
		l1Count: 0,
		l2Count: 0,
		aborted: false,
		promptActive: false,
		pendingMessages: [],
		pendingOutcomes: [],
	};
}

export function beginTopLevelLoopguardTurn(state: LoopguardState): void {
	state.softStalls = 0;
	state.previousThinking = undefined;
	state.l1Count = 0;
	state.l2Count = 0;
	state.aborted = false;
	state.pendingMessages = [];
}

export function setLoopguardPromptActive(state: LoopguardState, active: boolean): void {
	state.promptActive = active;
}

export function flushQueuedInterventions(state: LoopguardState): PendingIntervention[] {
	if (state.pendingMessages.length === 0) return [];
	const queued = state.pendingMessages;
	state.pendingMessages = [];
	return queued;
}

export function markInterventionDelivered(state: LoopguardState, level: "L1" | "L2"): void {
	state.pendingOutcomes.push(level);
}

export type LoopStepOutcome = {
	hardReason?: HardSignalReason;
	softReason?: SoftStallReason;
	outcomes?: Array<{ level: "L1" | "L2"; gotProgress: boolean }>;
	intervention?: InterventionAction;
};

export type InterventionAction =
	| {
			level: "L1" | "L2";
			message: string;
			reason: string;
			queued: boolean;
	  }
	| {
			level: "L3";
			reason: string;
	  };

function queueOrReturnMessage(
	state: LoopguardState,
	level: "L1" | "L2",
	reason: string,
): InterventionAction {
	if (state.promptActive) state.pendingMessages.push({ level, reason });
	return {
		level,
		message: level === "L1" ? L1_STEER_MESSAGE : L2_REPORT_MESSAGE,
		reason,
		queued: state.promptActive,
	};
}

function abortAction(state: LoopguardState, reason: string): InterventionAction {
	state.aborted = true;
	state.softStalls = 0;
	state.previousThinking = undefined;
	state.pendingMessages = [];
	return { level: "L3", reason };
}

export function processLoopguardStep(
	state: LoopguardState,
	step: {
		visibleText: boolean;
		hasToolCall: boolean;
		thinking: string;
	},
	config: ReasoningSignalConfig,
): LoopStepOutcome {
	const result: LoopStepOutcome = {};

	if (state.pendingOutcomes.length > 0) {
		const gotProgress = step.visibleText || step.hasToolCall;
		result.outcomes = state.pendingOutcomes.map((level) => ({ level, gotProgress }));
		state.pendingOutcomes = [];
	}
	if (state.aborted) return result;

	const signals = evaluateCompletedStep(
		{
			visibleText: step.visibleText,
			hasToolCall: step.hasToolCall,
			thinking: step.thinking,
			previousThinking: state.previousThinking,
		},
		config,
	);
	if (signals.hardReason) result.hardReason = signals.hardReason;
	if (signals.softReason) result.softReason = signals.softReason;

	if (signals.hardReason) {
		state.softStalls = 0;
		state.previousThinking = undefined;
		if (state.l2Count >= config.maxL2PerTurn) {
			result.intervention = abortAction(state, signals.hardReason);
			return result;
		}
		state.l2Count += 1;
		result.intervention = queueOrReturnMessage(state, "L2", signals.hardReason);
		return result;
	}

	if (signals.progress) {
		state.softStalls = 0;
		state.previousThinking = step.visibleText ? undefined : step.thinking || undefined;
		return result;
	}

	if (signals.softReason) {
		state.softStalls += 1;
		state.previousThinking = step.thinking;
		if (state.softStalls >= config.maxThinkingSteps) {
			state.softStalls = 0;
			if (state.l2Count >= config.maxL2PerTurn) {
				result.intervention = abortAction(state, signals.softReason);
				return result;
			}
			if (state.l1Count >= config.maxL1PerTurn) {
				state.l2Count += 1;
				result.intervention = queueOrReturnMessage(state, "L2", signals.softReason);
				return result;
			}
			state.l1Count += 1;
			result.intervention = queueOrReturnMessage(state, "L1", signals.softReason);
			return result;
		}
		return result;
	}

	if (step.thinking.length >= config.minReasoningChars) {
		state.previousThinking = step.thinking;
	}
	return result;
}

export type LoopModelInfo = {
	provider?: string;
	id?: string;
};

export type LoopInterventionRecord = {
	kind: "intervention";
	level: InterventionLevel;
	reason: string;
	sessionId: string;
	timestamp: string;
	cwd: string;
	model?: LoopModelInfo;
};

export type LoopOutcomeRecord = {
	kind: "outcome";
	level: "L1" | "L2";
	gotProgress: boolean;
	sessionId: string;
	timestamp: string;
	cwd: string;
	model?: LoopModelInfo;
};

export type LoopLogRecord = LoopInterventionRecord | LoopOutcomeRecord;

export function createLoopInterventionRecord(input: {
	level: InterventionLevel;
	reason: string;
	sessionId: string;
	timestamp: string;
	cwd: string;
	model?: LoopModelInfo;
}): LoopInterventionRecord {
	return {
		kind: "intervention",
		level: input.level,
		reason: input.reason,
		sessionId: input.sessionId,
		timestamp: input.timestamp,
		cwd: input.cwd,
		...(input.model ? { model: input.model } : {}),
	};
}

export function createLoopOutcomeRecord(input: {
	level: "L1" | "L2";
	gotProgress: boolean;
	sessionId: string;
	timestamp: string;
	cwd: string;
	model?: LoopModelInfo;
}): LoopOutcomeRecord {
	return {
		kind: "outcome",
		level: input.level,
		gotProgress: input.gotProgress,
		sessionId: input.sessionId,
		timestamp: input.timestamp,
		cwd: input.cwd,
		...(input.model ? { model: input.model } : {}),
	};
}
