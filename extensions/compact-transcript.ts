import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	AssistantMessageComponent,
	CONFIG_DIR_NAME,
	getAgentDir,
	getMarkdownTheme,
	ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import { type Component, Markdown, MouseRegion, parseColor, Spacer, Text, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	advanceSilenceState,
	beginTopLevelTurn,
	consumeSilenceTimerDue,
	createSilenceContinuationEntry,
	createSilenceContinuationRecord,
	createSilenceOutcomeRecord,
	createSilenceReminderEntry,
	createSilenceReminderRecord,
	createSilenceState,
	DEFAULT_SILENCE_CONFIG,
	discardSilenceContinuation,
	discardSilenceTimerDue,
	loadSilenceConfig,
	markSilenceReminderDelivered,
	markSilenceTimerDue,
	modelInfoFrom,
	SILENCE_LOG_FILENAME,
	type SilenceBoundaryEntry,
	type SilenceReminderConfig,
	type SilenceReminderState,
	type SilenceReminderTrigger,
} from "./silence-reminder.ts";
import {
	beginTopLevelLoopguardTurn,
	createLoopguardInterventionEntry,
	createLoopInterventionRecord,
	createLoopOutcomeRecord,
	createLoopguardState,
	flushQueuedInterventions,
	LOOPGUARD_LOG_FILENAME,
	LOOPGUARD_STATUS_KEY,
	markInterventionDelivered,
	processLoopguardStep,
	setLoopguardPromptActive,
	type LoopguardBoundaryEntry,
	type LoopguardState,
} from "./loop-intervention.ts";
import {
	classifyAssistantStep,
	DEFAULT_REASONING_SIGNAL_CONFIG,
	loadReasoningSignalConfig,
	type ReasoningSignalConfig,
} from "./reasoning-signals.ts";
import { createStructuredDiffComponent, isRenderableDiff } from "./structured-diff.ts";

const CONFIG_ENTRY_TYPE = "compact-transcript-config";
const SUMMARY_ENTRY_TYPE = "compact-transcript-summary";

const BLINK_INTERVAL_MS = 400;
const COMMENTARY_RAIL_WIDTH = 2;
const RESULT_PREVIEW_CAP = 500;
const RESULT_ERROR_PREVIEW_CAP = 2000;
const SMALL_RESULT_CHARS = 40;
const FULL_RESULT_DIR = "compact-transcript-full";

type SummaryStyle = "plain" | "quote" | "off";

type CompactTranscriptConfig = {
	enabled: boolean;
	summaryStyle: SummaryStyle;
	highlightToolActions: boolean;
};

type ToolInfo = {
	id: string;
	name: string;
	args: any;
	preview: string;
	writeLines?: number;
	hidden?: boolean;
	running?: boolean;
	burstCount?: number;
	startedAt?: number;
	durationMs?: number;
	burstDurationMs?: number;
	diffStats?: DiffStats;
	result?: string;
	resultChars?: number;
	resultLines?: number;
	resultTruncated?: boolean;
	resultRawText?: string;
	resultFullPath?: string;
	resultFileFor?: string;
	resultDisplaySource?: string;
	resultDisplayFailed?: boolean;
	resultDisplayPartial?: boolean;
	resultDisplayComputed?: boolean;
	resultDisplay?: { preview: string; chars: number; lines: number; truncated: boolean } | undefined;
	previewFullText?: string;
	previewFullPath?: string;
	previewFileFor?: string;
	isError?: boolean;
	invalidate?: () => void;
};

type RunStats = {
	startedAt: number;
	toolCount: number;
	readFiles: Set<string>;
	editFiles: Set<string>;
	commandCount: number;
	otherCount: number;
	failedCount: number;
};

type DiffStats = {
	additions: number;
	deletions: number;
};

type SummaryData = {
	reads: number;
	edits: number;
	commands: number;
	others: number;
	failed: number;
	durationMs: number;
};

type RuntimeState = {
	config: CompactTranscriptConfig;
	silenceConfig: SilenceReminderConfig;
	silenceState: SilenceReminderState;
	silenceTimer?: ReturnType<typeof setTimeout>;
	silenceTimerEpoch: number;
	reasoningConfig: ReasoningSignalConfig;
	loopState: LoopguardState;
	toolsById: Map<string, ToolInfo>;
	currentBurst: ToolInfo[];
	hiddenToolIds: Set<string>;
	runningToolIds: Set<string>;
	agentActive: boolean;
	blinkOn: boolean;
	blinkTimer?: ReturnType<typeof setInterval>;
	runStats: RunStats;
	// Live transcript components, so toggling can re-render existing rows.
	toolComponents: Set<any>;
	assistantComponents: Set<any>;
	currentTheme?: Theme;
	thinkingHidden: boolean;
	currentThoughtIndex?: number;
	thoughtStartedAt: Map<number, number>;
	thoughtDurations: Map<number, number>;
	sessionId?: string;
};

const thoughtDurationByBlock = new WeakMap<object, number>();

const DEFAULT_CONFIG: CompactTranscriptConfig = {
	enabled: true,
	summaryStyle: "plain",
	highlightToolActions: false,
};

const STATE_KEY = Symbol.for("pi-compact-transcript.state");
const TOOL_PATCH_KEY = Symbol.for("pi-compact-transcript.tool-patch");
const ASSISTANT_PATCH_KEY = Symbol.for("pi-compact-transcript.assistant-patch");

// Persisted dismissal flag so users who decline are never asked again.
const NAG_DISMISSED_KEY = "settingsNagDismissed";

// Only show the startup settings tip once per pi process lifetime.
let startupSettingsNagShown = false;

function newRunStats(): RunStats {
	return {
		startedAt: Date.now(),
		toolCount: 0,
		readFiles: new Set(),
		editFiles: new Set(),
		commandCount: 0,
		otherCount: 0,
		failedCount: 0,
	};
}

function normalizeConfig(input: unknown, fallback = DEFAULT_CONFIG): CompactTranscriptConfig {
	const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	let enabled = fallback.enabled;
	if (typeof source.enabled === "boolean") {
		enabled = source.enabled;
	}
	const summaryStyle =
		source.summaryStyle === "plain" || source.summaryStyle === "quote" || source.summaryStyle === "off"
			? source.summaryStyle
			: fallback.summaryStyle;
	const highlightToolActions = typeof source.highlightToolActions === "boolean"
		? source.highlightToolActions
		: fallback.highlightToolActions;
	return { enabled, summaryStyle, highlightToolActions };
}

function readConfigFile(path: string, fallback: CompactTranscriptConfig): CompactTranscriptConfig | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		return normalizeConfig(parsed, fallback);
	} catch {
		// Missing, unreadable, or malformed config files use the next fallback.
		return undefined;
	}
}

function loadConfigFromFiles(ctx: ExtensionContext): CompactTranscriptConfig {
	let nextConfig = { ...DEFAULT_CONFIG };
	const userConfig = readConfigFile(join(getAgentDir(), "compact-transcript.json"), nextConfig);
	if (userConfig) nextConfig = userConfig;

	// Project-local configuration is only meaningful after Pi has trusted the
	// project. Never inspect this path for an untrusted project.
	if (ctx.isProjectTrusted()) {
		const projectConfig = readConfigFile(
			join(ctx.cwd, CONFIG_DIR_NAME, "compact-transcript.json"),
			nextConfig,
		);
		if (projectConfig) nextConfig = projectConfig;
	}

	return nextConfig;
}

function getState(): RuntimeState {
	const globalWithState = globalThis as typeof globalThis & { [STATE_KEY]?: RuntimeState };
	globalWithState[STATE_KEY] ??= {
		config: { ...DEFAULT_CONFIG },
		silenceConfig: { ...DEFAULT_SILENCE_CONFIG },
		silenceState: createSilenceState(),
		silenceTimerEpoch: 0,
		reasoningConfig: { ...DEFAULT_REASONING_SIGNAL_CONFIG },
		loopState: createLoopguardState(),
		toolsById: new Map(),
		currentBurst: [],
		hiddenToolIds: new Set(),
		runningToolIds: new Set(),
		agentActive: false,
		blinkOn: true,
		runStats: newRunStats(),
		toolComponents: new Set(),
		assistantComponents: new Set(),
		thinkingHidden: true,
		thoughtStartedAt: new Map(),
		thoughtDurations: new Map(),
	};
	const runtimeState = globalWithState[STATE_KEY]!;
	return runtimeState;
}

const state = getState();

function isEnabled(): boolean {
	return state.config.enabled;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function shortenPath(path: unknown): string {
	if (typeof path !== "string" || !path) return "";
	const home = homedir();
	return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

function oneLine(value: unknown): string {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

function quote(s: string): string {
	return JSON.stringify(s);
}

function safeJson(value: unknown): string {
	try {
		return JSON.stringify(value ?? {});
	} catch {
		return String(value);
	}
}

function formatCharCount(count: number): string {
	if (count < 1000) return `${count} chars`;
	const k = (count / 1000).toFixed(1).replace(/\.0$/, "");
	return `${k}k chars`;
}

// Sub-second durations render as "" so fast tools stay clutter-free.
function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms < 1000) return "";
	const totalSeconds = Math.round(ms / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return seconds ? `${minutes}m${seconds}s` : `${minutes}m`;
}

function formatThoughtDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "";
	if (ms < 1000) return `${Math.round(ms / 100) / 10}s`;
	return formatDuration(ms);
}

// Checked in order; earlier keys are more likely to be the argument a human
// would recognize the call by.
const PREFERRED_ARG_KEYS = [
	"command",
	"code",
	"query",
	"pattern",
	"path",
	"file_path",
	"filePath",
	"file",
	"url",
	"prompt",
	"text",
	"description",
	"name",
];
const PATH_ARG_KEYS = new Set(["path", "file_path", "filePath", "file"]);

function previewFor(name: string, args: any): string {
	switch (name) {
		case "ask_user_question":
			return askQuestionPreview(args);
		case "bash":
			return `$ ${oneLine(args?.command || "...")}`;
		case "read": {
			let out = `read ${shortenPath(args?.path) || "..."}`;
			if (args?.offset !== undefined || args?.limit !== undefined) {
				const start = args.offset ?? 1;
				const end = args.limit !== undefined ? start + args.limit - 1 : "";
				out += `:${start}${end ? `-${end}` : ""}`;
			}
			return out;
		}
		case "write":
			return `write ${shortenPath(args?.path) || "..."}`;
		case "edit": {
			const edits = Array.isArray(args?.edits) ? args.edits.length : 0;
			return `edit ${shortenPath(args?.path) || "..."}${edits > 1 ? ` (${edits} edits)` : ""}`;
		}
		case "grep": {
			const pattern = args?.pattern ? quote(String(args.pattern)) : "...";
			const path = shortenPath(args?.path) || ".";
			return `grep ${pattern} ${path}${args?.glob ? ` (${args.glob})` : ""}`;
		}
		case "find":
			return `find ${args?.pattern ? quote(String(args.pattern)) : "..."} ${shortenPath(args?.path) || "."}`;
		case "ls":
			return `ls ${shortenPath(args?.path) || "."}`;
		default: {
			// Unknown tools: show the most meaningful string argument instead of
			// dumping the whole args object as JSON.
			if (args && typeof args === "object") {
				for (const key of PREFERRED_ARG_KEYS) {
					const value = (args as Record<string, unknown>)[key];
					if (isNonEmptyString(value)) {
						const rendered = PATH_ARG_KEYS.has(key) ? shortenPath(value) : oneLine(value);
						return `${name} ${rendered}`;
					}
				}
				const firstString = Object.values(args).find(isNonEmptyString);
				if (firstString) return `${name} ${oneLine(firstString)}`;
			}
			return `${name} ${safeJson(args ?? {})}`;
		}
	}
}

function askQuestions(args: any): any[] {
	if (Array.isArray(args?.questions)) return args.questions.filter((q: any) => q && typeof q === "object");
	if (args?.question !== undefined) return [{ question: args.question, header: args.header }];
	return [];
}

function askQuestionPreview(args: any): string {
	const questions = askQuestions(args);
	const first = questions[0];
	if (!first) return "ask_user_question";
	const header = oneLine(first.header);
	const question = oneLine(first.question);
	const summary = [header ? `[${header}]` : "", question].filter(Boolean).join(" ");
	const count = questions.length > 1 ? ` (${questions.length} questions)` : "";
	return `ask_user_question ${summary || "(empty question)"}${count}`;
}

function askQuestionFullText(args: any): string {
	const questions = askQuestions(args);
	return questions
		.map((q: any) => {
			const header = typeof q.header === "string" ? q.header.trim() : "";
			const question = typeof q.question === "string" ? q.question.trim() : "";
			return `${header ? `[${header}] ` : ""}${question}`;
		})
		.join("\n");
}

function lineCount(text: string): number {
	if (!text) return 0;
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

function diffStatsFromArgs(args: any): DiffStats | undefined {
	if (!Array.isArray(args?.edits)) return undefined;
	let additions = 0;
	let deletions = 0;
	for (const edit of args.edits) {
		if (typeof edit?.oldText !== "string" || typeof edit?.newText !== "string") return undefined;
		deletions += lineCount(edit.oldText);
		additions += lineCount(edit.newText);
	}
	return additions || deletions ? { additions, deletions } : undefined;
}

function diffStatsFromResult(result: any): DiffStats | undefined {
	const diff = typeof result?.details?.diff === "string"
		? result.details.diff
		: typeof result?.details?.patch === "string"
			? result.details.patch
			: "";
	if (!diff) return undefined;

	let additions = 0;
	let deletions = 0;
	for (const line of diff.split(/\r?\n/)) {
		if (line.startsWith("+++") || line.startsWith("---")) continue;
		if (line.startsWith("+")) additions++;
		else if (line.startsWith("-")) deletions++;
	}
	return additions || deletions ? { additions, deletions } : undefined;
}

function formatDiffStats(stats: DiffStats | undefined): string {
	return stats ? `+${stats.additions}/-${stats.deletions}` : "";
}

function colorDiffStats(theme: Theme, stats: string): string {
	const match = /^\+(\d+)\/(?:-)(\d+)$/.exec(stats);
	if (!match) return theme.fg("toolDiffContext", `{${stats}}`);
	return (
		theme.fg("toolDiffContext", "{") +
		theme.fg("toolDiffAdded", `+${match[1]}`) +
		theme.fg("toolDiffContext", "/") +
		theme.fg("toolDiffRemoved", `-${match[2]}`) +
		theme.fg("toolDiffContext", "}")
	);
}

function isEditTool(name: string): boolean {
	return name.split(".").pop() === "edit";
}

function isWriteTool(name: string): boolean {
	return name.split(".").pop() === "write";
}

function resultTextFrom(result: any): string | undefined {
	return Array.isArray(result?.content)
		? result.content.find((c: any) => c?.type === "text" && typeof c.text === "string")?.text
		: undefined;
}

function truncateChars(text: string, cap: number): { text: string; truncated: boolean; chars: number } {
	const chars = Array.from(text);
	if (chars.length <= cap) return { text, truncated: false, chars: chars.length };
	return {
		text: chars.slice(0, Math.max(0, cap - 1)).join("") + "…",
		truncated: true,
		chars: chars.length,
	};
}

function buildResultDisplay(rawText: string, failed: boolean, isPartial: boolean) {
	const trimmed = rawText.trim();
	if (!trimmed) return isPartial ? { preview: "running", chars: 0, lines: 0, truncated: false } : undefined;
	const lines = trimmed.split("\n").filter(Boolean);
	const chars = Array.from(trimmed).length;
	const cap = failed ? RESULT_ERROR_PREVIEW_CAP : RESULT_PREVIEW_CAP;
	if (lines.length > 1 && chars <= cap) {
		return { preview: `${lines.length} lines`, chars, lines: lines.length, truncated: false };
	}
	const source = lines.length > 1 ? oneLine(trimmed) : lines[0];
	const cut = truncateChars(source, cap);
	const truncated = cut.truncated || (lines.length > 1 && chars > cap);
	return { preview: cut.text, chars, lines: lines.length, truncated };
}

function safeFileSegment(value: string): string {
	const cleaned = String(value)
		.replace(/[^a-zA-Z0-9._-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 64);
	return cleaned || "unknown";
}

function writeFullTextFile(info: ToolInfo, text: string, suffix = ""): string | undefined {
	try {
		const dir = join(getAgentDir(), FULL_RESULT_DIR);
		mkdirSync(dir, { recursive: true });
		const session = safeFileSegment(state.sessionId ?? "session");
		const tool = safeFileSegment(info.id);
		const path = join(dir, `${session}-${tool}${suffix}.txt`);
		writeFileSync(path, text, "utf8");
		return path;
	} catch {
		return undefined;
	}
}

function applyAskPreview(info: ToolInfo) {
	if (info.name !== "ask_user_question") {
		info.previewFullText = undefined;
		info.previewFullPath = undefined;
		info.previewFileFor = undefined;
		return;
	}
	const cut = truncateChars(info.preview, RESULT_PREVIEW_CAP);
	info.preview = cut.text;
	info.previewFullText = cut.truncated ? askQuestionFullText(info.args) : undefined;
}

function ensurePreviewFile(info: ToolInfo) {
	if (!info.previewFullText) {
		info.previewFullPath = undefined;
		info.previewFileFor = undefined;
		return;
	}
	if (info.previewFileFor === info.previewFullText) return;
	info.previewFileFor = info.previewFullText;
	info.previewFullPath = writeFullTextFile(info, info.previewFullText, "-question");
}

function ensureFullResultFile(info: ToolInfo, isPartial = false) {
	if (!info.resultTruncated || !info.resultRawText) {
		info.resultFullPath = undefined;
		info.resultFileFor = undefined;
		return;
	}
	if (isPartial) return;
	if (info.resultFileFor === info.resultRawText) return;
	info.resultFileFor = info.resultRawText;
	info.resultFullPath = writeFullTextFile(info, info.resultRawText);
}

function resultVolumeText(info: ToolInfo): string {
	const chars = info.resultChars;
	if (chars === undefined || chars <= SMALL_RESULT_CHARS) return "";
	const charsText = formatCharCount(chars);
	const lines = info.resultLines ?? 1;
	if (/^\d+ lines?$/.test(info.result ?? "")) return charsText;
	return lines > 1 ? `${lines} lines · ${charsText}` : charsText;
}

function resetToolRun() {
	state.toolsById = new Map();
	state.currentBurst = [];
	state.hiddenToolIds = new Set();
	state.runningToolIds = new Set();
	state.currentThoughtIndex = undefined;
	resetThoughtTimings();
	stopBlinkTimer();
}

function resetThoughtTimings() {
	state.thoughtStartedAt.clear();
	state.thoughtDurations.clear();
}

function captureTheme(ctx: ExtensionContext) {
	state.currentTheme = ctx.ui.theme;
}

function setToolHidden(info: ToolInfo, hidden: boolean) {
	info.hidden = hidden;
	if (hidden) state.hiddenToolIds.add(info.id);
	else state.hiddenToolIds.delete(info.id);
}

// A failed call ends its burst. The call before it becomes the burst's visible
// row again, with the count and duration it had before the failure joined.
function splitBurstAtFailure(info: ToolInfo) {
	const index = state.currentBurst.indexOf(info);
	if (index < 0) return;
	const previous = state.currentBurst[index - 1];
	state.currentBurst = [];
	if (previous) {
		setToolHidden(previous, false);
		previous.invalidate?.();
	}
}

function applyResult(info: ToolInfo, result: any, isError: boolean, isPartial: boolean) {
	const diffStats = isEditTool(info.name) ? diffStatsFromResult(result) : undefined;
	if (diffStats) info.diffStats = diffStats;
	else if (isError) info.diffStats = undefined;
	const rawText = resultTextFrom(result);
	const failed = isError || info.isError === true;
	const cacheHit =
		info.resultDisplayComputed === true &&
		info.resultDisplaySource === rawText &&
		info.resultDisplayFailed === failed &&
		info.resultDisplayPartial === isPartial;
	let display = cacheHit
		? info.resultDisplay
		: rawText
			? buildResultDisplay(rawText, failed, isPartial)
			: isPartial
				? { preview: "running", chars: 0, lines: 0, truncated: false }
				: undefined;
	if (!cacheHit) {
		info.resultDisplayComputed = true;
		info.resultDisplaySource = rawText;
		info.resultDisplayFailed = failed;
		info.resultDisplayPartial = isPartial;
		info.resultDisplay = display;
	}
	if (display) {
		info.result = display.preview;
		info.resultChars = display.chars;
		info.resultLines = display.lines;
		info.resultTruncated = display.truncated;
		info.resultRawText = display.truncated && rawText ? rawText : undefined;
		if (!display.truncated) {
			info.resultFullPath = undefined;
			info.resultFileFor = undefined;
		}
	} else {
		// A final result without text replaces the "running" placeholder.
		info.result = undefined;
		info.resultChars = undefined;
		info.resultLines = undefined;
		info.resultTruncated = undefined;
		info.resultRawText = undefined;
		info.resultFullPath = undefined;
		info.resultFileFor = undefined;
	}
	if (isError) {
		info.isError = true;
		// A failed tool always gets its own visible row, even if a burst had
		// hidden it; render it as itself rather than as a burst summary.
		// Rebuilt history only learns about the failure here, so split the
		// burst here too rather than only on the live tool_execution_end.
		splitBurstAtFailure(info);
		info.burstCount = 1;
		setToolHidden(info, false);
	}
}

function ensureBlinkTimer() {
	if (state.blinkTimer || state.runningToolIds.size === 0) return;
	state.blinkTimer = setInterval(() => {
		if (state.runningToolIds.size === 0) {
			stopBlinkTimer();
			return;
		}
		state.blinkOn = !state.blinkOn;
		for (const id of state.runningToolIds) state.toolsById.get(id)?.invalidate?.();
	}, BLINK_INTERVAL_MS);
	state.blinkTimer.unref?.();
}

function stopBlinkTimer() {
	if (state.blinkTimer) clearInterval(state.blinkTimer);
	state.blinkTimer = undefined;
	state.blinkOn = true;
}

function statusMarker(theme: Theme, opts: { running?: boolean; isError?: boolean; hasResult?: boolean }): string {
	if (opts.isError) return theme.fg("error", "◆ ");
	if (opts.running) return theme.fg("dim", state.blinkOn ? "◆ " : "◇ ");
	if (opts.hasResult) return theme.fg("success", "◆ ");
	return theme.fg("dim", "◆ ");
}

function textSignalHasVisibleContent(assistantMessageEvent: any): boolean {
	const type = assistantMessageEvent?.type;
	if (type === "text_delta") {
		return typeof assistantMessageEvent.delta === "string" && assistantMessageEvent.delta.trim().length > 0;
	}
	if (type === "text_end") {
		return typeof assistantMessageEvent.content === "string" && assistantMessageEvent.content.trim().length > 0;
	}
	return false;
}

function paint(theme: Theme | undefined, color: string, text: string): string {
	return theme ? theme.fg(color, text) : text;
}

function paintWeak(theme: Theme | undefined, text: string, bold = false): string {
	if (!text) return "";
	if (!theme) return text;
	return theme.style(text, { fg: "muted", dim: true, ...(bold ? { bold: true } : {}) });
}

function paintToolCall(
	theme: Theme | undefined,
	text: string,
	color: "success" | "error" | undefined,
	bold = false,
): string {
	if (!text) return "";
	if (!theme) return text;
	if (color) return theme.fg(color, bold ? theme.bold(text) : text);
	return bold ? theme.fg("toolTitle", theme.bold(text)) : paintWeak(theme, text);
}

const THOUGHT_LABEL_COLOR = parseColor("#262626");

function paintThoughtLabel(theme: Theme | undefined, text: string): string {
	if (!text) return "";
	if (!theme) return text;
	return theme.style(text, { fg: THOUGHT_LABEL_COLOR, bold: true });
}

function thoughtDurationForBlock(block: unknown, index: number): number | undefined {
	if (block && typeof block === "object") {
		const attached = thoughtDurationByBlock.get(block);
		if (attached !== undefined) return attached;
	}
	const current = state.thoughtDurations.get(index);
	if (current === undefined) return undefined;
	if (block && typeof block === "object") thoughtDurationByBlock.set(block, current);
	return current;
}

function recordThoughtTiming(message: any, event: any): void {
	const type = event?.type;
	if (typeof type !== "string" || !type.startsWith("thinking_")) return;
	const index = thinkingIndexFromEvent(message, event);
	if (index < 0) return;
	const block = Array.isArray(message?.content) ? message.content[index] : undefined;
	if (type === "thinking_start" || type === "thinking_delta") {
		if (!state.thoughtStartedAt.has(index)) state.thoughtStartedAt.set(index, Date.now());
		return;
	}
	if (type !== "thinking_end") return;
	const startedAt = state.thoughtStartedAt.get(index);
	if (startedAt === undefined) return;
	const duration = Math.max(0, Date.now() - startedAt);
	state.thoughtDurations.set(index, duration);
	if (block && typeof block === "object") thoughtDurationByBlock.set(block, duration);
	state.thoughtStartedAt.delete(index);
}

function attachFinalThoughtDurations(message: any): void {
	if (!Array.isArray(message?.content)) return;
	message.content.forEach((block: any, index: number) => {
		if (block?.type !== "thinking" || typeof block !== "object") return;
		if (thoughtDurationByBlock.has(block)) return;
		const duration = state.thoughtDurations.get(index);
		if (duration !== undefined) thoughtDurationByBlock.set(block, duration);
	});
}

function thinkingLines(text: unknown): string[] {
	if (typeof text !== "string") return [];
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

function currentThoughtLinesFrom(lines: string[], theme: Theme | undefined): string[] {
	if (lines.length === 0) return [];
	if (lines.length <= 6) return lines.map((line) => paint(theme, "thinkingText", line));
	return [
		...lines.slice(0, 3).map((line) => paint(theme, "thinkingText", line)),
		paintWeak(theme, `… ${lines.length} lines total`),
		...lines.slice(-3).map((line) => paint(theme, "thinkingText", line)),
	];
}

function shortThoughtLines(lines: string[], theme: Theme | undefined): string[] {
	return [
		paintThoughtLabel(theme, "↳ thinking"),
		...lines.map((line) => paint(theme, "thinkingText", line)),
	];
}

function invalidateStreamingAssistants() {
	for (const component of state.assistantComponents) {
		if (!component?.isStreaming) continue;
		try {
			component.invalidate?.();
		} catch {
			state.assistantComponents.delete(component);
		}
	}
}

function resetCurrentThought() {
	state.currentThoughtIndex = undefined;
}

function clearCurrentThought() {
	if (state.currentThoughtIndex === undefined) return;
	state.currentThoughtIndex = undefined;
	invalidateStreamingAssistants();
}

function setCurrentThought(index: number) {
	if (index < 0 || !isEnabled() || !state.thinkingHidden) {
		clearCurrentThought();
		return;
	}
	if (state.currentThoughtIndex === index) return;
	state.currentThoughtIndex = index;
	invalidateStreamingAssistants();
}

function thinkingIndexFromEvent(message: any, event: any): number {
	const content = message?.content;
	if (!Array.isArray(content)) return -1;
	if (typeof event?.contentIndex === "number" && content[event.contentIndex]?.type === "thinking") {
		return event.contentIndex;
	}
	for (let i = content.length - 1; i >= 0; i--) {
		if (content[i]?.type === "thinking") return i;
	}
	return -1;
}

function messageHasVisibleText(message: any): boolean {
	return (
		Array.isArray(message?.content) &&
		message.content.some(
			(content: any) => content?.type === "text" && typeof content.text === "string" && content.text.trim().length > 0,
		)
	);
}

function hasBoundaryAfter(content: any[], index: number): boolean {
	for (let i = index + 1; i < content.length; i++) {
		const block = content[i];
		if (!block) continue;
		if (block.type === "toolCall") return true;
		if (block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) return true;
	}
	return false;
}

function updateCurrentThoughtFromMessage(message: any, event: any) {
	const index = thinkingIndexFromEvent(message, event);
	if (index < 0) return;
	const content = Array.isArray(message?.content) ? message.content : [];
	if (hasBoundaryAfter(content, index)) {
		clearCurrentThought();
		return;
	}
	setCurrentThought(index);
}

function upsertToolInfo(id: string, name: string, args: any, invalidate?: () => void): ToolInfo {
	let info = state.toolsById.get(id);
	if (!info) {
		info = { id, name, args, preview: previewFor(name, args) };
		state.toolsById.set(id, info);
	}
	info.name = name;
	info.args = args;
	info.preview = previewFor(name, args);
	applyAskPreview(info);
	info.writeLines = isWriteTool(name) && typeof args?.content === "string" ? lineCount(args.content) : undefined;
	if (isEditTool(name) && !info.diffStats) info.diffStats = diffStatsFromArgs(args);
	if (invalidate) info.invalidate = invalidate;
	return info;
}

function recordToolStart(name: string, args: any) {
	const base = name.split(".").pop() ?? name;
	state.runStats.toolCount++;
	if (base === "read") {
		if (isNonEmptyString(args?.path)) state.runStats.readFiles.add(args.path);
	} else if (base === "edit" || base === "write") {
		if (isNonEmptyString(args?.path)) state.runStats.editFiles.add(args.path);
	} else if (base === "bash") {
		state.runStats.commandCount++;
	} else {
		state.runStats.otherCount++;
	}
}

function joinBurst(info: ToolInfo) {
	const previous = state.currentBurst[state.currentBurst.length - 1];

	if (!isEnabled()) {
		state.currentBurst = [];
		return;
	}

	// Bursts only group repeats of the same tool; a different tool starts a
	// fresh row (and leaves the previous row visible with its count).
	if (state.currentBurst.length && state.currentBurst[state.currentBurst.length - 1].name !== info.name) {
		state.currentBurst = [];
	}

	if (!state.currentBurst.some((tool) => tool.id === info.id)) state.currentBurst.push(info);
	for (const tool of state.currentBurst.slice(0, -1)) setToolHidden(tool, true);
	info.burstCount = state.currentBurst.length;
	previous?.invalidate?.();
}

function beginTool(id: string, name: string, args: any) {
	clearCurrentThought();
	const info = upsertToolInfo(id, name, args);
	setToolHidden(info, false);
	info.burstCount = 1;
	info.running = true;
	info.isError = false;
	info.startedAt = Date.now();
	state.runningToolIds.add(id);
	ensureBlinkTimer();
	recordToolStart(name, args);
	joinBurst(info);
	// The component may already be on screen from argument streaming; repaint
	// now so the running marker and burst count appear immediately instead of
	// waiting for the next result event or blink tick.
	info.invalidate?.();
}

// A tool row rendered without a live tool_execution_start event — pi is
// rebuilding chat history after resume/reload. Reconstruct burst grouping so
// scrollback coalesces the same way the live view did, but skip timers,
// stats, and running state.
function hydrateTool(id: string, name: string, args: any, isError: boolean): ToolInfo {
	const info = upsertToolInfo(id, name, args);
	setToolHidden(info, false);
	info.burstCount = 1;
	if (isError) {
		info.isError = true;
		state.currentBurst = [];
		return info;
	}
	joinBurst(info);
	return info;
}

function updateToolResult(toolCallId: string, result: any, isError = false, isPartial = false) {
	if (!isPartial) {
		state.runningToolIds.delete(toolCallId);
		if (state.runningToolIds.size === 0) stopBlinkTimer();
	}
	const info = state.toolsById.get(toolCallId);
	if (!info) return;
	if (!isPartial) {
		info.running = false;
		if (info.startedAt) info.durationMs = Date.now() - info.startedAt;
		if (state.currentBurst.includes(info) && state.currentBurst.length > 1) {
			info.burstDurationMs = state.currentBurst.reduce((total, tool) => total + (tool.durationMs ?? 0), 0);
		}
		if (isError) state.runStats.failedCount++;
	}
	applyResult(info, result, isError, isPartial);
	// A failure ends the current burst so the red row stays visible and the
	// next tool starts a fresh count.
	if (isError) state.currentBurst = [];
	info.invalidate?.();
}

function compactToolLine(
	toolCallId: string,
	name: string,
	args: any,
	theme: Theme,
	invalidate?: () => void,
	result?: any,
	isError = false,
	isPartial = false,
): string {
	if (!state.toolsById.has(toolCallId)) hydrateTool(toolCallId, name, args, isError);
	const info = upsertToolInfo(toolCallId, name, args, invalidate);
	applyResult(info, result, isError, isPartial);
	if (info.hidden) return "";
	ensurePreviewFile(info);
	ensureFullResultFile(info, isPartial);

	const isBurst = (info.burstCount ?? 1) > 1;
	const durationText = formatDuration((isBurst ? (info.burstDurationMs ?? info.durationMs) : info.durationMs) ?? 0);
	const editStats = isEditTool(info.name) ? formatDiffStats(info.diffStats) : "";
	const writeStats =
		isWriteTool(info.name) && !info.isError && info.writeLines !== undefined
			? formatDiffStats({ additions: info.writeLines, deletions: 0 })
			: "";
	const stats = editStats || writeStats;
	const resultText = info.result ? oneLine(info.result) : "";
	const innerParts: string[] = [];
	if (resultText && !(info.running && resultText === "running")) innerParts.push(resultText);
	if (info.isError) innerParts.push("error");
	if (resultText && !info.running) {
		const volume = resultVolumeText(info);
		if (volume) innerParts.push(volume);
	}
	if (info.running) innerParts.push("running");
	if (info.previewFullPath) innerParts.push(shortenPath(info.previewFullPath));
	if (info.resultFullPath) innerParts.push(shortenPath(info.resultFullPath));
	if (durationText) innerParts.push(durationText);
	const inner = innerParts.join(" · ");
	const prefix = isBurst ? `${info.burstCount}× ` : "";
	const status = stats ? ` {${stats}}` : inner ? ` {${inner}}` : "";
	const plainLine = prefix + oneLine(`${info.preview}${status}`);
	const hasResult = result != null || !!info.result;
	const marker = statusMarker(theme, {
		running: info.running,
		isError: info.isError,
		hasResult,
	});
	const callColor = info.isError ? "error" : !info.running && hasResult ? "success" : undefined;
	const resultPlain = status ? oneLine(status) : "";
	let callPlain = plainLine;
	if (resultPlain) {
		if (plainLine === resultPlain) {
			callPlain = "";
		} else {
			const before = plainLine.slice(0, plainLine.length - resultPlain.length);
			callPlain = before.endsWith(" ") ? before.slice(0, -1) : before.trimEnd();
		}
	}
	const action = info.name === "bash" ? /^\$\s+\S+/.exec(callPlain)?.[0] ?? "$" : info.name;
	const actionStart = prefix.length;
	const actionEnd = Math.min(actionStart + action.length, callPlain.length);
	let styledCall: string;
	if (!state.config.highlightToolActions) {
		styledCall = paintToolCall(theme, callPlain, callColor);
	} else {
		const actionText = callPlain.slice(actionStart, actionEnd);
		styledCall =
			paintToolCall(theme, callPlain.slice(0, actionStart), callColor) +
			paintToolCall(theme, actionText, callColor, true) +
			paintToolCall(theme, callPlain.slice(actionEnd), callColor);
	}
	let styledResult = "";
	if (resultPlain) {
		const separator = callPlain ? " " : "";
		if (stats) styledResult = separator + colorDiffStats(theme, stats);
		else if (info.isError) styledResult = separator + theme.fg("error", resultPlain);
		else styledResult = separator + theme.fg("text", resultPlain);
	}
	return marker + styledCall + styledResult;
}

// Components that truncate once per width. Every transcript row is rendered on
// every frame, so re-truncating ANSI-styled text each time adds up.
function cachedLines(lines: string[], ellipsis: string, paddingX = 0): Component {
	let cachedWidth = -1;
	let cached: string[] = [];
	return {
		render(width: number) {
			if (width !== cachedWidth) {
				cachedWidth = width;
				const safeWidth = Math.max(0, width);
				const pad = Math.max(0, Math.min(safeWidth, Math.floor(paddingX)));
				const indent = " ".repeat(pad);
				const contentWidth = Math.max(0, safeWidth - pad);
				cached = lines.map((line) => indent + truncateToWidth(line, contentWidth, ellipsis));
			}
			return cached;
		},
		invalidate() {
			cachedWidth = -1;
		},
	};
}

function cachedWrappedLines(lines: string[], paddingX = 0): Component {
	let cachedWidth = -1;
	let cached: string[] = [];
	return {
		render(width: number) {
			if (width !== cachedWidth) {
				cachedWidth = width;
				const safeWidth = Math.max(0, width);
				const pad = Math.max(0, Math.min(safeWidth, Math.floor(paddingX)));
				const indent = " ".repeat(pad);
				const contentWidth = Math.max(0, safeWidth - pad);
				cached = lines.flatMap((line) =>
					contentWidth === 0 ? [indent] : wrapTextWithAnsi(line, contentWidth).map((part) => indent + part),
				);
			}
			return cached;
		},
		invalidate() {
			cachedWidth = -1;
		},
	};
}

function cachedLine(text: string, ellipsis: string, paddingX = 0): Component {
	return cachedLines([text], ellipsis, paddingX);
}

function outputPadding(component: any): number {
	const pad = Number(component?.outputPad);
	return Number.isFinite(pad) ? Math.max(0, Math.floor(pad)) : 1;
}

function updateExpandedDisplay(component: any, originalUpdateDisplay: (...args: any[]) => any) {
	const definition = component.toolDefinition;
	const diff = component.result?.details?.diff;
	const canDecorate = component.toolName === "edit"
		&& definition
		&& typeof definition.renderResult === "function"
		&& component.result
		&& !component.result.isError
		&& isRenderableDiff(diff);
	if (!canDecorate) return originalUpdateDisplay.call(component);

	const decorated = {
		...definition,
		renderResult(result: any, options: any, theme: any, context: any) {
			const resultDiff = result?.details?.diff;
			if (!result || result.isError || !isRenderableDiff(resultDiff)) {
				return definition.renderResult.call(definition, result, options, theme, context);
			}
			const activeTheme = theme ?? state.currentTheme ?? { fg: (_color: string, text: string) => text };
			return createStructuredDiffComponent(resultDiff, activeTheme);
		},
	};
	component.toolDefinition = decorated;
	try {
		return originalUpdateDisplay.call(component);
	} finally {
		component.toolDefinition = definition;
	}
}

function patchToolExecutionComponent() {
	const proto = ToolExecutionComponent.prototype as any;
	if (typeof proto.updateDisplay !== "function" || typeof proto.render !== "function") return;
	const existing = proto[TOOL_PATCH_KEY] as
		| {
				originalUpdateDisplay: (...args: any[]) => any;
				originalRender: (...args: any[]) => any;
				originalHandleMouse?: (...args: any[]) => any;
		  }
		| undefined;
	const originalUpdateDisplay = existing?.originalUpdateDisplay ?? proto.updateDisplay;
	const originalRender = existing?.originalRender ?? proto.render;
	const originalHandleMouse = existing?.originalHandleMouse ?? proto.handleMouse;

	proto.updateDisplay = function patchedUpdateDisplay() {
		if (!this.toolCallId || !this.toolName || !this.selfRenderContainer || typeof this.selfRenderContainer.clear !== "function") {
			this.__compactTranscriptForceSelf = false;
			this.__compactTranscriptHidden = false;
			return originalUpdateDisplay.call(this);
		}
		state.toolComponents.add(this);

		const invalidate = () => {
			this.invalidate();
			this.ui?.requestRender?.();
		};
		// Must run before upsertToolInfo, which would make the row look
		// already-known and skip burst reconstruction for rehydrated history.
		if (!state.toolsById.has(this.toolCallId)) {
			hydrateTool(this.toolCallId, this.toolName, this.args, this.result?.isError ?? false);
		}
		const info = upsertToolInfo(this.toolCallId, this.toolName, this.args, invalidate);
		applyResult(info, this.result, this.result?.isError ?? false, this.isPartial);

		if (!isEnabled()) {
			setToolHidden(info, false);
			this.__compactTranscriptForceSelf = false;
			this.__compactTranscriptHidden = false;
			return originalUpdateDisplay.call(this);
		}
		if (this.expanded) {
			setToolHidden(info, false);
			this.__compactTranscriptForceSelf = false;
			this.__compactTranscriptHidden = false;
			return updateExpandedDisplay(this, originalUpdateDisplay);
		}

		this.__compactTranscriptForceSelf = true;
		this.__compactTranscriptHidden = false;
		this.selfRenderContainer.clear();
		for (const image of this.imageComponents ?? []) this.removeChild?.(image);
		for (const spacer of this.imageSpacers ?? []) this.removeChild?.(spacer);
		this.imageComponents = [];
		this.imageSources = [];
		this.imageSpacers = [];

		const theme = state.currentTheme;
		if (!theme) {
			this.__compactTranscriptForceSelf = false;
			this.__compactTranscriptHidden = false;
			return originalUpdateDisplay.call(this);
		}

		const line = compactToolLine(
			this.toolCallId,
			this.toolName,
			this.args,
			theme,
			invalidate,
			this.result,
			this.result?.isError ?? false,
			this.isPartial,
		);

		if (!line) {
			this.__compactTranscriptHidden = true;
			return;
		}

		this.selfRenderContainer.addChild(cachedLine(line, theme.fg("dim", "…"), outputPadding(this)));
	};

	proto.render = function patchedRender(width: number) {
		if (this.hideComponent || this.__compactTranscriptHidden) return [];
		if (this.__compactTranscriptForceSelf) return this.selfRenderContainer.render(width);
		return originalRender.call(this, width);
	};

	// pi 1.3+ routes mouse events to components; older versions have no handleMouse.
	// The compact row is drawn at y = 0 without pi's native layout, so native
	// routing would miss it. Map a left click on it to pi's per-tool toggle.
	if (typeof originalHandleMouse === "function") {
		proto.handleMouse = function patchedHandleMouse(event: any) {
			if (this.hideComponent || this.__compactTranscriptHidden) return undefined;
			if (!this.__compactTranscriptForceSelf) return originalHandleMouse.call(this, event);
			if (event?.y !== 0 || event.type !== "click" || event.button !== "left" || !this.result) return undefined;
			this.setExpanded(!this.expanded);
			return { handled: true };
		};
	}

	proto[TOOL_PATCH_KEY] = { originalUpdateDisplay, originalRender, originalHandleMouse };
}

/** Re-apply pi's markdown transformers (mirrors createMarkdownTransform in pi core).
 *  Without this, Mermaid blocks fall back to raw code when this extension
 *  takes over rendering of assistant text. */
function applyMarkdownTransformers(
	markdown: string,
	transformers: any[],
	messageType: string,
	isStreaming: boolean,
	availableWidth: number,
): string {
	let transformedMarkdown = markdown;
	for (const transformer of transformers ?? []) {
		try {
			const transformed = transformer(transformedMarkdown, { messageType, isStreaming, availableWidth });
			if (typeof transformed === "string") transformedMarkdown = transformed;
		} catch {
			// Keep the current Markdown and continue with the next transformer.
		}
	}
	return transformedMarkdown;
}

class CommentaryRail implements Component {
	private readonly content: Component;

	constructor(content: Component) {
		this.content = content;
	}

	// Reuse the railed lines while the width, rail and the content's (cached)
	// line array are unchanged.
	private cachedWidth = -1;
	private cachedRail = "";
	private cachedSource?: string[];
	private cachedLines: string[] = [];

	render(width: number): string[] {
		if (width <= COMMENTARY_RAIL_WIDTH) return this.content.render(width);
		const rail = state.currentTheme?.fg("accent", "│ ") ?? "│ ";
		const source = this.content.render(width - COMMENTARY_RAIL_WIDTH);
		if (width !== this.cachedWidth || rail !== this.cachedRail || source !== this.cachedSource) {
			this.cachedWidth = width;
			this.cachedRail = rail;
			this.cachedSource = source;
			this.cachedLines = source.map((line) => rail + line);
		}
		return this.cachedLines;
	}

	invalidate(): void {
		this.cachedWidth = -1;
		this.cachedSource = undefined;
		this.content.invalidate();
	}
}

function frameCommentary(component: any, message: any): void {
	if (!message.content.some((content: any) => content.type === "toolCall")) return;
	const children = component.contentContainer?.children;
	if (!Array.isArray(children)) return;
	let framed = false;
	for (let i = 0; i < children.length; i++) {
		if (children[i] instanceof Markdown) {
			children[i] = new CommentaryRail(children[i]);
			framed = true;
		}
	}
	const hasVisibleChild = children.some((child: any) => !(child instanceof Spacer));
	if ((framed || hasVisibleChild) && !(children[children.length - 1] instanceof Spacer)) {
		component.contentContainer.addChild(new Spacer(1));
	}
}

function patchAssistantMessageComponent() {
	const proto = AssistantMessageComponent.prototype as any;
	if (typeof proto.updateContent !== "function") return;
	const existing = proto[ASSISTANT_PATCH_KEY] as { originalUpdateContent: (...args: any[]) => any } | undefined;
	const originalUpdateContent = existing?.originalUpdateContent ?? proto.updateContent;

	proto.updateContent = function patchedUpdateContent(this: any, message: any, isStreaming = this.isStreaming) {
		state.assistantComponents.add(this);
		state.thinkingHidden = !!this.hideThinkingBlock;
		if (!isEnabled()) {
			resetCurrentThought();
			return originalUpdateContent.call(this, message, isStreaming);
		}
		const thinkingCount = Array.isArray(message?.content)
			? message.content.filter((c: any) => c?.type === "thinking").length
			: 0;
		const seenThinking = this.__compactTranscriptThinkingCount ?? 0;
		const switchedMessage =
			thinkingCount > 0 &&
			this.__compactTranscriptThinkingMessage !== undefined &&
			this.__compactTranscriptThinkingMessage !== message;
		if (thinkingCount > seenThinking || switchedMessage) {
			state.currentBurst = [];
		}
		if (thinkingCount > 0) {
			this.__compactTranscriptThinkingCount = switchedMessage
				? thinkingCount
				: Math.max(thinkingCount, seenThinking);
			this.__compactTranscriptThinkingMessage = message;
		}
		if (!this.hideThinkingBlock) {
			resetCurrentThought();
			const result = originalUpdateContent.call(this, message, isStreaming);
			// Assistant text ends a tool burst, as in the hidden-thinking path below.
			if (Array.isArray(message?.content) && message.content.some((c: any) => c.type === "text" && c.text?.trim())) {
				state.currentBurst = [];
			}
			frameCommentary(this, message);
			return result;
		}
		if (!Array.isArray(message?.content) || !this.contentContainer || typeof this.contentContainer.clear !== "function") {
			resetCurrentThought();
			return originalUpdateContent.call(this, message, isStreaming);
		}

		this.isStreaming = isStreaming;
		this.lastMessage = message;
		this.contentContainer.clear();
		this.hasToolCalls = message.content.some((c: any) => c.type === "toolCall");

		let activeThoughtIndex =
			isStreaming &&
			state.currentThoughtIndex !== undefined &&
			message.content[state.currentThoughtIndex]?.type === "thinking"
				? state.currentThoughtIndex
				: undefined;
		if (activeThoughtIndex !== undefined && hasBoundaryAfter(message.content, activeThoughtIndex)) {
			resetCurrentThought();
			activeThoughtIndex = undefined;
		}

		const theme = state.currentTheme;
		const ellipsis = paint(theme, "dim", "…");
		const paddingX = outputPadding(this);
		let needsSpacer = true;
		let hasVisibleChild = false;
		const addVisibleChild = (child: Component) => {
			if (needsSpacer) this.contentContainer.addChild(new Spacer(1));
			this.contentContainer.addChild(child);
			hasVisibleChild = true;
			needsSpacer = true;
		};
		const addThinkingChild = (child: Component, runIndex: number, hidden: boolean) => {
			addVisibleChild(
				new MouseRegion(child, (event: any) => {
					if (event?.type !== "click" || event?.button !== "left") return undefined;
					const overrides =
						this.thinkingVisibilityOverrides ??
						(this.thinkingVisibilityOverrides = new Map<number, boolean>());
					overrides.set(runIndex, !hidden);
					if (this.lastMessage) this.updateContent(this.lastMessage);
					return { handled: true };
				}),
			);
		};
		let thinkingRunIndex = 0;
		let hasVisibleText = false;
		for (let i = 0; i < message.content.length; i++) {
			const content = message.content[i];
			if (content?.type === "thinking") {
				const runIndex = thinkingRunIndex++;
				const hidden = this.thinkingVisibilityOverrides?.get(runIndex) ?? this.hideThinkingBlock;
				const parts: unknown[] = [];
				const blockIndices: number[] = [];
				let j = i;
				while (j < message.content.length) {
					const next = message.content[j];
					if (next?.type === "thinking") {
						parts.push(next.thinking);
						blockIndices.push(j);
						j++;
						continue;
					}
					if (next?.type === "text" && !next.text?.trim()) {
						j++;
						continue;
					}
					break;
				}
				const lines = parts.flatMap((text) => thinkingLines(text));
				const active = activeThoughtIndex !== undefined && blockIndices.includes(activeThoughtIndex);
				if (lines.length > 0) {
					if (active) {
						const activeLines = hidden
							? currentThoughtLinesFrom(lines, theme)
							: lines.map((line) => paint(theme, "thinkingText", line));
						addThinkingChild(cachedWrappedLines(activeLines, paddingX), runIndex, hidden);
					} else if (!hidden) {
						const expandedLines =
							lines.length <= 3
								? shortThoughtLines(lines, theme)
								: lines.map((line) => paint(theme, "thinkingText", line));
						addThinkingChild(
							cachedWrappedLines(expandedLines, paddingX),
							runIndex,
							hidden,
						);
					} else if (lines.length <= 3) {
						addThinkingChild(
							cachedWrappedLines(shortThoughtLines(lines, theme), paddingX),
							runIndex,
							hidden,
						);
					} else {
						const durations = blockIndices.map((index) =>
							thoughtDurationForBlock(message.content[index], index),
						);
						const totalDuration = durations.every((duration) => duration !== undefined)
							? durations.reduce((sum, duration) => sum + (duration ?? 0), 0)
							: undefined;
						const durationText =
							totalDuration !== undefined ? formatThoughtDuration(totalDuration) : "";
						const label = durationText
							? `↳ thought · ${durationText} · ${lines.length} lines`
							: `↳ thought · ${lines.length} lines`;
						addThinkingChild(
							cachedLine(paintThoughtLabel(theme, label), ellipsis, paddingX),
							runIndex,
							hidden,
						);
					}
				}
				i = j - 1;
			} else if (content?.type === "text" && content.text?.trim()) {
				hasVisibleText = true;
				addVisibleChild(
					new Markdown(content.text.trim(), this.outputPad, 0, this.markdownTheme, undefined, {
						transform: (markdown: string, availableWidth: number) =>
							applyMarkdownTransformers(
								markdown,
								(this as any).markdownTransformers,
								"assistant",
								(this as any).isStreaming ?? false,
								availableWidth,
							),
					}),
				);
			}
		}
		if (!hasVisibleChild) return;

		// Assistant text ends a tool burst. The live path also does this via
		// message_update events; doing it here too keeps hydrated history from
		// grouping tool rows across turn boundaries.
		if (hasVisibleText) state.currentBurst = [];
		frameCommentary(this, message);
	};

	proto[ASSISTANT_PATCH_KEY] = { originalUpdateContent };
}

function patchRenderers() {
	patchToolExecutionComponent();
	patchAssistantMessageComponent();
}

// Re-render every transcript row we have touched so toggling applies to the
// visible transcript immediately instead of only to future rows.
function refreshTranscript() {
	let ui: any;
	for (const component of state.toolComponents) {
		try {
			// ToolExecutionComponent.invalidate() re-runs updateDisplay.
			component.invalidate?.();
			ui ??= component.ui;
		} catch {
			state.toolComponents.delete(component);
		}
	}
	for (const component of state.assistantComponents) {
		try {
			if (component.lastMessage) component.updateContent?.(component.lastMessage);
			component.invalidate?.();
		} catch {
			state.assistantComponents.delete(component);
		}
	}
	ui?.requestRender?.();
}

function summaryLine(data: SummaryData): string {
	const plural = (count: number) => (count === 1 ? "" : "s");
	const parts: string[] = [];
	if (data.reads) parts.push(`read ${data.reads} file${plural(data.reads)}`);
	if (data.edits) parts.push(`edited ${data.edits} file${plural(data.edits)}`);
	if (data.commands) parts.push(`ran ${data.commands} command${plural(data.commands)}`);
	if (data.others) parts.push(`${data.others} other tool${plural(data.others)}`);
	if (data.failed) parts.push(`${data.failed} failed`);
	if (parts.length === 0) return "";
	const text = parts.join(", ");
	const capitalized = text[0].toUpperCase() + text.slice(1);
	const duration = formatDuration(data.durationMs);
	return duration ? `${capitalized} · ${duration}` : capitalized;
}

function normalizeSummary(input: unknown): SummaryData {
	const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
	return {
		reads: num(source.reads),
		edits: num(source.edits),
		commands: num(source.commands),
		others: num(source.others),
		failed: num(source.failed),
		durationMs: num(source.durationMs),
	};
}

function appendRunSummary(pi: ExtensionAPI) {
	const stats = state.runStats;
	// Single-tool runs are self-evident from the transcript; a summary line
	// would just repeat the row above it.
	if (!isEnabled() || stats.toolCount < 2) return;
	const data: SummaryData = {
		reads: stats.readFiles.size,
		edits: stats.editFiles.size,
		commands: stats.commandCount,
		others: stats.otherCount,
		failed: stats.failedCount,
		durationMs: Date.now() - stats.startedAt,
	};
	pi.appendEntry(SUMMARY_ENTRY_TYPE, data);
}

function silenceLogPath(): string {
	return join(getAgentDir(), SILENCE_LOG_FILENAME);
}

function appendSilenceLog(record: unknown, ctx: ExtensionContext): void {
	try {
		appendFileSync(silenceLogPath(), `${JSON.stringify(record)}\n`, "utf8");
	} catch (error) {
		ctx.ui.notify(
			`Compact transcript silence reminder: could not write log ${silenceLogPath()}: ${error instanceof Error ? error.message : String(error)}`,
			"warning",
		);
	}
}

function silenceSessionId(ctx: ExtensionContext): string {
	try {
		return ctx.sessionManager?.getSessionId?.() ?? "";
	} catch {
		return "";
	}
}

function loopguardLogPath(): string {
	return join(getAgentDir(), LOOPGUARD_LOG_FILENAME);
}

function appendLoopguardLog(record: unknown, ctx: ExtensionContext): void {
	try {
		appendFileSync(loopguardLogPath(), `${JSON.stringify(record)}\n`, "utf8");
	} catch (error) {
		ctx.ui.notify(
			`Compact transcript loop guard: could not write log ${loopguardLogPath()}: ${error instanceof Error ? error.message : String(error)}`,
			"warning",
		);
	}
}

const SILENCE_INTERVAL_MINUTE_MS = 60_000;

function clearSilenceTimer(): void {
	if (state.silenceTimer !== undefined) {
		clearTimeout(state.silenceTimer);
		state.silenceTimer = undefined;
	}
}

function invalidateSilenceTimer(): void {
	state.silenceTimerEpoch += 1;
	clearSilenceTimer();
}

function silenceIntervalMs(): number {
	if (!state.silenceConfig.enabled) return 0;
	const minutes = state.silenceConfig.intervalMinutes;
	if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return 0;
	return minutes * SILENCE_INTERVAL_MINUTE_MS;
}

function resetSilenceTimer(): void {
	state.silenceTimerEpoch += 1;
	clearSilenceTimer();
	if (!state.agentActive || state.loopState.promptActive) return;
	const delay = silenceIntervalMs();
	if (delay <= 0) return;
	const epoch = state.silenceTimerEpoch;
	const timer = setTimeout(() => {
		if (state.silenceTimer !== timer || epoch !== state.silenceTimerEpoch) return;
		state.silenceTimer = undefined;
		markSilenceTimerDue(state.silenceState);
	}, delay);
	timer.unref?.();
	state.silenceTimer = timer;
}

type BoundaryEntry = SilenceBoundaryEntry | LoopguardBoundaryEntry;

function combineBoundary(
	event: { entries?: unknown; continue?: unknown },
	entries: BoundaryEntry[],
): { entries: unknown[]; continue: true } | undefined {
	const seen = new Set<string>();
	const unique = entries.filter((entry) => {
		if (seen.has(entry.customType)) return false;
		seen.add(entry.customType);
		return true;
	});
	if (unique.length === 0) return undefined;
	const existing = Array.isArray(event.entries) ? event.entries : [];
	return { entries: [...existing, ...unique], continue: true };
}

function restoreConfigFromBranch(ctx: ExtensionContext) {
	let nextConfig = loadConfigFromFiles(ctx);
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type === "custom" && entry.customType === CONFIG_ENTRY_TYPE) {
			nextConfig = normalizeConfig(entry.data, nextConfig);
		}
	}
	state.config = nextConfig;
}

type JsonObjectFile =
	| { kind: "ok"; value: Record<string, unknown> }
	| { kind: "missing" }
	| { kind: "invalid"; message: string };

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function readJsonObjectFile(path: string): JsonObjectFile {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { kind: "missing" };
		return { kind: "invalid", message: errorMessage(error) };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		return { kind: "invalid", message: errorMessage(error) };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return { kind: "invalid", message: "expected a JSON object" };
	}
	return { kind: "ok", value: parsed as Record<string, unknown> };
}

function readNagDismissedFlag(): boolean {
	const status = readJsonObjectFile(join(getAgentDir(), "compact-transcript.json"));
	return status.kind === "ok" && status.value[NAG_DISMISSED_KEY] === true;
}

function persistNagDismissed(ctx: ExtensionContext): boolean {
	const configPath = join(getAgentDir(), "compact-transcript.json");
	const existing = readJsonObjectFile(configPath);
	if (existing.kind === "invalid") {
		ctx.ui.notify(
			`Compact Transcript could not update ${configPath}: the file could not be read as a JSON object (${existing.message}). The file was left unchanged.`,
			"warning",
		);
		return false;
	}
	const config = existing.kind === "ok" ? existing.value : {};
	config[NAG_DISMISSED_KEY] = true;
	try {
		writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
		return true;
	} catch (error) {
		ctx.ui.notify(`Compact Transcript could not save ${configPath}: ${errorMessage(error)}`, "warning");
		return false;
	}
}

function checkAndNotifyRecommendedSettings(ctx: ExtensionContext) {
	if (startupSettingsNagShown) return;
	startupSettingsNagShown = true;

	if (readNagDismissedFlag()) return;

	const settingsPath = join(getAgentDir(), "settings.json");
	const initial = readJsonObjectFile(settingsPath);
	if (initial.kind !== "ok") return;
	const settings = initial.value;

	const needsThinkingFix = settings.hideThinkingBlock !== true;
	const needsPadFix = settings.outputPad !== 0;
	if (!needsThinkingFix && !needsPadFix) return;

	const missing: string[] = [];
	if (needsThinkingFix) missing.push("hideThinkingBlock: true");
	if (needsPadFix) missing.push("outputPad: 0");

	// In non-TUI modes (RPC, print), fall back to a one-time warning notification
	// since interactive dialogs are unavailable.
	if (ctx.mode !== "tui") {
		ctx.ui.notify(
			`Compact Transcript tip: set ${missing.join(", ")} in /settings for the best experience.`,
			"warning",
		);
		return;
	}

	// Interactive confirm dialog.
	const message = [
		"Compact Transcript works best with:",
		...missing.map((m) => `  • ${m}`),
		"",
		"Apply these recommended settings now?",
	].join("\n");

	ctx.ui.confirm("Compact Transcript", message).then((accepted) => {
		if (accepted) {
			// Re-read settings fresh (may have changed since we last read).
			const existing = readJsonObjectFile(settingsPath);
			if (existing.kind === "invalid") {
				ctx.ui.notify(
					`Compact Transcript settings were not changed: ${settingsPath} could not be read as a JSON object (${existing.message}).`,
					"warning",
				);
				return;
			}
			const current = existing.kind === "ok" ? existing.value : {};
			if (needsThinkingFix) current.hideThinkingBlock = true;
			if (needsPadFix) current.outputPad = 0;
			try {
				writeFileSync(settingsPath, JSON.stringify(current, null, 2) + "\n", "utf8");
			} catch (error) {
				ctx.ui.notify(`Compact Transcript settings could not be saved: ${errorMessage(error)}`, "warning");
				return;
			}
			ctx.ui.notify(
				"Compact Transcript settings applied! Reload to take effect (/reload).",
				"info",
			);
		} else if (persistNagDismissed(ctx)) {
			ctx.ui.notify(
				"Compact Transcript tip dismissed. Adjust anytime via /settings.",
				"info",
			);
		}
	});
}

function setEnabled(enabled: boolean, pi: ExtensionAPI, ctx: ExtensionContext) {
	state.config.enabled = enabled;
	// Session entries represent only the command's enabled override; file-only
	// settings such as summaryStyle should continue to follow configuration.
	pi.appendEntry(CONFIG_ENTRY_TYPE, { enabled });
	refreshTranscript();
	ctx.ui.notify(`Compact transcript: ${enabled ? "on" : "off"}`, "info");
}

function parseBoolean(value: string | undefined): boolean | undefined {
	if (!value) return undefined;
	const normalized = value.trim().toLowerCase();
	if (["on", "true", "yes", "1"].includes(normalized)) return true;
	if (["off", "false", "no", "0"].includes(normalized)) return false;
	return undefined;
}

function registerCommand(pi: ExtensionAPI) {
	pi.registerCommand("compact-transcript", {
		description: "Toggle compact transcript rendering (on/off).",
		getArgumentCompletions(prefix: string) {
			return ["on", "off", "status"]
				.filter((value) => value.startsWith(prefix.trimStart()))
				.map((value) => ({ value, label: value }));
		},
		handler: async (args, ctx) => {
			captureTheme(ctx);
			const trimmed = args.trim().toLowerCase();
			if (trimmed === "status") {
				ctx.ui.notify(`Compact transcript: ${isEnabled() ? "on" : "off"}`, "info");
				return;
			}
			if (!trimmed) {
				setEnabled(!isEnabled(), pi, ctx);
				return;
			}
			const parsed = parseBoolean(trimmed);
			if (parsed !== undefined) {
				setEnabled(parsed, pi, ctx);
				return;
			}
			ctx.ui.notify(`Unknown option "${trimmed}". Usage: /compact-transcript [on|off|status]`, "error");
		},
	});
}

export default function compactTranscript(pi: ExtensionAPI) {
	patchRenderers();
	registerCommand(pi);

	pi.registerEntryRenderer<SummaryData>(SUMMARY_ENTRY_TYPE, (entry, _options, theme) => {
		// Summaries are still recorded while hidden, so they reappear if switched back on.
		if (state.config.summaryStyle === "off") return undefined;
		const line = summaryLine(normalizeSummary(entry.data));
		if (!line) return undefined;
		if (state.config.summaryStyle === "quote") {
			return new Markdown(`> ${line}`, 0, 0, getMarkdownTheme());
		}
		return new Text(theme.fg("muted", line), 0, 0);
	});

	pi.on("session_start", async (event, ctx) => {
		invalidateSilenceTimer();
		state.agentActive = false;
		state.sessionId = silenceSessionId(ctx);
		restoreConfigFromBranch(ctx);
		state.silenceConfig = loadSilenceConfig(join(getAgentDir(), "compact-transcript.json"), (message) =>
			ctx.ui.notify(message, "warning"),
		);
		state.silenceState = createSilenceState();
		state.reasoningConfig = loadReasoningSignalConfig(
			join(getAgentDir(), "compact-transcript.json"),
			(message) => ctx.ui.notify(message, "warning"),
		);
		state.loopState = createLoopguardState();
		captureTheme(ctx);
		clearCurrentThought();
		// Drop all per-tool state and component registries from the previous
		// session; stale burst counts otherwise corrupt the rebuilt transcript
		// after resume or /reload.
		resetToolRun();
		state.runStats = newRunStats();
		state.toolComponents = new Set();
		state.assistantComponents = new Set();
		ctx.ui.setWorkingMessage();
		ctx.ui.setStatus(LOOPGUARD_STATUS_KEY, undefined);

		if (event.reason === "startup") {
			checkAndNotifyRecommendedSettings(ctx);
		}
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		invalidateSilenceTimer();
		discardSilenceTimerDue(state.silenceState);
		discardSilenceContinuation(state.silenceState);
		flushQueuedInterventions(state.loopState);
		state.agentActive = false;
		clearCurrentThought();
		stopBlinkTimer();
		ctx.ui.setStatus(LOOPGUARD_STATUS_KEY, undefined);
		ctx.ui.setWorkingMessage();
	});

	pi.on("input", (event) => {
		if (event.source === "extension") return;
		discardSilenceTimerDue(state.silenceState);
		resetSilenceTimer();
	});

	pi.on("message_start", (event, _ctx) => {
		if (event.message?.role === "assistant") resetThoughtTimings();
		if (event.message?.role === "assistant" || event.message?.role === "user") clearCurrentThought();
	});

	pi.on("message_end", (event) => {
		if (event.message?.role === "assistant") {
			attachFinalThoughtDurations(event.message);
			clearCurrentThought();
		}
		if (event.message?.role !== "user") return;
		discardSilenceTimerDue(state.silenceState);
		resetSilenceTimer();
	});

	pi.on("before_agent_start", (_event, ctx) => {
		beginTopLevelTurn(state.silenceState);
		beginTopLevelLoopguardTurn(state.loopState);
		flushQueuedInterventions(state.loopState);
		resetSilenceTimer();
		ctx.ui.setStatus(LOOPGUARD_STATUS_KEY, undefined);
	});

	pi.on("agent_start", (_event, ctx) => {
		state.agentActive = true;
		captureTheme(ctx);
		clearCurrentThought();
		resetToolRun();
		state.runStats = newRunStats();
		if (state.silenceTimer === undefined) resetSilenceTimer();
	});

	pi.on("agent_end", (_event, _ctx) => {
		state.agentActive = false;
		invalidateSilenceTimer();
		discardSilenceTimerDue(state.silenceState);
		discardSilenceContinuation(state.silenceState);
		flushQueuedInterventions(state.loopState);
		state.currentBurst = [];
		clearCurrentThought();
		state.runningToolIds.clear();
		stopBlinkTimer();
		appendRunSummary(pi);
	});

	pi.on("turn_start", (_event, ctx) => {
		captureTheme(ctx);
	});

	pi.on("turn_end", async (event, ctx) => {
		const sessionId = silenceSessionId(ctx);
		const timestamp = new Date().toISOString();
		const cwd = ctx.cwd;
		const model = modelInfoFrom(ctx.model) ?? modelInfoFrom(event.message);
		const stepInput = {
			message: event.message,
			outcome: (event as { outcome?: unknown }).outcome,
			toolResults: (event as { toolResults?: unknown }).toolResults,
		};
		const step = classifyAssistantStep(stepInput);
		const loopResult = step.accepted
			? processLoopguardStep(
					state.loopState,
					{
						visibleText: step.visibleText,
						hasToolCall: step.hasToolCall,
						thinking: step.thinking,
					},
					state.reasoningConfig,
				)
			: undefined;
		const intervention = loopResult?.intervention;
		const isL3Abort = intervention?.level === "L3";
		const promptActive = state.loopState.promptActive;
		const queuedInterventions =
			!promptActive && !isL3Abort ? flushQueuedInterventions(state.loopState) : [];
		const hasLoopIntervention = Boolean(intervention) || queuedInterventions.length > 0;
		const suppressSilence = hasLoopIntervention || promptActive;
		const silenceResult = advanceSilenceState(state.silenceState, stepInput, state.silenceConfig, {
			suppressReminder: suppressSilence,
		});
		if (silenceResult.outcome) {
			appendSilenceLog(
				createSilenceOutcomeRecord({
					sessionId,
					timestamp,
					cwd,
					gotText: silenceResult.outcome.gotText,
					model,
				}),
				ctx,
			);
		}
		const silenceEntries: BoundaryEntry[] = [];
		if (suppressSilence) {
			discardSilenceTimerDue(state.silenceState);
		} else {
			const timerDue = step.accepted && state.agentActive && consumeSilenceTimerDue(state.silenceState);
			if (!step.accepted || !state.agentActive) discardSilenceTimerDue(state.silenceState);
			if (silenceResult.remind || timerDue) {
				discardSilenceTimerDue(state.silenceState);
				const source: SilenceReminderTrigger = silenceResult.remind ? "steps" : "timer";
				if (!silenceResult.remind) state.silenceState.streak = 0;
				markSilenceReminderDelivered(state.silenceState);
				appendSilenceLog(
					createSilenceReminderRecord({
						sessionId,
						timestamp,
						cwd,
						steps: state.silenceConfig.steps,
						source,
						model,
					}),
					ctx,
				);
				silenceEntries.push(createSilenceReminderEntry(state.silenceConfig.message));
				resetSilenceTimer();
			}
			if (silenceResult.continuation) {
				appendSilenceLog(
					createSilenceContinuationRecord({ sessionId, timestamp, cwd, model }),
					ctx,
				);
				silenceEntries.push(createSilenceContinuationEntry(state.silenceConfig.continuationMessage));
			}
		}
		if (loopResult) {
			for (const outcome of loopResult.outcomes ?? []) {
				appendLoopguardLog(
					createLoopOutcomeRecord({
						level: outcome.level,
						gotProgress: outcome.gotProgress,
						sessionId,
						timestamp: new Date().toISOString(),
						cwd,
						model,
					}),
					ctx,
				);
			}
		}
		if (intervention?.level === "L3") {
			appendLoopguardLog(
				createLoopInterventionRecord({
					level: "L3",
					reason: intervention.reason,
					sessionId,
					timestamp: new Date().toISOString(),
					cwd,
					model,
				}),
				ctx,
			);
			ctx.ui.setStatus(LOOPGUARD_STATUS_KEY, `Loop guard L3 abort: ${intervention.reason}`);
			flushQueuedInterventions(state.loopState);
			ctx.abort();
			return undefined;
		}
		const loopEntries: BoundaryEntry[] = [];
		if (!promptActive) {
			for (const queued of queuedInterventions) {
				appendLoopguardLog(
					createLoopInterventionRecord({
						level: queued.level,
						reason: queued.reason,
						sessionId,
						timestamp,
						cwd,
						model,
					}),
					ctx,
				);
				markInterventionDelivered(state.loopState, queued.level);
				loopEntries.push(createLoopguardInterventionEntry(queued.level));
			}
			if (intervention && intervention.level !== "L3" && !intervention.queued) {
				appendLoopguardLog(
					createLoopInterventionRecord({
						level: intervention.level,
						reason: intervention.reason,
						sessionId,
						timestamp,
						cwd,
						model,
					}),
					ctx,
				);
				markInterventionDelivered(state.loopState, intervention.level);
				loopEntries.push(createLoopguardInterventionEntry(intervention.level));
			}
			if (loopEntries.length > 0) resetSilenceTimer();
		}
		return combineBoundary(event, loopEntries.length > 0 ? loopEntries : silenceEntries);
	});

	pi.on("ui_prompt_start", () => {
		setLoopguardPromptActive(state.loopState, true);
		// Blocking prompts suspend silence reminders; end restarts a full interval.
		invalidateSilenceTimer();
		discardSilenceTimerDue(state.silenceState);
		discardSilenceContinuation(state.silenceState);
	});

	pi.on("ui_prompt_end", async (_event, _ctx) => {
		setLoopguardPromptActive(state.loopState, false);
		state.silenceState.streak = 0;
		if (state.agentActive) resetSilenceTimer();
	});

	pi.on("message_update", (event, ctx) => {
		captureTheme(ctx);
		const type = event.assistantMessageEvent?.type;
		if (typeof type === "string" && type.startsWith("thinking_")) {
			recordThoughtTiming(event.message, event.assistantMessageEvent);
			updateCurrentThoughtFromMessage(event.message, event.assistantMessageEvent);
			state.currentBurst = [];
		}
		if (typeof type === "string" && type.startsWith("toolcall_")) {
			clearCurrentThought();
		}
		if (type === "text_start" && messageHasVisibleText(event.message)) {
			clearCurrentThought();
		}
		if (textSignalHasVisibleContent(event.assistantMessageEvent)) {
			clearCurrentThought();
			// Visible assistant text ends the current tool burst. Do not split on
			// text_start alone: some providers create empty text blocks before a
			// tool-only turn, and those blocks are hidden from the transcript.
			state.currentBurst = [];
		}
	});

	pi.on("tool_execution_start", (event, ctx) => {
		captureTheme(ctx);
		beginTool(event.toolCallId, event.toolName, event.args);
	});

	pi.on("tool_execution_update", (event, ctx) => {
		captureTheme(ctx);
		updateToolResult(event.toolCallId, event.partialResult, false, true);
	});

	pi.on("tool_execution_end", (event, ctx) => {
		captureTheme(ctx);
		updateToolResult(event.toolCallId, event.result, event.isError, false);
	});
}
