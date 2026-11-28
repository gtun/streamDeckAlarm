// Copies the built plugin into Stream Deck's plugin folder on Windows (run from WSL or Windows),
// then restarts Stream Deck so it loads the new version. Run: npm run install-windows
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PLUGIN = "com.gtun.alarmdotcom.sdPlugin";
const isWsl = process.platform === "linux" && fs.existsSync("/mnt/c/Windows");
if (process.platform !== "win32" && !isWsl) throw new Error("This helper is for Windows / WSL. On macOS use: npx streamdeck link " + PLUGIN);

const ps = (cmd) => execFileSync(isWsl ? "powershell.exe" : "powershell", ["-NoProfile", "-Command", cmd], { cwd: isWsl ? "/mnt/c" : undefined }).toString().trim();
const appData = ps("$env:APPDATA");
const pluginsDir = path.join(isWsl ? execFileSync("wslpath", [appData]).toString().trim() : appData, "Elgato", "StreamDeck", "Plugins");
if (!fs.existsSync(pluginsDir)) throw new Error(`Stream Deck plugin folder not found: ${pluginsDir}`);

console.log("Stopping Stream Deck…");
ps("Stop-Process -Name StreamDeck -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2");

const dest = path.join(pluginsDir, PLUGIN);
// Replace code/assets but never touch anything Stream Deck stores itself (it keeps settings elsewhere).
for (const sub of ["bin", "imgs", "ui", "manifest.json"]) fs.rmSync(path.join(dest, sub), { recursive: true, force: true });
fs.cpSync(PLUGIN, dest, { recursive: true, filter: (src) => !src.includes(`${path.sep}logs`) });
console.log(`Installed to ${dest}`);

console.log("Starting Stream Deck…");
ps("Start-Process \"$env:ProgramFiles\\Elgato\\StreamDeck\\StreamDeck.exe\"");
