import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";

export type DiffPresentationMode = "split" | "unified" | "compact" | "summary";
export type DiffLineKind = "add" | "remove" | "context";

export interface DiffLineEntry {
	kind: "line";
	lineKind: DiffLineKind;
	oldLineNumber: number | null;
	newLineNumber: number | null;
	fallbackLineNumber: string;
	content: string;
	raw: string;
	hunkIndex: number;
}

export interface DiffMetaEntry {
	kind: "meta" | "hunk" | "file";
	raw: string;
	hunkIndex: number;
}

export type ParsedDiffEntry = DiffLineEntry | DiffMetaEntry;

export interface DiffStats {
	added: number;
	removed: number;
	context: number;
	hunks: number;
	files: number;
	lines: number;
}

export interface ParsedDiff {
	entries: ParsedDiffEntry[];
	stats: DiffStats;
}

export interface SplitDiffRow {
	left?: DiffLineEntry;
	right?: DiffLineEntry;
	meta?: DiffMetaEntry;
	hunkIndex: number | null;
}

export interface DiffSpan {
	start: number;
	end: number;
}

export interface DiffTheme {
	fg(color: string, text: string): string;
	inverse?(text: string): string;
}

const MIN_COMPACT_WIDTH = 8;
const MIN_UNIFIED_WIDTH = 18;
const SPLIT_MIN_WIDTH = 120;
const MIN_SPLIT_COLUMN_WIDTH = 24;
const MAX_EXPANDED_DIFF_LINES = 30;
const SPLIT_SEPARATOR = " │ ";
const MIN_LINE_NUMBER_WIDTH = 2;
const MAX_INLINE_DIFF_LINE_LENGTH = 700;

const LEGACY_LINE_PATTERN = /^([+\- ])(\s*\d+)\s(.*)$/;
const HUNK_HEADER_PATTERN = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;
const INLINE_TOKEN_PATTERN = /(\s+|[A-Za-z0-9_]+|[^A-Za-z0-9_\s])/g;

function normalizeDiffWidth(width: number): number {
	if (!Number.isFinite(width)) {
		return 0;
	}
	return Math.max(0, Math.floor(width));
}

export function canRenderSplitLayout(width: number): boolean {
	const safeWidth = normalizeDiffWidth(width);
	return safeWidth >= MIN_SPLIT_COLUMN_WIDTH * 2 + visibleWidth(SPLIT_SEPARATOR);
}

export function resolveDiffPresentationMode(width: number): DiffPresentationMode {
	const safeWidth = normalizeDiffWidth(width);
	if (safeWidth < MIN_COMPACT_WIDTH) {
		return "summary";
	}
	if (safeWidth < MIN_UNIFIED_WIDTH) {
		return "compact";
	}
	return safeWidth >= SPLIT_MIN_WIDTH && canRenderSplitLayout(safeWidth) ? "split" : "unified";
}

function toNumber(value: string | undefined): number | null {
	if (!value) {
		return null;
	}
	const parsed = Number.parseInt(value, 10);
	return Number.isNaN(parsed) ? null : parsed;
}

function classifyMetaLine(raw: string): DiffMetaEntry["kind"] {
	if (raw.startsWith("@@")) {
		return "hunk";
	}
	if (
		raw.startsWith("diff --git")
		|| raw.startsWith("index ")
		|| raw.startsWith("--- ")
		|| raw.startsWith("+++ ")
		|| raw.startsWith("rename from ")
		|| raw.startsWith("rename to ")
		|| raw.startsWith("new file mode ")
		|| raw.startsWith("deleted file mode ")
	) {
		return "file";
	}
	return "meta";
}

function parseDiffLine(line: string): { lineKind: DiffLineKind; lineNumber: string; content: string } | null {
	const matched = line.match(LEGACY_LINE_PATTERN);
	if (!matched) {
		return null;
	}
	const prefix = matched[1] ?? " ";
	const lineKind: DiffLineKind = prefix === "+" ? "add" : prefix === "-" ? "remove" : "context";
	return {
		lineKind,
		lineNumber: (matched[2] ?? "").trim(),
		content: matched[3] ?? "",
	};
}

export function parseDiff(diffText: string): ParsedDiff {
	const stats: DiffStats = { added: 0, removed: 0, context: 0, hunks: 0, files: 0, lines: 0 };
	const entries: ParsedDiffEntry[] = [];
	if (!diffText.trim()) {
		return { entries, stats };
	}

	let hunkIndex = 0;
	let oldLineCursor: number | null = null;
	let newLineCursor: number | null = null;
	let lineNumberDelta = 0;

	const ensureImplicitHunk = () => {
		hunkIndex = hunkIndex > 0 ? hunkIndex : 1;
		stats.hunks = Math.max(stats.hunks, hunkIndex);
	};

	const pushLineEntry = (
		lineKind: DiffLineKind,
		oldLineNumber: number | null,
		newLineNumber: number | null,
		fallbackLineNumber: string,
		rawLine: string,
		content: string,
	) => {
		entries.push({
			kind: "line",
			lineKind,
			oldLineNumber,
			newLineNumber,
			fallbackLineNumber,
			content,
			raw: rawLine,
			hunkIndex,
		});
	};

	for (const rawLine of diffText.replace(/\r/g, "").split("\n")) {
		stats.lines++;

		const hunkMatch = rawLine.match(HUNK_HEADER_PATTERN);
		if (hunkMatch) {
			hunkIndex++;
			stats.hunks = Math.max(stats.hunks, hunkIndex);
			oldLineCursor = toNumber(hunkMatch[1]);
			newLineCursor = toNumber(hunkMatch[3]);
			lineNumberDelta = (newLineCursor ?? 0) - (oldLineCursor ?? 0);
			entries.push({ kind: "hunk", raw: rawLine, hunkIndex });
			continue;
		}

		if (rawLine.startsWith("diff --git ")) {
			stats.files++;
			oldLineCursor = null;
			newLineCursor = null;
			lineNumberDelta = 0;
			entries.push({ kind: "file", raw: rawLine, hunkIndex });
			continue;
		}

		if (rawLine.startsWith("--- ") || rawLine.startsWith("+++ ")) {
			oldLineCursor = null;
			newLineCursor = null;
			lineNumberDelta = 0;
		}

		if (rawLine.trim() === "...") {
			entries.push({ kind: "meta", raw: rawLine, hunkIndex });
			continue;
		}

		const canonical = parseDiffLine(rawLine);
		if (canonical) {
			ensureImplicitHunk();
			const parsedNumber = toNumber(canonical.lineNumber);
			let oldLineNumber: number | null = null;
			let newLineNumber: number | null = null;

			if (canonical.lineKind === "add") {
				newLineNumber = parsedNumber ?? newLineCursor;
				if (newLineNumber !== null) {
					newLineCursor = newLineNumber + 1;
				}
				stats.added++;
				lineNumberDelta++;
			} else if (canonical.lineKind === "remove") {
				oldLineNumber = parsedNumber ?? oldLineCursor;
				if (oldLineNumber !== null) {
					oldLineCursor = oldLineNumber + 1;
				}
				stats.removed++;
				lineNumberDelta--;
			} else {
				oldLineNumber = parsedNumber ?? oldLineCursor;
				newLineNumber = parsedNumber !== null ? parsedNumber + lineNumberDelta : newLineCursor;
				if (oldLineNumber !== null) {
					oldLineCursor = oldLineNumber + 1;
				}
				if (newLineNumber !== null) {
					newLineCursor = newLineNumber + 1;
				}
				stats.context++;
			}

			const fallback = canonical.lineNumber || (oldLineNumber !== null ? `${oldLineNumber}` : newLineNumber !== null ? `${newLineNumber}` : "");
			pushLineEntry(canonical.lineKind, oldLineNumber, newLineNumber, fallback, rawLine, canonical.content);
			continue;
		}

		if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
			ensureImplicitHunk();
			stats.removed++;
			const oldLineNumber = oldLineCursor;
			if (oldLineCursor !== null) {
				oldLineCursor++;
			}
			lineNumberDelta--;
			pushLineEntry("remove", oldLineNumber, null, oldLineNumber !== null ? `${oldLineNumber}` : "", rawLine, rawLine.slice(1));
			continue;
		}

		if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
			ensureImplicitHunk();
			stats.added++;
			const newLineNumber = newLineCursor;
			if (newLineCursor !== null) {
				newLineCursor++;
			}
			lineNumberDelta++;
			pushLineEntry("add", null, newLineNumber, newLineNumber !== null ? `${newLineNumber}` : "", rawLine, rawLine.slice(1));
			continue;
		}

		if (rawLine.startsWith(" ")) {
			ensureImplicitHunk();
			stats.context++;
			const oldLineNumber = oldLineCursor;
			const newLineNumber = newLineCursor;
			if (oldLineCursor !== null) {
				oldLineCursor++;
			}
			if (newLineCursor !== null) {
				newLineCursor++;
			}
			const fallback = oldLineNumber !== null ? `${oldLineNumber}` : newLineNumber !== null ? `${newLineNumber}` : "";
			pushLineEntry("context", oldLineNumber, newLineNumber, fallback, rawLine, rawLine.slice(1));
			continue;
		}

		entries.push({ kind: classifyMetaLine(rawLine), raw: rawLine, hunkIndex });
	}

	if (stats.hunks === 0 && (stats.added > 0 || stats.removed > 0 || stats.context > 0)) {
		stats.hunks = 1;
	}
	if (stats.files === 0) {
		const patchStyleFileHeaders = entries.filter((entry) => entry.kind === "file" && entry.raw.startsWith("+++ ")).length;
		if (patchStyleFileHeaders > 0) {
			stats.files = patchStyleFileHeaders;
		} else if (stats.hunks > 0) {
			stats.files = 1;
		}
	}

	return { entries, stats };
}

function collectConsecutiveLineEntries(
	entries: ParsedDiffEntry[],
	startIndex: number,
	lineKind: DiffLineKind,
): { collected: DiffLineEntry[]; nextIndex: number } {
	const collected: DiffLineEntry[] = [];
	let index = startIndex;
	while (index < entries.length) {
		const candidate = entries[index];
		if (!candidate || candidate.kind !== "line" || candidate.lineKind !== lineKind) {
			break;
		}
		collected.push(candidate);
		index++;
	}
	return { collected, nextIndex: index };
}

export function buildSplitRows(entries: ParsedDiffEntry[]): SplitDiffRow[] {
	const rows: SplitDiffRow[] = [];
	let index = 0;

	while (index < entries.length) {
		const entry = entries[index];
		if (!entry) {
			break;
		}
		if (entry.kind !== "line") {
			rows.push({ meta: entry, hunkIndex: entry.hunkIndex || null });
			index++;
			continue;
		}
		if (entry.lineKind === "remove") {
			const removedResult = collectConsecutiveLineEntries(entries, index, "remove");
			const addedResult = collectConsecutiveLineEntries(entries, removedResult.nextIndex, "add");
			index = addedResult.nextIndex;
			const pairCount = Math.max(removedResult.collected.length, addedResult.collected.length);
			for (let pairIndex = 0; pairIndex < pairCount; pairIndex++) {
				const left = removedResult.collected[pairIndex];
				const right = addedResult.collected[pairIndex];
				rows.push({ left, right, hunkIndex: left?.hunkIndex ?? right?.hunkIndex ?? null });
			}
			continue;
		}
		if (entry.lineKind === "add") {
			rows.push({ right: entry, hunkIndex: entry.hunkIndex || null });
			index++;
			continue;
		}
		rows.push({ left: entry, right: entry, hunkIndex: entry.hunkIndex || null });
		index++;
	}

	return rows;
}

function tokenizeInlineDiff(input: string): Array<{ value: string; start: number; end: number }> {
	if (!input) {
		return [];
	}
	const tokens: Array<{ value: string; start: number; end: number }> = [];
	INLINE_TOKEN_PATTERN.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = INLINE_TOKEN_PATTERN.exec(input)) !== null) {
		const value = match[0] ?? "";
		if (!value) {
			continue;
		}
		tokens.push({ value, start: match.index, end: match.index + value.length });
	}
	if (tokens.length === 0 && input.length > 0) {
		tokens.push({ value: input, start: 0, end: input.length });
	}
	return tokens;
}

function mergeSpans(spans: DiffSpan[]): DiffSpan[] {
	if (spans.length <= 1) {
		return spans;
	}
	const sorted = [...spans].sort((a, b) => a.start - b.start);
	const merged: DiffSpan[] = [sorted[0]!];
	for (let index = 1; index < sorted.length; index++) {
		const current = sorted[index]!;
		const previous = merged[merged.length - 1]!;
		if (current.start <= previous.end) {
			previous.end = Math.max(previous.end, current.end);
			continue;
		}
		merged.push({ ...current });
	}
	return merged;
}

function tokensToDiffSpans(
	text: string,
	tokens: Array<{ value: string; start: number; end: number }>,
	changedIndexes: Set<number>,
): DiffSpan[] {
	if (tokens.length === 0 || changedIndexes.size === 0) {
		return [];
	}
	const spans: DiffSpan[] = [];
	let start: number | null = null;
	let end = -1;
	for (let index = 0; index < tokens.length; index++) {
		if (!changedIndexes.has(index)) {
			if (start !== null && end > start) {
				spans.push({ start, end });
				start = null;
				end = -1;
			}
			continue;
		}
		const token = tokens[index]!;
		if (start === null) {
			start = token.start;
			end = token.end;
		} else {
			end = token.end;
		}
	}
	if (start !== null && end > start) {
		spans.push({ start, end });
	}
	const trimmed: DiffSpan[] = [];
	for (const span of spans) {
		let spanStart = span.start;
		let spanEnd = span.end;
		while (spanStart < spanEnd && /\s/.test(text[spanStart] ?? "")) {
			spanStart++;
		}
		while (spanEnd > spanStart && /\s/.test(text[spanEnd - 1] ?? "")) {
			spanEnd--;
		}
		if (spanEnd > spanStart) {
			trimmed.push({ start: spanStart, end: spanEnd });
		}
	}
	return mergeSpans(trimmed);
}

function computeInlineDiffSpans(leftLine: string, rightLine: string): { left: DiffSpan[]; right: DiffSpan[] } {
	if (leftLine === rightLine) {
		return { left: [], right: [] };
	}
	if (leftLine.length > MAX_INLINE_DIFF_LINE_LENGTH || rightLine.length > MAX_INLINE_DIFF_LINE_LENGTH) {
		return { left: [], right: [] };
	}
	const leftTokens = tokenizeInlineDiff(leftLine);
	const rightTokens = tokenizeInlineDiff(rightLine);
	const leftCount = leftTokens.length;
	const rightCount = rightTokens.length;
	if (leftCount === 0 || rightCount === 0) {
		return {
			left: leftLine.trim().length > 0 ? [{ start: 0, end: leftLine.length }] : [],
			right: rightLine.trim().length > 0 ? [{ start: 0, end: rightLine.length }] : [],
		};
	}

	const table: number[][] = Array.from({ length: leftCount + 1 }, () => Array<number>(rightCount + 1).fill(0));
	for (let leftIndex = 1; leftIndex <= leftCount; leftIndex++) {
		const leftToken = leftTokens[leftIndex - 1];
		for (let rightIndex = 1; rightIndex <= rightCount; rightIndex++) {
			const rightToken = rightTokens[rightIndex - 1];
			if (leftToken?.value === rightToken?.value) {
				table[leftIndex]![rightIndex] = (table[leftIndex - 1]?.[rightIndex - 1] ?? 0) + 1;
			} else {
				const top = table[leftIndex - 1]?.[rightIndex] ?? 0;
				const side = table[leftIndex]?.[rightIndex - 1] ?? 0;
				table[leftIndex]![rightIndex] = Math.max(top, side);
			}
		}
	}

	const changedLeft = new Set<number>();
	const changedRight = new Set<number>();
	let leftCursor = leftCount;
	let rightCursor = rightCount;
	while (leftCursor > 0 && rightCursor > 0) {
		const leftToken = leftTokens[leftCursor - 1];
		const rightToken = rightTokens[rightCursor - 1];
		if (leftToken?.value === rightToken?.value) {
			leftCursor--;
			rightCursor--;
			continue;
		}
		const top = table[leftCursor - 1]?.[rightCursor] ?? 0;
		const side = table[leftCursor]?.[rightCursor - 1] ?? 0;
		if (top >= side) {
			changedLeft.add(leftCursor - 1);
			leftCursor--;
		} else {
			changedRight.add(rightCursor - 1);
			rightCursor--;
		}
	}
	while (leftCursor > 0) {
		changedLeft.add(leftCursor - 1);
		leftCursor--;
	}
	while (rightCursor > 0) {
		changedRight.add(rightCursor - 1);
		rightCursor--;
	}
	return {
		left: tokensToDiffSpans(leftLine, leftTokens, changedLeft),
		right: tokensToDiffSpans(rightLine, rightTokens, changedRight),
	};
}

function buildInlineHighlightMap(rows: SplitDiffRow[]): WeakMap<DiffLineEntry, DiffSpan[]> {
	const highlights = new WeakMap<DiffLineEntry, DiffSpan[]>();
	for (const row of rows) {
		if (!row.left || !row.right) {
			continue;
		}
		if (row.left.lineKind !== "remove" || row.right.lineKind !== "add") {
			continue;
		}
		const leftText = normalizeCodeWhitespace(row.left.content);
		const rightText = normalizeCodeWhitespace(row.right.content);
		const inline = computeInlineDiffSpans(leftText, rightText);
		if (inline.left.length > 0) {
			highlights.set(row.left, inline.left);
		}
		if (inline.right.length > 0) {
			highlights.set(row.right, inline.right);
		}
	}
	return highlights;
}

function getLineNumberWidth(entries: ParsedDiffEntry[]): number {
	let maxWidth = MIN_LINE_NUMBER_WIDTH;
	for (const entry of entries) {
		if (entry.kind !== "line") {
			continue;
		}
		const candidates = [entry.oldLineNumber, entry.newLineNumber, toNumber(entry.fallbackLineNumber)].filter(
			(value): value is number => value !== null,
		);
		for (const candidate of candidates) {
			maxWidth = Math.max(maxWidth, `${candidate}`.length);
		}
	}
	return maxWidth;
}

function formatLineNumber(value: number | null, fallback: string, width: number): string {
	if (value !== null) {
		return `${value}`.padStart(width, " ");
	}
	if (fallback.trim()) {
		return fallback.trim().slice(-width).padStart(width, " ");
	}
	return " ".repeat(width);
}

function getCellLineNumber(line: DiffLineEntry, side: "left" | "right"): number | null {
	if (side === "left") {
		return line.oldLineNumber ?? (line.lineKind === "context" ? line.newLineNumber : null);
	}
	return line.newLineNumber ?? (line.lineKind === "context" ? line.oldLineNumber : null);
}

function normalizeCodeWhitespace(text: string): string {
	return text.replace(/\t/g, "    ");
}

function applyEmphasis(theme: DiffTheme, text: string, spans: DiffSpan[]): string {
	if (spans.length === 0 || typeof theme.inverse !== "function") {
		return text;
	}
	let output = "";
	let position = 0;
	for (const span of spans) {
		if (span.start > position) {
			output += text.slice(position, span.start);
		}
		output += theme.inverse(text.slice(span.start, span.end));
		position = span.end;
	}
	if (position < text.length) {
		output += text.slice(position);
	}
	return output;
}

function colorForKind(lineKind: DiffLineKind): "toolDiffAdded" | "toolDiffRemoved" | "toolDiffContext" {
	if (lineKind === "add") {
		return "toolDiffAdded";
	}
	if (lineKind === "remove") {
		return "toolDiffRemoved";
	}
	return "toolDiffContext";
}

function markerForKind(lineKind: DiffLineKind): string {
	if (lineKind === "add") {
		return "+";
	}
	if (lineKind === "remove") {
		return "-";
	}
	return " ";
}

function clampLineToWidth(text: string, width: number): string {
	const safeWidth = normalizeDiffWidth(width);
	if (safeWidth === 0) {
		return "";
	}
	if (visibleWidth(text) <= safeWidth) {
		return text;
	}
	return truncateToWidth(text, safeWidth, "…");
}

function buildDiffSummaryText(stats: DiffStats, width: number): string {
	const safeWidth = normalizeDiffWidth(width);
	if (safeWidth === 0) {
		return "";
	}
	const plural = (count: number, singular: string) => (count === 1 ? singular : `${singular}s`);
	const candidates = [
		`↳ diff +${stats.added} -${stats.removed} • ${stats.hunks} ${plural(stats.hunks, "hunk")} • ${stats.files} ${plural(stats.files, "file")}`,
		`↳ diff +${stats.added} -${stats.removed} • ${stats.hunks}h • ${stats.files}f`,
		`↳ diff +${stats.added} -${stats.removed}`,
		`+${stats.added} -${stats.removed}`,
		"diff",
		"…",
	];
	for (const candidate of candidates) {
		if (visibleWidth(candidate) <= safeWidth) {
			return candidate;
		}
	}
	return truncateToWidth(candidates[candidates.length - 1] ?? "", safeWidth, "");
}

function buildOmissionHintText(remainingLines: number, width: number): string {
	const safeWidth = normalizeDiffWidth(width);
	const unit = remainingLines === 1 ? "diff line" : "diff lines";
	const candidates = [`… (${remainingLines} more ${unit})`, `… (+${remainingLines})`, "…"];
	for (const candidate of candidates) {
		if (visibleWidth(candidate) <= safeWidth) {
			return candidate;
		}
	}
	return candidates[candidates.length - 1] ?? "…";
}

function renderMetaEntry(entry: DiffMetaEntry, theme: DiffTheme): string {
	return theme.fg("dim", entry.raw.trimEnd());
}

function renderUnifiedRows(
	entries: ParsedDiffEntry[],
	theme: DiffTheme,
	lineNumberWidth: number,
	inlineHighlights: WeakMap<DiffLineEntry, DiffSpan[]>,
): string[] {
	const rows: string[] = [];
	for (const entry of entries) {
		if (entry.kind !== "line") {
			rows.push(renderMetaEntry(entry, theme));
			continue;
		}
		const lineNumber = entry.lineKind === "add"
			? formatLineNumber(entry.newLineNumber, entry.fallbackLineNumber, lineNumberWidth)
			: formatLineNumber(entry.oldLineNumber, entry.fallbackLineNumber, lineNumberWidth);
		const codeText = normalizeCodeWhitespace(entry.content);
		const emphasized = applyEmphasis(theme, codeText, inlineHighlights.get(entry) ?? []);
		rows.push(theme.fg(colorForKind(entry.lineKind), `${markerForKind(entry.lineKind)}${lineNumber} ${emphasized}`));
	}
	return rows;
}

function renderCompactRows(
	entries: ParsedDiffEntry[],
	theme: DiffTheme,
	inlineHighlights: WeakMap<DiffLineEntry, DiffSpan[]>,
): string[] {
	const rows: string[] = [];
	for (const entry of entries) {
		if (entry.kind !== "line") {
			rows.push(renderMetaEntry(entry, theme));
			continue;
		}
		const codeText = normalizeCodeWhitespace(entry.content);
		const emphasized = applyEmphasis(theme, codeText, inlineHighlights.get(entry) ?? []);
		rows.push(theme.fg(colorForKind(entry.lineKind), `${markerForKind(entry.lineKind)} ${emphasized}`));
	}
	return rows;
}

function fitCellToWidth(text: string, width: number): string {
	const safeWidth = normalizeDiffWidth(width);
	const clamped = clampLineToWidth(text, safeWidth);
	const padding = Math.max(0, safeWidth - visibleWidth(clamped));
	return clamped + " ".repeat(padding);
}

function renderSplitCell(
	line: DiffLineEntry | undefined,
	side: "left" | "right",
	columnWidth: number,
	lineNumberWidth: number,
	theme: DiffTheme,
	inlineHighlights: WeakMap<DiffLineEntry, DiffSpan[]>,
): string {
	if (!line) {
		return " ".repeat(columnWidth);
	}
	const lineNumber = formatLineNumber(getCellLineNumber(line, side), line.fallbackLineNumber, lineNumberWidth);
	const codeText = normalizeCodeWhitespace(line.content);
	const emphasized = applyEmphasis(theme, codeText, inlineHighlights.get(line) ?? []);
	const cell = theme.fg(colorForKind(line.lineKind), `${markerForKind(line.lineKind)} ${lineNumber} ${emphasized}`);
	return fitCellToWidth(cell, columnWidth);
}

function renderSplitRows(
	rows: SplitDiffRow[],
	entries: ParsedDiffEntry[],
	theme: DiffTheme,
	width: number,
	inlineHighlights: WeakMap<DiffLineEntry, DiffSpan[]>,
): string[] {
	const lineNumberWidth = getLineNumberWidth(entries);
	const separatorWidth = visibleWidth(SPLIT_SEPARATOR);
	const leftWidth = Math.max(MIN_SPLIT_COLUMN_WIDTH, Math.floor((width - separatorWidth) / 2));
	const rightWidth = Math.max(MIN_SPLIT_COLUMN_WIDTH, width - separatorWidth - leftWidth);
	const splitLineNumberWidth = Math.max(3, lineNumberWidth);
	const separator = theme.fg("dim", SPLIT_SEPARATOR);
	const output: string[] = [];
	for (const row of rows) {
		if (row.meta) {
			output.push(renderMetaEntry(row.meta, theme));
			continue;
		}
		const leftCell = renderSplitCell(row.left, "left", leftWidth, splitLineNumberWidth, theme, inlineHighlights);
		const rightCell = renderSplitCell(row.right, "right", rightWidth, splitLineNumberWidth, theme, inlineHighlights);
		output.push(`${leftCell}${separator}${rightCell}`);
	}
	return output;
}

function finishExpandedRows(visibleRows: string[], totalRowCount: number, width: number, theme: DiffTheme): string[] {
	const clamped = visibleRows.map((row) => clampLineToWidth(row, width));
	if (totalRowCount <= MAX_EXPANDED_DIFF_LINES) {
		return clamped;
	}
	const remaining = totalRowCount - clamped.length;
	const hint = theme.fg("warning", buildOmissionHintText(remaining, width));
	return [...clamped, clampLineToWidth(hint, width)];
}

function renderParsedDiff(parsed: ParsedDiff, width: number, theme: DiffTheme): string[] {
	const safeWidth = normalizeDiffWidth(width);
	const mode = resolveDiffPresentationMode(safeWidth);
	if (mode === "summary") {
		return [clampLineToWidth(theme.fg("toolOutput", buildDiffSummaryText(parsed.stats, safeWidth)), safeWidth)];
	}
	const splitRows = buildSplitRows(parsed.entries);
	const totalRowCount = mode === "split" ? splitRows.length : parsed.entries.length;
	const visibleCount = totalRowCount > MAX_EXPANDED_DIFF_LINES ? MAX_EXPANDED_DIFF_LINES - 1 : totalRowCount;
	let rows: string[];
	if (mode === "split") {
		const visibleRows = splitRows.slice(0, visibleCount);
		const inlineHighlights = buildInlineHighlightMap(visibleRows);
		rows = renderSplitRows(visibleRows, parsed.entries, theme, safeWidth, inlineHighlights);
	} else {
		const visibleEntries = parsed.entries.slice(0, visibleCount);
		const visibleEntrySet = new Set(visibleEntries);
		const visiblePairs = splitRows.filter(
			(row) => (row.left && visibleEntrySet.has(row.left)) || (row.right && visibleEntrySet.has(row.right)),
		);
		const inlineHighlights = buildInlineHighlightMap(visiblePairs);
		rows = mode === "compact"
			? renderCompactRows(visibleEntries, theme, inlineHighlights)
			: renderUnifiedRows(visibleEntries, theme, getLineNumberWidth(parsed.entries), inlineHighlights);
	}
	return finishExpandedRows(rows, totalRowCount, safeWidth, theme);
}

function parseRenderableDiff(diffText: unknown): ParsedDiff | null {
	if (typeof diffText !== "string" || !diffText.trim()) {
		return null;
	}
	try {
		const parsed = parseDiff(diffText);
		return parsed.entries.some((entry) => entry.kind === "line") ? parsed : null;
	} catch {
		return null;
	}
}

export function isRenderableDiff(diffText: unknown): diffText is string {
	return parseRenderableDiff(diffText) !== null;
}

export function createStructuredDiffComponent(diffText: string, theme: DiffTheme): Component {
	const parsed = parseRenderableDiff(diffText);
	let cachedWidth = -1;
	let cachedLines: string[] = [];
	return {
		render(width: number): string[] {
			const safeWidth = normalizeDiffWidth(width);
			if (safeWidth !== cachedWidth) {
				cachedWidth = safeWidth;
				cachedLines = parsed ? renderParsedDiff(parsed, safeWidth, theme) : [];
			}
			return cachedLines;
		},
		invalidate(): void {
			cachedWidth = -1;
		},
	};
}
