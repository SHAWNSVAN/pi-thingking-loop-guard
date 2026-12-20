#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LOG_FILENAME = "compact-transcript-silence.jsonl";

export function resolveSilenceLogPath(arg, env = process.env) {
	if (arg) return arg;
	const agentDir = env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	return join(agentDir, LOG_FILENAME);
}

export function summarizeSilenceJsonl(text) {
	let reminders = 0;
	let failures = 0;
	let gotTextTrue = 0;
	let gotTextFalse = 0;
	for (const line of String(text).split(/\r?\n/)) {
		if (!line.trim()) continue;
		let record;
		try {
			record = JSON.parse(line);
		} catch {
			continue;
		}
		if (!record || typeof record !== "object" || Array.isArray(record)) continue;
		if (record.kind === "reminder") {
			reminders += 1;
		} else if (record.kind === "failure") {
			failures += 1;
		} else if (record.kind === "outcome") {
			if (record.gotText === true) gotTextTrue += 1;
			else if (record.gotText === false) gotTextFalse += 1;
		}
	}
	const outcomes = gotTextTrue + gotTextFalse;
	return {
		reminders,
		failures,
		outcomes,
		gotTextTrue,
		gotTextFalse,
		missingOutcomes: Math.max(0, reminders - outcomes),
	};
}

export function formatSilenceSummary(stats) {
	return [
		`Reminders: ${stats.reminders}`,
		`Failures: ${stats.failures}`,
		`Outcomes: ${stats.outcomes}`,
		`  gotText=true: ${stats.gotTextTrue}`,
		`  gotText=false: ${stats.gotTextFalse}`,
		`Missing outcomes: ${stats.missingOutcomes}`,
	].join("\n");
}

function main() {
	const cliPath = process.argv[2];
	const path = resolveSilenceLogPath(cliPath);
	let text = "";
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if (error?.code !== "ENOENT") {
			console.error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
			process.exitCode = 1;
			return;
		}
	}
	process.stdout.write(`${formatSilenceSummary(summarizeSilenceJsonl(text))}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main();
}
