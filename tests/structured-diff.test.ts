import assert from "node:assert/strict";
import test from "node:test";
import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import {
	createStructuredDiffComponent,
	isRenderableDiff,
	parseDiff,
	resolveDiffPresentationMode,
} from "../extensions/structured-diff.ts";
import { harness } from "./helpers.ts";

const INVERSE_START = "\x1b[7m";
const INVERSE_END = "\x1b[27m";
const tagDiffTheme = {
	fg: (_color: string, text: string) => `\x1b[36m${text}\x1b[39m`,
	inverse: (text: string) => `${INVERSE_START}${text}${INVERSE_END}`,
};

const sampleDiff = [
	"@@ -1,3 +1,3 @@",
	"- 1 const value = 1;",
	"+ 1 const value = 2;",
	"  2 keep this line",
	"  3 tail line",
].join("\n");

function plain(lines: string[]): string[] {
	return lines.map((line) => stripTerminalSequences(line));
}

function renderDiff(diffText: string, width: number, theme: typeof tagDiffTheme): string[] {
	return createStructuredDiffComponent(diffText, theme).render(width);
}

function assertLinesFit(lines: string[], width: number) {
	for (const line of lines) {
		assert.ok(visibleWidth(line) <= width, `line exceeds width ${width}: ${JSON.stringify(line)}`);
	}
}

test("width bands select split, unified, compact, and summary layouts", () => {
	assert.equal(resolveDiffPresentationMode(140), "split");
	assert.equal(resolveDiffPresentationMode(120), "split");
	assert.equal(resolveDiffPresentationMode(119), "unified");
	assert.equal(resolveDiffPresentationMode(60), "unified");
	assert.equal(resolveDiffPresentationMode(18), "unified");
	assert.equal(resolveDiffPresentationMode(17), "compact");
	assert.equal(resolveDiffPresentationMode(12), "compact");
	assert.equal(resolveDiffPresentationMode(8), "compact");
	assert.equal(resolveDiffPresentationMode(7), "summary");
	assert.equal(resolveDiffPresentationMode(4), "summary");

	const split = renderDiff(sampleDiff, 140, tagDiffTheme);
	assert.ok(split.length > 0);
	assertLinesFit(split, 140);
	const splitPlain = split.map((line) => stripTerminalSequences(line));
	assert.ok(
		splitPlain.some((line) => line.includes("const value = 1;") && line.includes("│") && line.includes("const value = 2;")),
		"width 140 is split old left, new right",
	);
	const splitLine = splitPlain.find((line) => line.includes("const value = 1;"))!;
	const separator = splitLine.indexOf("│");
	assert.ok(splitLine.indexOf("const value = 1;") < separator, "old content is on the left");
	assert.ok(splitLine.indexOf("const value = 2;") > separator, "new content is on the right");
	assert.match(splitLine.slice(0, separator), /-\s+1\s+const value = 1;/);
	assert.match(splitLine.slice(separator), /\+\s+1\s+const value = 2;/);

	const unified = renderDiff(sampleDiff, 60, tagDiffTheme);
	assert.ok(unified.length > 0);
	assertLinesFit(unified, 60);
	const unifiedPlain = unified.map((line) => stripTerminalSequences(line));
	assert.ok(unifiedPlain.some((line) => line.includes("-") && line.includes("const value = 1;")));
	assert.ok(unifiedPlain.some((line) => line.includes("+") && line.includes("const value = 2;")));
	assert.ok(unifiedPlain.every((line) => !line.includes("│")), "width 60 is unified");

	const compact = renderDiff(sampleDiff, 12, tagDiffTheme);
	assert.ok(compact.length > 0);
	assertLinesFit(compact, 12);
	const compactPlain = compact.map((line) => stripTerminalSequences(line));
	assert.ok(compactPlain.every((line) => !line.includes("│")));
	assert.ok(compactPlain.some((line) => line.includes("+")) && compactPlain.some((line) => line.includes("-")));

	const summary = renderDiff(sampleDiff, 4, tagDiffTheme);
	assert.equal(summary.length, 1);
	assertLinesFit(summary, 4);
	assert.equal(stripTerminalSequences(summary[0]), "diff");
});

test("unified and split lines keep Pi line numbers", () => {
	const parsed = parseDiff(sampleDiff);
	const lineEntries = parsed.entries.filter((entry) => entry.kind === "line");
	assert.deepEqual(
		lineEntries.map((entry) => [entry.lineKind, entry.oldLineNumber, entry.newLineNumber]),
		[
			["remove", 1, null],
			["add", null, 1],
			["context", 2, 2],
			["context", 3, 3],
		],
	);

	const unified = renderDiff(sampleDiff, 60, tagDiffTheme).map((line) => stripTerminalSequences(line));
	assert.ok(unified.some((line) => /^-\s*1 const value = 1;$/.test(line)), "removed line shows its old number");
	assert.ok(unified.some((line) => /^\+\s*1 const value = 2;$/.test(line)), "added line shows its new number");
	assert.ok(unified.some((line) => /^\s*2 keep this line$/.test(line)), "context line shows its number");

	const legacy = "  7 zeta\n- 8 old\n+ 8 new\n  9 omega";
	const legacyUnified = renderDiff(legacy, 60, tagDiffTheme).map((line) => stripTerminalSequences(line));
	assert.ok(legacyUnified.some((line) => /^\s*7 zeta$/.test(line)));
	assert.ok(legacyUnified.some((line) => /^\s*9 omega$/.test(line)));
});

test("changed tokens get word-level emphasis while unchanged tokens stay plain", () => {
	const unified = renderDiff(sampleDiff, 60, tagDiffTheme);
	const findRaw = (lines: string[], needle: string) => {
		const index = lines.findIndex((line) => stripTerminalSequences(line).includes(needle));
		return lines[index]!;
	};
	const removed = findRaw(unified, "const value = 1;");
	const added = findRaw(unified, "const value = 2;");
	const context = findRaw(unified, "keep this line");
	assert.ok(removed.includes(`${INVERSE_START}1${INVERSE_END}`));
	assert.ok(added.includes(`${INVERSE_START}2${INVERSE_END}`));
	assert.ok(!context.includes(INVERSE_START));

	const split = renderDiff(sampleDiff, 140, tagDiffTheme);
	const splitRow = findRaw(split, "const value = 1;");
	assert.ok(splitRow.includes(`${INVERSE_START}1${INVERSE_END}`));
	assert.ok(splitRow.includes(`${INVERSE_START}2${INVERSE_END}`));
});

test("overlong lines clamp to the requested width", () => {
	const longDiff = `- 1 ${"left ".repeat(40)}\n+ 1 ${"right ".repeat(40)}`;
	const width = 40;
	const rendered = renderDiff(longDiff, width, tagDiffTheme);
	assert.ok(rendered.length > 0);
	assertLinesFit(rendered, width);
	assert.ok(rendered.every((line) => visibleWidth(line) <= width));

	const splitRendered = renderDiff(longDiff, 140, tagDiffTheme);
	assertLinesFit(splitRendered, 140);
});

test("expanded diff caps output at 30 lines with a visible omission hint", () => {
	const manyLines = [
		"@@ -1,40 +1,40 @@",
		...Array.from({ length: 40 }, (_, index) => `+ ${index + 1} added line ${index + 1}`),
	].join("\n");
	const rendered = renderDiff(manyLines, 60, tagDiffTheme);
	assert.ok(rendered.length <= 30, `expected at most 30 lines, got ${rendered.length}`);
	assert.ok(rendered.length === 30, "large diffs fill the cap");
	const hint = stripTerminalSequences(rendered[rendered.length - 1] ?? "");
	assert.match(hint, /…/);
	const renderedText = rendered.map((line) => stripTerminalSequences(line)).join("\n");
	assert.match(renderedText, /more diff line|more line|\+\d+/, "omission hint states hidden lines remain");
	assert.doesNotMatch(renderedText, /added line 35/);

	const short = renderDiff(sampleDiff, 60, tagDiffTheme);
	assert.ok(short.every((line) => !stripTerminalSequences(line).includes("more diff line")));
});

test("large diffs limit visible rows before computing inline highlights", () => {
	const pairs = 400;
	const lineLength = 690;
	const denseLine = (index: number, variant: number) => {
		const unit = `a${(index + variant) % 97}.b(c,d);`;
		return unit.repeat(Math.ceil(lineLength / unit.length)).slice(0, lineLength);
	};
	const lines = [`@@ -1,${pairs} +1,${pairs} @@`];
	for (let index = 0; index < pairs; index++) {
		lines.push(`- ${denseLine(index, 0)}`, `+ ${denseLine(index, 1)}`);
	}
	const started = performance.now();
	const rendered = renderDiff(lines.join("\n"), 140, tagDiffTheme);
	const elapsedMs = performance.now() - started;
	assert.equal(rendered.length, 30, "large diffs show 29 rows plus the omission hint");
	assertLinesFit(rendered, 140);
	const visible = plain(rendered);
	assert.match(visible[0] ?? "", /^@@/);
	assert.match(visible[29] ?? "", /… \(372 more diff lines\)/);
	assert.ok(rendered.slice(1, 29).some((line) => line.includes(INVERSE_START)), "visible rows keep inline emphasis");
	assert.ok(elapsedMs < 500, `capped large diff rendered in ${elapsedMs.toFixed(1)}ms`);
});

test("missing, empty, and malformed diffs are not renderable", () => {
	assert.equal(isRenderableDiff(undefined), false);
	assert.equal(isRenderableDiff(null), false);
	assert.equal(isRenderableDiff(""), false);
	assert.equal(isRenderableDiff("   \n"), false);
	assert.equal(isRenderableDiff("not a diff at all"), false);
	assert.equal(isRenderableDiff("@@ -1 +1 @@"), false);
	assert.equal(isRenderableDiff(sampleDiff), true);

	assert.deepEqual(renderDiff("", 60, tagDiffTheme), []);
	assert.deepEqual(renderDiff("not a diff at all", 60, tagDiffTheme), []);
	assert.deepEqual(renderDiff("@@ -1 +1 @@", 60, tagDiffTheme), []);
});

function seamHarness() {
	const h = harness();
	const tui = { requestRender() {} } as unknown as TUI;
	const nativeCalls: Array<{ result: any; options: any; context: any }> = [];
	const makeDefinition = () => {
		const renderResult = (result: any, options: any, _theme: any, context: any) => {
			nativeCalls.push({ result, options, context });
			return new Text(`NATIVE ${options.expanded ? "expanded" : "collapsed"} ${result.details?.diff ? "has-diff" : "no-diff"} ${result.isError ? "error" : "ok"}`, 0, 0);
		};
		return {
			renderCall: () => new Text("edit call", 0, 0),
			renderResult,
		};
	};
	return { h, tui, nativeCalls, makeDefinition };
}

async function seamTool(
	h: ReturnType<typeof harness>,
	tui: TUI,
	id: string,
	name: string,
	args: object,
	definition: object | undefined,
	result: Record<string, unknown>,
	expanded: boolean,
) {
	await h.emit("tool_execution_start", { toolCallId: id, toolName: name, args });
	const component = new ToolExecutionComponent(name, id, args, {}, definition as any, tui, process.cwd());
	const full = { content: [{ type: "text", text: "ok" }], isError: false, ...result };
	await h.emit("tool_execution_end", { toolCallId: id, result: full, isError: full.isError });
	component.updateResult(full, false);
	if (expanded) component.setExpanded(true);
	return component;
}

test("expanded edit with a valid diff uses the structured renderer and restores the definition", async () => {
	const { h, tui, nativeCalls, makeDefinition } = seamHarness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const definition = makeDefinition();
		const originalRenderResult = definition.renderResult;
		const component = await seamTool(
			h,
			tui,
			"edit-valid",
			"edit",
			{ path: "file.ts", edits: [{ oldText: "a", newText: "b" }] },
			definition,
			{ details: { diff: sampleDiff } },
			true,
		);
		assert.equal(component.toolDefinition, definition, "instance definition is restored after updateDisplay");
		assert.equal(definition.renderResult, originalRenderResult, "shared definition is never mutated");

		const rendered = plain(component.render(140));
		const text = rendered.join("\n");
		assert.equal(nativeCalls.length, 0, "native renderResult is not used for a valid expanded edit diff");
		assert.match(text, /const value = 1;/);
		assert.match(text, /const value = 2;/);
		assert.match(text, /│/);

		component.updateResult({ content: [{ type: "text", text: "ok" }], isError: false, details: { diff: sampleDiff } }, false);
		assert.equal(component.toolDefinition, definition);
		const again = plain(component.render(140)).join("\n");
		assert.equal(again.split("const value = 1;").length - 1, 1, "repeated updateDisplay does not duplicate decoration");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("missing, empty, malformed, and error edit results delegate to native renderResult verbatim", async () => {
	const { h, tui, nativeCalls, makeDefinition } = seamHarness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const cases: Array<[string, Record<string, unknown>]> = [
			["missing", {}],
			["empty", { details: { diff: "" } }],
			["malformed", { details: { diff: "not a diff at all" } }],
			["error", { isError: true, details: { diff: sampleDiff } }],
		];
		for (const [label, result] of cases) {
			const callsBefore = nativeCalls.length;
			const component = await seamTool(
				h,
				tui,
				`edit-${label}`,
				"edit",
				{ path: "file.ts" },
				makeDefinition(),
				result,
				true,
			);
			const text = plain(component.render(140)).join("\n");
			assert.ok(nativeCalls.length > callsBefore, `${label}: native renderResult was called`);
			assert.match(text, /NATIVE expanded/, `${label}: native output is shown verbatim`);
			assert.doesNotMatch(text, /const value = 1;/, `${label}: no structured diff is fabricated`);
		}
	} finally {
		await h.emit("session_shutdown");
	}
});

test("write and other tools keep native expanded rendering even with an injected diff", async () => {
	const { h, tui, nativeCalls, makeDefinition } = seamHarness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		for (const name of ["write", "bash"]) {
			const callsBefore = nativeCalls.length;
			const component = await seamTool(
				h,
				tui,
				`delegated-${name}`,
				name,
				{ path: "file.ts" },
				makeDefinition(),
				{ details: { diff: sampleDiff } },
				true,
			);
			const text = plain(component.render(140)).join("\n");
			assert.ok(nativeCalls.length > callsBefore, `${name}: native renderResult was called`);
			assert.match(text, /NATIVE expanded/, `${name}: expanded output stays native`);
			assert.doesNotMatch(text, /const value = 1;/, `${name}: no structured diff`);
		}
	} finally {
		await h.emit("session_shutdown");
	}
});

test("collapsed edit rows stay one compact line and never invoke the structured diff", async () => {
	const { h, tui, nativeCalls, makeDefinition } = seamHarness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const h2 = h;
		await h2.emit("tool_execution_start", { toolCallId: "edit-collapsed", toolName: "edit", args: { path: "file.ts" } });
		const component = new ToolExecutionComponent("edit", "edit-collapsed", { path: "file.ts" }, {}, makeDefinition() as any, tui, process.cwd());
		const full = { content: [{ type: "text", text: "ok" }], isError: false, details: { diff: sampleDiff } };
		await h2.emit("tool_execution_end", { toolCallId: "edit-collapsed", result: full, isError: false });
		component.updateResult(full, false);
		const rendered = plain(component.render(1000));
		assert.equal(rendered.length, 1, "collapsed row is a single line");
		assert.match(rendered[0]!, /edit file\.ts/);
		assert.doesNotMatch(rendered[0]!, /const value = 1;|const value = 2;/);
		assert.equal(nativeCalls.length, 0);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("expanded edit without a renderResult renderer keeps native fallback behavior", async () => {
	const { h, tui } = seamHarness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const definition = { renderCall: () => new Text("edit call", 0, 0) };
		const component = await seamTool(
			h,
			tui,
			"edit-no-renderer",
			"edit",
			{ path: "file.ts" },
			definition,
			{ content: [{ type: "text", text: "fallback line" }], details: { diff: sampleDiff } },
			true,
		);
		const text = plain(component.render(140)).join("\n");
		assert.match(text, /fallback line/);
		assert.doesNotMatch(text, /const value = 1;/);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("reloading the extension restores the original renderer without duplicate decoration", async () => {
	const proto = ToolExecutionComponent.prototype as any;
	const patchRecord = () => proto[Symbol.for("pi-compact-transcript.tool-patch")];
	const first = seamHarness();
	const nativeUpdateDisplay = patchRecord()?.originalUpdateDisplay;
	assert.equal(typeof nativeUpdateDisplay, "function");
	assert.notEqual(nativeUpdateDisplay.name, "patchedUpdateDisplay", "stored updateDisplay is Pi's own");

	const second = seamHarness();
	await second.h.startSession();
	await second.h.emit("agent_start");
	try {
		assert.equal(patchRecord().originalUpdateDisplay, nativeUpdateDisplay, "reload keeps Pi's original updateDisplay");
		const definition = second.makeDefinition();
		const originalRenderResult = definition.renderResult;
		const component = await seamTool(
			second.h,
			second.tui,
			"edit-reload",
			"edit",
			{ path: "file.ts" },
			definition,
			{ details: { diff: sampleDiff } },
			true,
		);
		const text = plain(component.render(140)).join("\n");
		assert.equal(second.nativeCalls.length, 0);
		assert.equal(definition.renderResult, originalRenderResult, "definition is not decorated permanently");
		assert.equal(component.toolDefinition, definition, "instance definition points at the original definition");
		assert.equal(text.split("const value = 1;").length - 1, 1, "diff renders exactly once after reload");
	} finally {
		await second.h.emit("session_shutdown");
		await first.h.emit("session_shutdown");
	}
});
