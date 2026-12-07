// Renders the PNG icons referenced by manifest.json from the same SVG drawings the plugin uses.
// Renders SVG with headless Chrome (ImageMagick's built-in SVG renderer drops strokes), then
// downscales with ImageMagick. Run: npm run icons
// Set CHROME=/path/to/chrome if it isn't found automatically. Works from WSL using Windows Chrome.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const out = "com.gtun.alarmdotcom.sdPlugin/imgs";

const chrome =
	process.env.CHROME ||
	[
		"/mnt/c/Program Files/Google/Chrome/Application/chrome.exe",
		"/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	].find((p) => fs.existsSync(p));
if (!chrome) throw new Error("Chrome/Edge not found; set CHROME=/path/to/chrome");
const viaWsl = chrome.startsWith("/mnt/");
const winPath = (p) => (viaWsl ? execFileSync("wslpath", ["-w", p]).toString().trim() : p);

// Chrome on Windows can't read the WSL filesystem reliably, so work in a Windows temp dir there.
const tmpRoot = viaWsl ? execFileSync("wslpath", [execFileSync("cmd.exe", ["/c", "echo %TEMP%"], { cwd: "/mnt/c" }).toString().trim()]).toString().trim() : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(tmpRoot, "sdicons-"));

execFileSync("npx", ["tsc", "src/images.ts", "--outDir", tmp, "--module", "es2022", "--target", "es2022", "--skipLibCheck"], { stdio: "inherit" });
fs.renameSync(path.join(tmp, "images.js"), path.join(tmp, "images.mjs"));
const { COLORS, keySvg } = await import(url.pathToFileURL(path.join(tmp, "images.mjs")).href);

let n = 0;
function png(svg, file, size) {
	const render = size > 144 ? 512 : 144;
	const sized = svg.replace("<svg ", `<svg width="${render}" height="${render}" `);
	const html = path.join(tmp, `i${n}.html`);
	const shot = path.join(tmp, `i${n++}.png`);
	fs.writeFileSync(html, `<html><body style="margin:0;background:transparent">${sized}</body></html>`);
	execFileSync(chrome, [
		"--headless=new", "--disable-gpu", "--hide-scrollbars", "--default-background-color=00000000",
		`--window-size=${render},${render}`, `--screenshot=${winPath(shot)}`, viaWsl ? `file:///${winPath(html).replace(/\\/g, "/")}` : url.pathToFileURL(html).href,
	], { stdio: "ignore", cwd: viaWsl ? "/mnt/c" : undefined });
	fs.mkdirSync(path.dirname(file), { recursive: true });
	execFileSync("magick", [shot, "-filter", "Lanczos", "-resize", `${size}x${size}`, file]);
}

// Transparent, white, icon-only (for the action list / category).
// Action-list icon. Shields keep their color (their glyph is white, so a white shield would hide it).
const glyph = (icon, color = "#ffffff") => {
	const full = keySvg({ icon, color, lines: [] });
	const inner = full.match(/<g transform="translate\(0 -8\)">(.*?)<\/g>/)[1];
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="20 6 104 104">${inner}</svg>`;
};

const actions = {
	disarm: { icon: "shieldDisarmed", color: COLORS.disarm, lines: ["Disarm"], colorIcon: true },
	armstay: { icon: "shieldStay", color: COLORS.stay, lines: ["Arm Stay"], colorIcon: true },
	armaway: { icon: "shieldAway", color: COLORS.away, lines: ["Arm Away"], colorIcon: true },
	toggle: { icon: "toggle", color: COLORS.stay, lines: ["Alarm", "Toggle"] },
	sensors: { icon: "sensors", color: COLORS.neutral, lines: ["Doors and", "windows"] },
	togglesensors: { icon: "toggleSensors", color: COLORS.stay, lines: ["Alarm +", "sensors"] },
};
for (const [name, img] of Object.entries(actions)) {
	const list = glyph(img.icon, img.colorIcon ? img.color : undefined);
	png(list, `${out}/actions/${name}/icon.png`, 20);
	png(list, `${out}/actions/${name}/icon@2x.png`, 40);
	png(keySvg(img).replace(' width="144" height="144"', ""), `${out}/actions/${name}/key.png`, 72);
	png(keySvg(img).replace(' width="144" height="144"', ""), `${out}/actions/${name}/key@2x.png`, 144);
}

png(glyph("locked"), `${out}/plugin/category-icon.png`, 28);
png(glyph("locked"), `${out}/plugin/category-icon@2x.png`, 56);
const market = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><rect width="144" height="144" rx="28" fill="${COLORS.bg}"/>${
	keySvg({ icon: "locked", color: COLORS.disarm, lines: [] }).match(/<g transform.*?<\/g>/)[0].replace("translate(0 -8)", "translate(0 2)")
}</svg>`;
png(market, `${out}/plugin/marketplace.png`, 256);
png(market, `${out}/plugin/marketplace@2x.png`, 512);
fs.rmSync(tmp, { recursive: true });
console.log("icons written to", out);
