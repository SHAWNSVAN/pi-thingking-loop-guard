#!/usr/bin/env node
// Compare baseline and candidate structured-diff render output line by line.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXP = join(HERE, "..");
const BASELINE = process.env.LOOPGUARD_BASELINE || "/Users/svan/1developspace/pi-extensions/pi-thingking-loop-guard";
const CANDIDATE = process.env.LOOPGUARD_CANDIDATE || join(EXP, "..", "..");
const OUT = process.env.LOOPGUARD_OUT || join(EXP, "#17", "results");
const SAMPLES = process.env.LOOPGUARD_SAMPLES || join(EXP, "#17", "samples");

const plainTheme = { fg: (_color, text) => text, inverse: (text) => text };
const styledTheme = {
	fg: (color, text) => `<${color}>${text}</${color}>`,
	inverse: (text) => `<inv>${text}</inv>`,
};

const baselineModule = await import(pathToFileURL(join(BASELINE, "extensions/structured-diff.ts")).href);
const candidateModule = await import(pathToFileURL(join(CANDIDATE, "extensions/structured-diff.ts")).href);

function sha256(lines) {
	return createHash("sha256").update(lines.join("\n")).digest("hex");
}

const cases = [];
for (const sample of [
	{ name: "normal", file: "17-normal.diff", width: 140 },
	{ name: "large", file: "17-large.diff", width: 140 },
]) {
	const diff = fs.readFileSync(join(SAMPLES, sample.file), "utf8");
	for (const [themeName, theme] of [["plain", plainTheme], ["styled", styledTheme]]) {
		const baselineLines = baselineModule.createStructuredDiffComponent(diff, theme).render(sample.width);
		const candidateLines = candidateModule.createStructuredDiffComponent(diff, theme).render(sample.width);
		const equal = baselineLines.length === candidateLines.length && baselineLines.every((line, index) => line === candidateLines[index]);
		const firstMismatch = equal
			? null
			: baselineLines.findIndex((line, index) => line !== candidateLines[index]);
		cases.push({
			sample: sample.name,
			file: sample.file,
			width: sample.width,
			theme: themeName,
			equal,
			baselineLines: baselineLines.length,
			candidateLines: candidateLines.length,
			baselineSha256: sha256(baselineLines),
			candidateSha256: sha256(candidateLines),
			firstMismatch,
			...(sample.name === "large" && themeName === "plain" ? { lines: candidateLines } : {}),
		});
	}
}

const output = {
	generatedAt: new Date().toISOString(),
	baseline: BASELINE,
	candidate: CANDIDATE,
	cases,
	allEqual: cases.every((entry) => entry.equal),
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(join(OUT, "render-compare.json"), JSON.stringify(output, null, 2));
console.log(JSON.stringify({ allEqual: output.allEqual, cases: cases.map(({ lines, ...rest }) => rest) }, null, 2));
