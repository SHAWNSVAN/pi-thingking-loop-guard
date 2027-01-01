import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const EXTENSION = pathToFileURL(fileURLToPath(new URL("../extensions/compact-transcript.ts", import.meta.url))).href;

const SETTINGS_VALID = '{\n  "theme": "dark",\n  "keep": "me"\n}\n';
const SETTINGS_MALFORMED = '{"theme":"dark", "keep":';
const PLUGIN_VALID = '{"enabled":false,"summaryStyle":"quote","custom":"keep"}';
const PLUGIN_MALFORMED = '{"enabled":false, "broken":';

type Notification = { message: string; level: string };
type Snapshot = { exists: boolean; base64?: string; utf8?: string };
type ChildResult = {
	scenario: string;
	confirmRequested: number;
	notifications: Notification[];
	unhandled: Array<{ name?: string; code?: string; message: string }>;
	settingsBefore: Snapshot;
	settingsAfter: Snapshot;
	pluginBefore: Snapshot;
	pluginAfter: Snapshot;
};

function snap(path: string): Snapshot {
	if (!fs.existsSync(path)) return { exists: false };
	const buf = fs.readFileSync(path);
	return { exists: true, base64: buf.toString("base64"), utf8: buf.toString("utf8") };
}

async function runChild() {
	const scenario = process.argv[3] ?? "";
	const dir = process.argv[4] ?? "";
	process.env.PI_CODING_AGENT_DIR = dir;
	const settingsPath = join(dir, "settings.json");
	const pluginPath = join(dir, "compact-transcript.json");
	const notifications: Notification[] = [];
	const unhandled: Array<{ phase?: string; name?: string; code?: string; message: string }> = [];
	process.on("unhandledRejection", (reason: any) => {
		unhandled.push({ name: reason?.name, code: reason?.code, message: String(reason?.message ?? reason) });
	});
	process.on("uncaughtException", (error: any) => {
		unhandled.push({ phase: "uncaughtException", name: error?.name, code: error?.code, message: String(error?.message ?? error) });
	});

	fs.writeFileSync(settingsPath, SETTINGS_VALID);
	if (scenario.startsWith("plugin_malformed")) fs.writeFileSync(pluginPath, PLUGIN_MALFORMED);
	if (scenario.startsWith("plugin_valid") || scenario.startsWith("plugin_write_failure")) {
		fs.writeFileSync(pluginPath, PLUGIN_VALID);
	}
	const settingsBefore = snap(settingsPath);
	const pluginBefore = snap(pluginPath);

	let resolveConfirm!: (accepted: boolean) => void;
	const confirmPromise = new Promise<boolean>((resolve) => {
		resolveConfirm = resolve;
	});
	let confirmRequested = 0;
	const ctx = {
		ui: {
			theme: { fg: (_color: string, text: string) => text, style: (text: string) => text, bold: (text: string) => text },
			setStatus() {},
			setWorkingMessage() {},
			notify(message: string, level: string) {
				notifications.push({ message, level });
			},
			confirm() {
				confirmRequested++;
				return confirmPromise;
			},
		},
		cwd: dir,
		mode: "tui",
		sessionManager: { getBranch: () => [], getSessionId: () => "config-write" },
		isProjectTrusted: () => false,
	};
	const handlers = new Map<string, Function>();
	const pi = {
		on(name: string, fn: Function) {
			handlers.set(name, fn);
		},
		registerCommand() {},
		registerEntryRenderer() {},
		appendEntry() {},
		sendUserMessage() {},
	};
	const mod = await import(`${EXTENSION}?t=${Date.now()}`);
	mod.default(pi);
	await handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	await new Promise((resolve) => setTimeout(resolve, 10));

	const chmodLater: Array<[string, number]> = [];
	if (confirmRequested > 0 && scenario === "settings_corrupt_before_accept") {
		fs.writeFileSync(settingsPath, SETTINGS_MALFORMED);
	}
	if (confirmRequested > 0 && scenario === "settings_write_failure_accept") {
		fs.chmodSync(settingsPath, 0o444);
		chmodLater.push([settingsPath, 0o644]);
	}
	if (confirmRequested > 0 && scenario === "plugin_write_failure_decline") {
		fs.chmodSync(pluginPath, 0o444);
		chmodLater.push([pluginPath, 0o644]);
	}
	if (confirmRequested > 0) {
		resolveConfirm(scenario === "settings_corrupt_before_accept" || scenario === "settings_write_failure_accept" || scenario === "settings_valid_accept");
	}
	await new Promise((resolve) => setTimeout(resolve, 80));
	for (const [path, mode] of chmodLater) fs.chmodSync(path, mode);

	const result: ChildResult = {
		scenario,
		confirmRequested,
		notifications,
		unhandled,
		settingsBefore,
		settingsAfter: snap(settingsPath),
		pluginBefore,
		pluginAfter: snap(pluginPath),
	};
	process.stdout.write(JSON.stringify(result));
	process.exit(0);
}

function runScenario(scenario: string): ChildResult {
	const dir = mkdtempSync(join(tmpdir(), "compact-config-write-"));
	const child = spawnSync(process.execPath, ["--experimental-strip-types", SELF, "--child", scenario, dir], {
		encoding: "utf8",
		maxBuffer: 10 * 1024 * 1024,
	});
	rmSync(dir, { recursive: true, force: true });
	assert.equal(child.status, 0, `child failed: ${child.stderr}`);
	return JSON.parse(child.stdout);
}

function warningMessages(result: ChildResult): string[] {
	return result.notifications.filter((item) => item.level === "warning").map((item) => item.message);
}

if (process.argv[2] === "--child") {
	await runChild();
} else {
	test("corrupt settings during the dialog stay untouched with a warning", () => {
		const result = runScenario("settings_corrupt_before_accept");
		assert.equal(result.confirmRequested, 1);
		assert.equal(result.settingsAfter.utf8, SETTINGS_MALFORMED, "malformed bytes are preserved verbatim");
		assert.equal(result.unhandled.length, 0, "no unhandled rejection");
		assert.ok(warningMessages(result).some((message) => message.includes("settings.json")), "warns about the unreadable settings file");
	});

	test("settings write failure is caught with a warning and keeps the original bytes", () => {
		const result = runScenario("settings_write_failure_accept");
		assert.equal(result.confirmRequested, 1);
		assert.equal(result.settingsAfter.base64, result.settingsBefore.base64, "original bytes stay intact");
		assert.equal(result.unhandled.length, 0, "EACCES does not become an unhandled rejection");
		assert.ok(warningMessages(result).some((message) => /could not be saved/.test(message)), "surfaces the save failure");
	});

	test("corrupt plugin config on decline stays untouched with a warning", () => {
		const result = runScenario("plugin_malformed_decline");
		assert.equal(result.confirmRequested, 1);
		assert.equal(result.pluginAfter.utf8, PLUGIN_MALFORMED, "malformed plugin bytes are preserved verbatim");
		assert.equal(result.unhandled.length, 0, "no unhandled rejection");
		assert.ok(
			warningMessages(result).some((message) => message.includes("compact-transcript.json")),
			"warns about the unreadable plugin config",
		);
	});

	test("plugin config write failure on decline is caught with a warning and keeps the original bytes", () => {
		const result = runScenario("plugin_write_failure_decline");
		assert.equal(result.confirmRequested, 1);
		assert.equal(result.pluginAfter.base64, result.pluginBefore.base64, "original bytes stay intact");
		assert.equal(result.unhandled.length, 0, "EACCES does not become an unhandled rejection");
		assert.ok(warningMessages(result).some((message) => /could not save/.test(message)), "surfaces the save failure");
	});

	test("valid settings still save the recommended keys while preserving the rest", () => {
		const result = runScenario("settings_valid_accept");
		assert.equal(result.confirmRequested, 1);
		assert.deepEqual(JSON.parse(result.settingsAfter.utf8 ?? ""), {
			theme: "dark",
			keep: "me",
			hideThinkingBlock: true,
			outputPad: 0,
		});
		assert.equal(result.unhandled.length, 0);
		assert.ok(result.notifications.some((item) => item.level === "info" && item.message.includes("settings applied")));
	});

	test("valid plugin config still records the dismissal while preserving its keys", () => {
		const result = runScenario("plugin_valid_decline");
		assert.equal(result.confirmRequested, 1);
		assert.deepEqual(JSON.parse(result.pluginAfter.utf8 ?? ""), {
			enabled: false,
			summaryStyle: "quote",
			custom: "keep",
			settingsNagDismissed: true,
		});
		assert.equal(result.unhandled.length, 0);
		assert.ok(result.notifications.some((item) => item.level === "info" && item.message.includes("tip dismissed")));
	});

	test("missing plugin config is created on decline", () => {
		const result = runScenario("plugin_missing_decline");
		assert.equal(result.confirmRequested, 1);
		assert.equal(result.pluginAfter.exists, true);
		assert.deepEqual(JSON.parse(result.pluginAfter.utf8 ?? ""), { settingsNagDismissed: true });
		assert.equal(result.unhandled.length, 0);
		assert.ok(result.notifications.some((item) => item.level === "info" && item.message.includes("tip dismissed")));
	});
}
