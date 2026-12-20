#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LOG_FILENAME = "compact-transcript-loopguard.jsonl";

export function resolveLoopguardLogPath(arg, env = process.env) {
	if (arg) return arg;
	const agentDir = env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	return join(agentDir, LOG_FILENAME);
}

function isoWeekKey(timestamp) {
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return "unknown";
	const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
	const day = target.getUTCDay() || 7;
	target.setUTCDate(target.getUTCDate() + 4 - day);
	const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
	const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
	return `${target.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function emptyBucket() {
	return {
		L1: 0,
		L2: 0,
		L3: 0,
		failedL1: 0,
		failedL2: 0,
		l1ProgressTrue: 0,
		l1ProgressFalse: 0,
		l2ProgressTrue: 0,
		l2ProgressFalse: 0,
	};
}

function finalizeBucket(bucket) {
	const l1Outcomes = bucket.l1ProgressTrue + bucket.l1ProgressFalse;
	const l2Outcomes = bucket.l2ProgressTrue + bucket.l2ProgressFalse;
	return {
		L1: bucket.L1,
		L2: bucket.L2,
		L3: bucket.L3,
		failedL1: bucket.failedL1,
		failedL2: bucket.failedL2,
		failures: bucket.failedL1 + bucket.failedL2,
		l1ProgressTrue: bucket.l1ProgressTrue,
		l1ProgressFalse: bucket.l1ProgressFalse,
		l2ProgressTrue: bucket.l2ProgressTrue,
		l2ProgressFalse: bucket.l2ProgressFalse,
		missingL1Outcomes: Math.max(0, bucket.L1 - l1Outcomes),
		missingL2Outcomes: Math.max(0, bucket.L2 - l2Outcomes),
	};
}

export function summarizeLoopguardJsonl(text) {
	const overall = emptyBucket();
	const weeks = {};
	for (const line of String(text).split(/\r?\n/)) {
		if (!line.trim()) continue;
		let record;
		try {
			record = JSON.parse(line);
		} catch {
			continue;
		}
		if (!record || typeof record !== "object" || Array.isArray(record)) continue;
		const week = isoWeekKey(record.timestamp);
		weeks[week] ??= emptyBucket();
		if (record.kind === "intervention") {
			if (record.level !== "L1" && record.level !== "L2" && record.level !== "L3") continue;
			overall[record.level] += 1;
			weeks[week][record.level] += 1;
		} else if (record.kind === "outcome") {
			if (record.level !== "L1" && record.level !== "L2") continue;
			if (typeof record.gotProgress !== "boolean") continue;
			const key = `${record.level.toLowerCase()}Progress${record.gotProgress ? "True" : "False"}`;
			overall[key] += 1;
			weeks[week][key] += 1;
		} else if (record.kind === "failure") {
			if (record.level !== "L1" && record.level !== "L2") continue;
			const key = record.level === "L1" ? "failedL1" : "failedL2";
			overall[key] += 1;
			weeks[week][key] += 1;
		}
	}
	const finalizedWeeks = {};
	for (const key of Object.keys(weeks).sort()) finalizedWeeks[key] = finalizeBucket(weeks[key]);
	return { ...finalizeBucket(overall), weeks: finalizedWeeks };
}

function formatBucket(prefix, stats) {
	const lines = [
		`${prefix}Interventions: L1=${stats.L1} L2=${stats.L2} L3=${stats.L3}`,
		`${prefix}Failures: L1=${stats.failedL1} L2=${stats.failedL2}`,
		`${prefix}After L1: progress=true ${stats.l1ProgressTrue}, progress=false ${stats.l1ProgressFalse}, missing ${stats.missingL1Outcomes}`,
		`${prefix}After L2: progress=true ${stats.l2ProgressTrue}, progress=false ${stats.l2ProgressFalse}, missing ${stats.missingL2Outcomes}`,
	];
	return lines;
}

export function formatLoopguardSummary(stats) {
	const lines = formatBucket("", stats);
	const weekKeys = Object.keys(stats.weeks ?? {});
	if (weekKeys.length === 0) return lines.join("\n");
	lines.push("By week:");
	for (const week of weekKeys) {
		const bucket = stats.weeks[week];
		lines.push(`  ${week}: L1=${bucket.L1} L2=${bucket.L2} L3=${bucket.L3}`);
		lines.push(`    Failures: L1=${bucket.failedL1} L2=${bucket.failedL2}`);
		lines.push(
			`    L1 progress=true ${bucket.l1ProgressTrue}, false ${bucket.l1ProgressFalse}, missing ${bucket.missingL1Outcomes}`,
		);
		lines.push(
			`    L2 progress=true ${bucket.l2ProgressTrue}, false ${bucket.l2ProgressFalse}, missing ${bucket.missingL2Outcomes}`,
		);
	}
	return lines.join("\n");
}

function main() {
	const cliPath = process.argv[2];
	const path = resolveLoopguardLogPath(cliPath);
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
	process.stdout.write(`${formatLoopguardSummary(summarizeLoopguardJsonl(text))}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main();
}
