// Copies the built plugin into Stream Deck's plugin folder on Windows (run from WSL or Windows) and
// reloads just this plugin. Run: npm run install-windows
//
// Stream Deck itself is never killed. Force-quitting it can leave other plugins' saved settings
// unreadable (they're encrypted in the registry with a key kept in Windows Credential Manager, and a
// kill between the two writes leaves them mismatched), which logs users out of things like Alarm.com
// and unpairs Philips Hue. Instead this uses the same streamdeck:// links as Elgato's own CLI to stop
// and restart only this plugin.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PLUGIN = fs.readdirSync(".").find((f) => f.endsWith(".sdPlugin"));
if (!PLUGIN) throw new Error("No *.sdPlugin folder here; run from the project root.");
const UUID = JSON.parse(fs.readFileSync(path.join(PLUGIN, "manifest.json"), "utf8")).UUID;

const isWsl = process.platform === "linux" && fs.existsSync("/mnt/c/Windows");
if (process.platform !== "win32" && !isWsl) throw new Error("This helper is for Windows / WSL. On macOS use: npx streamdeck link " + PLUGIN);

const winCwd = isWsl ? "/mnt/c" : undefined;
const ps = (cmd) => execFileSync(isWsl ? "powershell.exe" : "powershell", ["-NoProfile", "-Command", cmd], { cwd: winCwd }).toString().trim();
const openLink = (url) => execFileSync(isWsl ? "cmd.exe" : "cmd", ["/c", "start", "", url], { cwd: winCwd, stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const appData = ps("$env:APPDATA");
const pluginsDir = path.join(isWsl ? execFileSync("wslpath", [appData]).toString().trim() : appData, "Elgato", "StreamDeck", "Plugins");
if (!fs.existsSync(pluginsDir)) throw new Error(`Stream Deck plugin folder not found: ${pluginsDir}`);

const running = ps("[bool](Get-Process StreamDeck -ErrorAction SilentlyContinue)") === "True";
// The plugin's process id (found by its folder in the command line); a new id means it really restarted.
const pluginPid = () =>
	ps(`(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${PLUGIN}*' -and $_.Name -ne 'powershell.exe' } | Select-Object -First 1).ProcessId`);
const DEV_MODE_HELP = [
	"Stream Deck only obeys these reload requests with developer mode on. Turn it on once, in PowerShell:",
	'  reg add "HKCU\\Software\\Elgato Systems GmbH\\StreamDeck" /v developer_mode /t REG_DWORD /d 1 /f',
	"then quit Stream Deck from its tray icon (right-click → Quit) and open it again. Don't end it in Task Manager.",
];

const dest = path.join(pluginsDir, PLUGIN);
const firstInstall = !fs.existsSync(path.join(dest, "manifest.json"));
const manifestChanged = !firstInstall && fs.readFileSync(path.join(dest, "manifest.json"), "utf8") !== fs.readFileSync(path.join(PLUGIN, "manifest.json"), "utf8");

const oldPid = running ? pluginPid() : "";
if (running && !firstInstall) {
	console.log(`Stopping plugin ${UUID}…`);
	openLink(`streamdeck://plugins/stop/${UUID}`);
	await sleep(1500);
}

// Replace everything we ship, but keep logs and anything else Stream Deck put in the folder.
for (const entry of fs.readdirSync(PLUGIN)) {
	if (entry !== "logs") fs.rmSync(path.join(dest, entry), { recursive: true, force: true });
}
fs.cpSync(PLUGIN, dest, { recursive: true, filter: (src) => !src.includes(`${path.sep}logs`) });
console.log(`Installed to ${dest}`);

if (!running) {
	console.log("Stream Deck isn't running; it will load the new version when it starts.");
} else if (firstInstall) {
	console.log("First install: Stream Deck only finds new plugins when it starts.");
	console.log("Quit Stream Deck from its tray icon (right-click → Quit) and open it again. Don't end it in Task Manager.");
} else {
	console.log(`Restarting plugin ${UUID}…`);
	openLink(`streamdeck://plugins/restart/${UUID}`);
	let pid = "";
	for (let i = 0; i < 20; i++) {
		await sleep(500);
		pid = pluginPid();
		if (pid && pid !== oldPid) break;
	}
	if (pid && pid !== oldPid) console.log(`Plugin reloaded (new process ${pid}).`);
	else {
		console.log("Stream Deck didn't reload the plugin, so it's still running the old version.");
		for (const line of DEV_MODE_HELP) console.log(line);
	}
	if (manifestChanged) {
		console.log("manifest.json changed. If new actions or layouts don't show up, quit Stream Deck from its tray icon and reopen it.");
	}
}
