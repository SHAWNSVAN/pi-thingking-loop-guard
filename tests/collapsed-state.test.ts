import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { harness, row } from "./helpers.ts";

const root = mkdtempSync(join(homedir(), ".compact-transcript-collapsed-"));
const agentDir = join(root, "agent");
mkdirSync(agentDir, { recursive: true });
const fullDir = join(agentDir, "compact-transcript-full");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

after(() => {
	if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	rmSync(root, { recursive: true, force: true });
});

function clearFullDir() {
	rmSync(fullDir, { recursive: true, force: true });
}

function shorten(path: string): string {
	return path.startsWith(homedir()) ? `~${path.slice(homedir().length)}` : path;
}

function fullPath(toolId: string, suffix = ""): string {
	return join(fullDir, `test-session-${toolId}${suffix}.txt`);
}

test("long success and failure results cap previews and save the full text", async () => {
	clearFullDir();
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const successText = "界".repeat(800);
		const ok = await h.start("long-ok", "bash", { command: "ok" });
		await h.finish("long-ok", { content: [{ type: "text", text: successText }] });
		const okPreview = `${"界".repeat(499)}…`;
		assert.equal(
			row(ok, 4000),
			` ◆ $ ok {${okPreview} · 800 chars · ${shorten(fullPath("long-ok"))}}`,
			"success preview caps at 500 characters including the ellipsis",
		);
		assert.equal(readFileSync(fullPath("long-ok"), "utf8"), successText, "full success text is saved verbatim");

		await h.assistantText();
		const failureText = "界".repeat(3000);
		const failed = await h.start("long-fail", "bash", { command: "fail" });
		await h.finish("long-fail", {
			isError: true,
			content: [{ type: "text", text: failureText }],
		});
		const failPreview = `${"界".repeat(1999)}…`;
		assert.equal(
			row(failed, 5000),
			` ◆ $ fail {${failPreview} · error · 3k chars · ${shorten(fullPath("long-fail"))}}`,
			"failure preview caps at 2000 characters including the ellipsis",
		);
		assert.equal(readFileSync(fullPath("long-fail"), "utf8"), failureText, "full failure text is saved verbatim");

		await h.assistantText();
		const mediumFailure = "F".repeat(800);
		const medium = await h.start("mid-fail", "bash", { command: "mid" });
		await h.finish("mid-fail", {
			isError: true,
			content: [{ type: "text", text: mediumFailure }],
		});
		assert.equal(
			row(medium, 4000),
			` ◆ $ mid {${mediumFailure} · error · 800 chars}`,
			"failures expose up to 2000 characters without truncation",
		);
		assert.equal(existsSync(fullPath("mid-fail")), false, "untruncated failure writes no file");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("short results show status without a full-text file or volume noise", async () => {
	clearFullDir();
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const single = await h.start("short-single", "bash", { command: "pwd" });
		await h.finish("short-single", { content: [{ type: "text", text: "/home/me" }] });
		assert.equal(row(single), " ◆ $ pwd {/home/me}");
		assert.equal(existsSync(fullDir), false, "short single-line result writes nothing");

		await h.assistantText();
		const multi = await h.start("short-multi", "bash", { command: "ls" });
		await h.finish("short-multi", { content: [{ type: "text", text: "a\nb\n\nc\n" }] });
		assert.equal(row(multi), " ◆ $ ls {3 lines}");
		assert.equal(existsSync(fullDir), false, "short multi-line result writes nothing");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("a full-text write failure degrades silently without a path", async () => {
	clearFullDir();
	const blocker = join(tmpdir(), `compact-transcript-blocker-${process.pid}`);
	writeFileSync(blocker, "not a directory");
	process.env.PI_CODING_AGENT_DIR = blocker;
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const text = "X".repeat(800);
		const component = await h.start("blocked", "bash", { command: "blocked" });
		await h.finish("blocked", { content: [{ type: "text", text }] });
		assert.equal(
			row(component),
			` ◆ $ blocked {${"X".repeat(499)}… · 800 chars}`,
			"truncated preview still renders and no path appears",
		);
		assert.equal(row(component).includes("compact-transcript-full"), false);
	} finally {
		await h.emit("session_shutdown");
		process.env.PI_CODING_AGENT_DIR = agentDir;
		rmSync(blocker, { force: true });
	}
});

test("volumes show line and character counts and truncated multi-line text", async () => {
	clearFullDir();
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const multiline = await h.start("vol-multi", "bash", { command: "stats" });
		await h.finish("vol-multi", {
			content: [{ type: "text", text: `${"a".repeat(20)}\n${"b".repeat(20)}` }],
		});
		assert.equal(row(multiline), " ◆ $ stats {2 lines · 41 chars}");

		await h.assistantText();
		const twelveLines = Array.from({ length: 12 }, () => "x".repeat(100)).join("\n");
		const truncatedMulti = await h.start("vol-twelve", "bash", { command: "twelve" });
		await h.finish("vol-twelve", { content: [{ type: "text", text: twelveLines }] });
		const rendered = row(truncatedMulti);
		assert.match(rendered, /… · 12 lines · 1\.2k chars · ~/);
		assert.equal(readFileSync(fullPath("vol-twelve"), "utf8"), twelveLines);
	} finally {
		await h.emit("session_shutdown");
	}
});

test("ask_user_question previews questions instead of raw JSON and caps long text", async () => {
	clearFullDir();
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const single = await h.start("ask-single", "ask_user_question", {
			questions: [
				{
					header: "Auth",
					question: "Which   auth\nmethod?",
					options: [
						{ label: "A", description: "a" },
						{ label: "B", description: "b" },
					],
				},
			],
		});
		await h.finish("ask-single");
		const singleRow = row(single);
		assert.equal(singleRow, " ◆ ask_user_question [Auth] Which auth method? {ok}");
		assert.equal(singleRow.includes('"'), false, "no JSON leaks into the collapsed row");
		assert.equal(singleRow.includes("options"), false);

		await h.assistantText();
		const multi = await h.start("ask-multi", "ask_user_question", {
			questions: [
				{ header: "Scope", question: "First question?" },
				{ header: "Tests", question: "Second question?" },
			],
		});
		await h.finish("ask-multi");
		assert.equal(row(multi), " ◆ ask_user_question [Scope] First question? (2 questions) {ok}");

		await h.assistantText();
		const longQuestion = "Q".repeat(700);
		const long = await h.start("ask-long", "ask_user_question", {
			questions: [{ header: "Long", question: longQuestion }],
		});
		await h.finish("ask-long");
		const fullSummary = `ask_user_question [Long] ${longQuestion}`;
		const expectedPreview = `${Array.from(fullSummary).slice(0, 499).join("")}…`;
		const path = fullPath("ask-long", "-question");
		assert.equal(
			row(long),
			` ◆ ${expectedPreview} {ok · ${shorten(path)}}`,
			"long question preview caps at 500 characters and shows the full-text path",
		);
		assert.equal(readFileSync(path, "utf8"), `[Long] ${longQuestion}`, "full question is saved");
		assert.equal(row(long).includes(longQuestion), false, "the long question itself is truncated");
	} finally {
		await h.emit("session_shutdown");
	}
});

test("streaming partial updates defer the full-text file until the final result", async () => {
	clearFullDir();
	const h = harness();
	await h.startSession();
	await h.emit("agent_start");
	try {
		const fullText = Array.from(
			{ length: 120 },
			(_, index) => `line-${String(index).padStart(3, "0")} ${"x".repeat(60)}`,
		).join("\n");
		const component = await h.start("streaming", "bash", { command: "stream" });
		const chunks = 12;
		for (let chunk = 1; chunk <= chunks; chunk++) {
			const text = fullText.slice(0, Math.round((fullText.length * chunk) / chunks));
			const partialResult = { content: [{ type: "text", text }], details: {} };
			await h.emit("tool_execution_update", { toolCallId: "streaming", partialResult });
			component.updateResult({ ...partialResult, isError: false }, true);
			component.render(1000);
			const partialRow = row(component);
			assert.ok(partialRow.includes(text.slice(0, 20)), "partial row previews the cumulative text");
			assert.ok(partialRow.includes("running"), "partial row stays marked running");
			assert.equal(existsSync(fullPath("streaming")), false, "streaming updates do not write the full file");
		}
		await h.finish("streaming", { content: [{ type: "text", text: fullText }] });
		assert.equal(readFileSync(fullPath("streaming"), "utf8"), fullText, "final full file matches the input verbatim");
		assert.ok(row(component).includes(shorten(fullPath("streaming"))), "finished row links to the saved file");
	} finally {
		await h.emit("session_shutdown");
	}
});
