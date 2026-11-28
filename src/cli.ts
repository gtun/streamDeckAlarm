/**
 * Test your Alarm.com login outside Stream Deck.
 *
 *   npm run build && npm run cli               # log in (with 2FA if needed) and show partition state
 *   npm run cli -- armStay [--bypass]          # send a command (asks for confirmation)
 *
 * Credentials come from ALARM_USERNAME / ALARM_PASSWORD or are prompted for. The trusted-device
 * token is cached in ./.alarm-cli.json so 2FA is only needed once.
 */
import fs from "node:fs";
import os from "node:os";
import readline from "node:readline";

import { AlarmClient, AlarmError, OtpType, type PartitionCommand, stateLabel } from "./alarmdotcom";

const CACHE = ".alarm-cli.json";

function ask(question: string, hidden = false): Promise<string> {
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
	if (hidden) {
		const orig = (rl as any)._writeToOutput.bind(rl);
		(rl as any)._writeToOutput = (s: string) => orig(s.startsWith(question) ? s : s.replace(/[^\r\n]/g, ""));
	}
	return new Promise((resolve) =>
		rl.question(question, (a) => {
			rl.close();
			if (hidden) process.stdout.write("\n");
			resolve(a);
		}),
	);
}

async function main(): Promise<void> {
	const [cmdArg, ...flags] = process.argv.slice(2);
	const commands: PartitionCommand[] = ["disarm", "armStay", "armAway"];
	if (cmdArg && !commands.includes(cmdArg as PartitionCommand) && cmdArg !== "status") {
		console.error(`Unknown command "${cmdArg}". Use: status | ${commands.join(" | ")} [--bypass]`);
		process.exit(2);
	}

	const cache: { username?: string; mfaCookie?: string } = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};
	const username = process.env.ALARM_USERNAME || (await ask(`Alarm.com username${cache.username ? ` [${cache.username}]` : ""}: `)) || cache.username || "";
	const password = process.env.ALARM_PASSWORD || (await ask("Password: ", true));
	const client = new AlarmClient(username, password, cache.username === username ? cache.mfaCookie : undefined);

	console.log("Logging in…");
	const result = await client.login();
	if (!result.ok) {
		const { methods, email, sms } = result.twoFactor;
		const names: Record<number, string> = { [OtpType.App]: "authenticator app", [OtpType.Sms]: `SMS${sms ? ` (${sms})` : ""}`, [OtpType.Email]: `email${email ? ` (${email})` : ""}` };
		console.log("Two-factor verification required. Methods:");
		methods.forEach((m, i) => console.log(`  ${i + 1}. ${names[m]}`));
		const pick = methods[Number(await ask("Choose: ")) - 1] ?? methods[0];
		await client.sendTwoFactorCode(pick);
		const code = await ask(pick === OtpType.App ? "Code from your authenticator app: " : "Code you received: ");
		const token = await client.verifyTwoFactor(pick, code, `Stream Deck CLI (${os.hostname()})`);
		fs.writeFileSync(CACHE, JSON.stringify({ username, mfaCookie: token }, null, 2), { mode: 0o600 });
		console.log(`Device trusted; token cached in ${CACHE}.`);
	} else if (client.mfaCookie) {
		fs.writeFileSync(CACHE, JSON.stringify({ username, mfaCookie: client.mfaCookie }, null, 2), { mode: 0o600 });
	}

	const partitions = await client.getPartitions();
	for (const p of partitions) {
		console.log(`Partition "${p.name}" (id ${p.id}): ${stateLabel(p.state)}${p.desiredState !== p.state ? ` → ${stateLabel(p.desiredState)}` : ""}`);
	}

	const sensors = await client.getContactSensors();
	const open = sensors.filter((s) => s.open);
	console.log(`Doors/windows: ${sensors.length} total, ${open.length} open`);
	for (const s of sensors) {
		const flags = [s.unknown && "status unknown", s.bypassed && "bypassed"].filter(Boolean).join(", ");
		console.log(`  ${s.open ? "OPEN  " : "closed"}  ${s.kind.padEnd(6)}  ${s.name}${flags ? `  (${flags})` : ""}`);
	}

	if (cmdArg && cmdArg !== "status") {
		const target = partitions[0];
		const bypass = flags.includes("--bypass");
		const ok = await ask(`Send ${cmdArg}${bypass ? " (bypass open sensors)" : ""} to "${target.name}"? Type yes: `);
		if (ok.trim().toLowerCase() !== "yes") return console.log("Cancelled.");
		await client.command(target.id, cmdArg as PartitionCommand, { forceBypass: bypass });
		console.log("Command accepted. Waiting for the panel…");
		for (let i = 0; i < 15; i++) {
			await new Promise((r) => setTimeout(r, 3000));
			const p = await client.getPartition(target.id);
			console.log(`  ${stateLabel(p.state)}${p.desiredState !== p.state ? ` → ${stateLabel(p.desiredState)}` : ""}`);
			if (p.state === p.desiredState) break;
		}
	}
}

main().catch((e) => {
	console.error(e instanceof AlarmError ? `Error (${e.kind}): ${e.message}` : e);
	process.exit(1);
});
