import assert from "node:assert/strict";
import test from "node:test";
import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { harness, lines, stripTags, tagTheme } from "./helpers.ts";

const toolCall = { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } };

function message(...content: object[]) {
	return { role: "assistant", content } as any;
}

function nonEmpty(component: { render(width: number): string[] }, width = 1000): string[] {
	return lines(component, width).map((line) => line.trim()).filter(Boolean);
}

function assistantStream(h: ReturnType<typeof harness>, initialContent: object[] = []) {
	const initial = message(...initialContent);
	const component = new AssistantMessageComponent(undefined, true);
	component.updateContent(initial, true);
	return { component, initial };
}

async function updateThinking(
	h: ReturnType<typeof harness>,
	component: AssistantMessageComponent,
	thinking: string,
	type = "thinking_delta",
) {
	const msg = message({ type: "thinking", thinking });
	await h.emit("message_update", {
		assistantMessageEvent: { type, contentIndex: 0 },
		message: msg,
	});
	component.updateContent(msg, true);
	return msg;
}

test("adjacent historical thinking blocks merge and short history carries a thinking marker", async () => {
	const h = harness({ theme: tagTheme });
	await h.startSession();
	const component = new AssistantMessageComponent(
		message(
			{ type: "thinking", thinking: "First secret\n\nsecond line" },
			{ type: "thinking", thinking: "Another block\nfourth line" },
			{ type: "text", text: "Visible answer." },
		),
		true,
	);
	const rendered = nonEmpty(component).map(stripTags);
	assert.deepEqual(rendered, ["↳ thought · 4 lines", "Visible answer."]);
	const tagged = lines(component).join("\n");
	assert.match(tagged, /<#262626><b>↳ thought · 4 lines<\/b><\/#262626>/);
	assert.doesNotMatch(tagged, /<muted>|<dim>/, "thought label uses its real color, not muted dim styling");
	assert.doesNotMatch(tagged, /<u>/, "thought label is not underlined");
	assert.doesNotMatch(tagged, /0s/, "history without timing data must not fabricate 0s");
	assert.doesNotMatch(tagged, /First secret/);

	const smallMerged = new AssistantMessageComponent(
		message(
			{ type: "thinking", thinking: "First small" },
			{ type: "thinking", thinking: "Second small\nThird small" },
			{ type: "text", text: "Answer." },
		),
		true,
	);
	assert.deepEqual(nonEmpty(smallMerged).map(stripTags), [
		"↳ thinking",
		"First small",
		"Second small",
		"Third small",
		"Answer.",
	]);
	const shortTagged = lines(smallMerged).join("\n");
	assert.match(shortTagged, /<#262626><b>↳ thinking<\/b><\/#262626>/);
	assert.doesNotMatch(shortTagged, /<muted>|<dim>/, "short thinking label uses its real color, not muted dim styling");
	assert.match(shortTagged, /<thinkingText>First small<\/thinkingText>/);
	assert.doesNotMatch(shortTagged, /<u>/, "thinking marker is not underlined");

	const mergedWithGap = new AssistantMessageComponent(
		message(
			{ type: "thinking", thinking: "A1\nA2" },
			{ type: "text", text: "   " },
			{ type: "thinking", thinking: "Short middle" },
			{ type: "text", text: "" },
			{ type: "thinking", thinking: "B1\nB2" },
		),
		true,
	);
	assert.deepEqual(nonEmpty(mergedWithGap).map(stripTags), ["↳ thought · 5 lines"]);
	assert.doesNotMatch(lines(mergedWithGap).join("\n"), /0s/);

	const separated = new AssistantMessageComponent(
		message(
			{ type: "thinking", thinking: "One\ntwo" },
			{ type: "thinking", thinking: "Three\nfour" },
		),
		true,
	);
	assert.deepEqual(nonEmpty(separated).map(stripTags), ["↳ thought · 4 lines"]);

	const thinkingPlusTool = new AssistantMessageComponent(
		message({ type: "thinking", thinking: "Plan\nnext\nstep" }, toolCall),
		true,
	);
	assert.deepEqual(nonEmpty(thinkingPlusTool).map(stripTags), ["↳ thinking", "Plan", "next", "step"]);

	const thinkingOnly = new AssistantMessageComponent(
		message({ type: "thinking", thinking: "Only thought" }),
		true,
	);
	assert.deepEqual(nonEmpty(thinkingOnly).map(stripTags), ["↳ thinking", "Only thought"]);
});

test("visible text between thinking blocks keeps history folds separate", async () => {
	const h = harness();
	await h.startSession();
	const component = new AssistantMessageComponent(
		message(
			{ type: "thinking", thinking: "A1\nA2\nA3\nA4" },
			{ type: "text", text: "Break." },
			{ type: "thinking", thinking: "B1\nB2\nB3\nB4" },
		),
		true,
	);
	assert.deepEqual(nonEmpty(component), ["↳ thought · 4 lines", "Break.", "↳ thought · 4 lines"]);
});

test("session resume and restored history render historical placeholders", async () => {
	const h = harness();
	await h.startSession("resume");
	try {
		const restored = new AssistantMessageComponent(
			message({ type: "thinking", thinking: "Stored\nthinking\ntrace" }, { type: "text", text: "Restored answer." }),
			true,
		);
		assert.deepEqual(nonEmpty(restored), ["↳ thinking", "Stored", "thinking", "trace", "Restored answer."]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("current thinking shows up to six lines and updates as it streams", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		const short = ["Line one", "Line two", "Line three", "Line four"].join("\n");
		await updateThinking(h, component, short);
		assert.deepEqual(nonEmpty(component), ["Line one", "Line two", "Line three", "Line four"]);

		const grown = ["Line one", "Line two", "Line three", "Line four", "Line five", "Line six"].join("\n");
		await updateThinking(h, component, grown);
		assert.deepEqual(nonEmpty(component), [
			"Line one",
			"Line two",
			"Line three",
			"Line four",
			"Line five",
			"Line six",
		]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("current thinking over six lines shows head three, total, and tail three", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		const many = Array.from({ length: 9 }, (_, index) => `Thought ${index + 1}`).join("\n");
		await updateThinking(h, component, many);
		const rendered = nonEmpty(component);
		assert.deepEqual(rendered, [
			"Thought 1",
			"Thought 2",
			"Thought 3",
			"… 9 lines total",
			"Thought 7",
			"Thought 8",
			"Thought 9",
		]);
		assert.equal(rendered.filter((line) => line === "Thought 1").length, 1, "no duplicated lines");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("adjacent thinking blocks without tool calls merge into one live head/tail entry", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		const msg = message(
			{ type: "thinking", thinking: "A1\nA2\nA3\nA4" },
			{ type: "text", text: "  " },
			{ type: "thinking", thinking: "Middle short" },
			{ type: "text", text: "" },
			{ type: "thinking", thinking: "C1\nC2\nC3\nC4\nC5" },
		);
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 4 },
			message: msg,
		});
		component.updateContent(msg, true);
		const rendered = nonEmpty(component);
		assert.deepEqual(rendered, ["A1", "A2", "A3", "… 10 lines total", "C3", "C4", "C5"]);
		assert.doesNotMatch(rendered.join("\n"), /Middle short/);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("thinking_end keeps the current head and tail visible", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		const thinking = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"].join("\n");
		const msg = await updateThinking(h, component, thinking, "thinking_end");
		assert.deepEqual(nonEmpty(component), [
			"Alpha",
			"Beta",
			"Gamma",
			"… 8 lines total",
			"Zeta",
			"Eta",
			"Theta",
		]);
		assert.doesNotMatch(nonEmpty(component).join("\n"), /↳ thought/);
		assert.equal(nonEmpty(component).at(-1), "Theta");
		void msg;
	} finally {
		await h.emit("session_shutdown");
	}
});

test("visible text starts the boundary that collapses current thinking to history", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		await updateThinking(h, component, "Hidden reasoning\nmore reasoning");
		const answer = message(
			{ type: "thinking", thinking: "Hidden reasoning\nmore reasoning" },
			{ type: "text", text: "Answer body." },
		);
		await h.emit("message_update", {
			assistantMessageEvent: { type: "text_delta", delta: "Answer body." },
			message: answer,
		});
		component.updateContent(answer, true);
		assert.deepEqual(nonEmpty(component), ["↳ thinking", "Hidden reasoning", "more reasoning", "Answer body."]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("a new thinking block converts the previous current block to history", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		const first = "Old thought one\nOld thought two";
		const msg = message({ type: "thinking", thinking: first });
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
			message: msg,
		});
		component.updateContent(msg, true);

		const withNext = message(
			{ type: "thinking", thinking: first },
			{ type: "thinking", thinking: "New current thought" },
		);
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_start", contentIndex: 1 },
			message: withNext,
		});
		component.updateContent(withNext, true);
		assert.deepEqual(nonEmpty(component), ["Old thought one", "Old thought two", "New current thought"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("a tool call start converts current thinking to history without a tool anchor", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		const thought = "Working through options\nsecond line";
		await updateThinking(h, component, thought);
		const withTool = message({ type: "thinking", thinking: thought }, toolCall);
		await h.emit("message_update", {
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 1 },
			message: withTool,
		});
		component.updateContent(withTool, true);
		assert.deepEqual(nonEmpty(component), ["↳ thinking", "Working through options", "second line"]);

		const second = assistantStream(h);
		await updateThinking(h, second.component, thought);
		await h.emit("tool_execution_start", { toolCallId: "tool-1", toolName: "bash", args: { command: "ls" } });
		assert.deepEqual(nonEmpty(second.component), ["↳ thinking", "Working through options", "second line"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("new assistant or user messages and agent_end convert current thinking to history", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const newMessage = assistantStream(h);
		await updateThinking(h, newMessage.component, "Current before user message");
		await h.emit("message_start", { message: { role: "user", content: [{ type: "text", text: "Next" }] } });
		assert.deepEqual(nonEmpty(newMessage.component), ["↳ thinking", "Current before user message"]);

		const nextAssistant = assistantStream(h);
		await updateThinking(h, nextAssistant.component, "Current before next assistant");
		await h.emit("message_start", { message: message() });
		assert.deepEqual(nonEmpty(nextAssistant.component), ["↳ thinking", "Current before next assistant"]);

		const endRun = assistantStream(h);
		await updateThinking(h, endRun.component, "Current before agent end");
		await h.emit("agent_end", { messages: [] });
		assert.deepEqual(nonEmpty(endRun.component), ["↳ thinking", "Current before agent end"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("session_start converts a live current segment to history", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		await updateThinking(h, component, "Live\nthinking");
		await h.emit("session_start", { reason: "resume" });
		assert.deepEqual(nonEmpty(component), ["↳ thinking", "Live", "thinking"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("narrow widths render head, tail, and total without overflowing", async () => {
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const { component } = assistantStream(h);
		const linesInThought = Array.from({ length: 8 }, (_, index) => {
			const label = index === 0 ? "HEAD_FIRST" : index === 7 ? "TAIL_LAST" : `MIDDLE_${index + 1}`;
			return `${label} ${"界".repeat(120)}`;
		});
		const msg = message({ type: "thinking", thinking: linesInThought.join("\n") });
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
			message: msg,
		});
		component.updateContent(msg, true);
		for (const width of [60, 80]) {
			const rendered = lines(component, width);
			assert.ok(rendered.every((line) => visibleWidth(line) <= width), `all lines fit ${width}`);
			const text = rendered.map((line) => line.trim()).join("\n");
			assert.match(text, /HEAD_FIRST/);
			assert.match(text, /TAIL_LAST/);
			assert.match(text, /… 8 lines total/);
		}
	} finally {
		await h.emit("session_shutdown");
	}
});

test("assistant blocks keep one blank line between them and outputPad indentation", async () => {
	const h = harness({ theme: tagTheme });
	await h.startSession();
	try {
		const component = new AssistantMessageComponent(
			message(
				{ type: "thinking", thinking: "one\ntwo\nthree\nfour" },
				{ type: "text", text: "Conclusion." },
			),
			true,
		);
		const rendered = lines(component, 80);
		assert.equal(rendered[0], "", "blank line before the first visible block");
		const thoughtIndex = rendered.findIndex((line) => stripTags(line).includes("↳ thought · 4 lines"));
		assert.ok(thoughtIndex > 0, "thought placeholder is visible");
		assert.ok(rendered[thoughtIndex].startsWith(" <#262626><b>"), "thought line is indented and bold in #262626");
		assert.equal(rendered[thoughtIndex + 1], "", "one blank line between assistant blocks");
		const textIndex = rendered.findIndex((line) => stripTags(line).includes("Conclusion."));
		assert.ok(textIndex > thoughtIndex + 1, "answer follows the separator");
		assert.ok(rendered[textIndex].startsWith(" "), "assistant text keeps outputPad indentation");
		assert.doesNotMatch(rendered.join("\n"), /<u>/);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("live thinking records its duration for the collapsed line", async () => {
	const h = harness({ theme: tagTheme });
	await h.startSession();
	await h.emit("agent_start");
	const originalNow = Date.now;
	let now = 10_000;
	Date.now = () => now;
	try {
		const { component } = assistantStream(h);
		const startMsg = message({ type: "thinking", thinking: "" });
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
			message: startMsg,
		});
		component.updateContent(startMsg, true);
		now = 13_000;
		const endMsg = message({ type: "thinking", thinking: "one\ntwo\nthree\nfour" });
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
			message: endMsg,
		});
		component.updateContent(endMsg, true);
		const finalMsg = message(
			{ type: "thinking", thinking: "one\ntwo\nthree\nfour" },
			{ type: "text", text: "Conclusion." },
		);
		await h.emit("message_update", {
			assistantMessageEvent: { type: "text_delta", delta: "Conclusion." },
			message: finalMsg,
		});
		component.updateContent(finalMsg, true);
		assert.equal(nonEmpty(component).map(stripTags)[0], "↳ thought · 3s · 4 lines");
	} finally {
		Date.now = originalNow;
		await h.emit("session_shutdown");
	}
});

test("clicking a thought placeholder expands and collapses it", async () => {
	const h = harness();
	await h.startSession();
	try {
		const component = new AssistantMessageComponent(
			message(
				{ type: "thinking", thinking: "one\ntwo\nthree\nfour" },
				{ type: "text", text: "Conclusion." },
			),
			true,
		);
		const findRegion = () =>
			(Reflect.get(component, "contentContainer") as { children: any[] }).children.find(
				(child) => child.constructor?.name === "MouseRegion",
			);
		const click = (region: any) =>
			region.handleMouse({ type: "click", button: "left", row: 0, col: 0 });
		click(findRegion());
		const expanded = nonEmpty(component).join("\n");
		assert.match(expanded, /one/);
		assert.match(expanded, /four/);
		assert.doesNotMatch(expanded, /↳ thought/);
		click(findRegion());
		const collapsed = nonEmpty(component).join("\n");
		assert.match(collapsed, /↳ thought · 4 lines/);
		assert.doesNotMatch(collapsed, /three/);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("clicking a short thinking block keeps its thinking marker", async () => {
	const h = harness();
	await h.startSession();
	try {
		const component = new AssistantMessageComponent(
			message({ type: "thinking", thinking: "Short one\nShort two" }),
			true,
		);
		const findRegion = () =>
			(Reflect.get(component, "contentContainer") as { children: any[] }).children.find(
				(child) => child.constructor?.name === "MouseRegion",
			);
		const click = (region: any) =>
			region.handleMouse({ type: "click", button: "left", row: 0, col: 0 });
		assert.deepEqual(nonEmpty(component), ["↳ thinking", "Short one", "Short two"]);
		click(findRegion());
		assert.deepEqual(nonEmpty(component), ["↳ thinking", "Short one", "Short two"]);
		click(findRegion());
		assert.deepEqual(nonEmpty(component), ["↳ thinking", "Short one", "Short two"]);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("hideThinkingBlock false and extension off keep native thinking rendering", async () => {
	const h = harness();
	await h.startSession();
	try {
		const shown = new AssistantMessageComponent(
			message(
				{ type: "thinking", thinking: "Visible thought body\nsecond thought line" },
				{ type: "text", text: "Answer." },
			),
			false,
		);
		const shownText = nonEmpty(shown).join("\n");
		assert.match(shownText, /Visible thought body/);
		assert.doesNotMatch(shownText, /↳ thought/);

		await h.command("off");
		const off = new AssistantMessageComponent(
			message({ type: "thinking", thinking: "Native hidden thought" }, { type: "text", text: "Answer." }),
			true,
		);
		const offText = nonEmpty(off).join("\n");
		assert.match(offText, /Thinking/);
		assert.doesNotMatch(offText, /↳ thought/);
		assert.doesNotMatch(offText, /Native hidden thought/);
	} finally {
		await h.command("on");
		await h.emit("session_shutdown");
	}
});
