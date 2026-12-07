// Every key image must be well-formed XML: Stream Deck's SVG renderer silently rejects invalid
// SVG (e.g. a duplicated attribute) and the key falls back to its default image.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "imgtest-"));
execFileSync("npx", ["tsc", "src/images.ts", "--outDir", tmp, "--module", "es2022", "--target", "es2022", "--skipLibCheck"], { stdio: "inherit" });
fs.renameSync(path.join(tmp, "images.js"), path.join(tmp, "images.mjs"));
const { keySvg, ICON_NAMES, COLORS } = await import(url.pathToFileURL(path.join(tmp, "images.mjs")).href);

/** Minimal strict XML well-formedness check: balanced tags, no duplicate attributes, escaped text. */
function checkXml(xml) {
	const stack = [];
	const re = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g;
	let m;
	while ((m = re.exec(xml))) {
		const [, close, name, attrs, selfClose, text, stray] = m;
		if (stray) throw new Error(`malformed tag near: ${xml.slice(m.index, m.index + 40)}`);
		if (text !== undefined) {
			if (/&(?!amp;|lt;|gt;|quot;|apos;)/.test(text)) throw new Error(`unescaped & in text: ${text}`);
			continue;
		}
		if (close) {
			const open = stack.pop();
			if (open !== name) throw new Error(`</${name}> closes <${open}>`);
			continue;
		}
		const names = [...attrs.matchAll(/([\w:-]+)=/g)].map((a) => a[1]);
		const dup = names.find((n, i) => names.indexOf(n) !== i);
		if (dup) throw new Error(`duplicate attribute "${dup}" on <${name}>`);
		if (!selfClose) stack.push(name);
	}
	if (stack.length) throw new Error(`unclosed <${stack.join("> <")}>`);
}

let failed = 0;
const cases = [
	...ICON_NAMES().map((icon) => ({ icon, color: COLORS.stay, lines: ["One", "Two & <three>"] })),
	...ICON_NAMES().map((icon) => ({ icon, color: COLORS.away, fill: COLORS.away, lines: ["Filled"], ring: COLORS.away })),
	{ icon: "door", color: COLORS.pending, big: "12", lines: ["open"] },
	{ icon: "shieldStay", color: COLORS.stay, lines: ["Armed Stay", "3 open"], badge: { color: COLORS.pending, text: "3" } },
	{ icon: "shieldDisarmed", color: COLORS.disarm, lines: ["Disarmed", "All closed"], badge: { color: COLORS.disarm } },
	{ icon: "shieldAway", color: COLORS.away, lines: ["Armed Away", "99+ open"], badge: { color: COLORS.pending, text: "99+" } },
];
for (const img of cases) {
	try {
		checkXml(keySvg(img));
	} catch (e) {
		failed++;
		console.log(`  ✘ ${img.icon}${img.fill ? " (filled)" : ""}${img.big ? " (big)" : ""}: ${e.message}`);
	}
}
fs.rmSync(tmp, { recursive: true });
assert.equal(failed, 0, `${failed} key image(s) are not valid XML`);
console.log(`  ✔ all ${cases.length} key images are well-formed SVG`);
