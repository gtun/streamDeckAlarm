// Exercises AlarmClient against a local mock of the Alarm.com endpoints it uses.
// Run: npm test
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alarmtest-"));
execFileSync("npx", ["tsc", "src/alarmdotcom.ts", "--outDir", tmp, "--module", "es2022", "--target", "es2022", "--skipLibCheck"], { stdio: "inherit" });
fs.renameSync(path.join(tmp, "alarmdotcom.js"), path.join(tmp, "alarmdotcom.mjs"));
const { AlarmClient, AlarmError, ArmState, OtpType } = await import(url.pathToFileURL(path.join(tmp, "alarmdotcom.mjs")).href);

// ------------------------------------------------------------------ mock server
const mock = { sessions: new Set(), state: ArmState.Disarmed, desired: ArmState.Disarmed, bypassCalls: [], seq: 0 };
const cookies = (req) => Object.fromEntries((req.headers.cookie ?? "").split(/;\s*/).filter(Boolean).map((c) => c.split("=")));
const body = (req) => new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
const json = (res, code, obj, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(obj)); };

const server = http.createServer(async (req, res) => {
	const u = new URL(req.url, "http://x");
	const c = cookies(req);
	const p = u.pathname;

	if (req.method === "GET" && p === "/login.aspx") {
		res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "ASP.NET_SessionId=abc; path=/" });
		return res.end(`<form><input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="VS1" />
			<input type="hidden" name="__VIEWSTATEGENERATOR" id="__VIEWSTATEGENERATOR" value="GEN" />
			<input type="hidden" name="__PREVIOUSPAGE" id="__PREVIOUSPAGE" value="PREV" />
			<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="EV" /></form>`);
	}
	if (req.method === "POST" && p === "/web/Default.aspx") {
		const f = new URLSearchParams(await body(req));
		assert.equal(f.get("__VIEWSTATE"), "VS1");
		assert.equal(f.get("__EVENTVALIDATION"), "EV");
		assert.equal(c["ASP.NET_SessionId"], "abc", "session cookie from login page is sent back");
		if (f.get("ctl00$ContentPlaceHolder1$loginform$txtUserName") !== "user" || f.get("txtPassword") !== "pa$$ word&=") {
			res.writeHead(302, { Location: "/default.aspx?m=login_fail" });
			return res.end();
		}
		const afg = `AFG${++mock.seq}`;
		mock.sessions.add(afg);
		res.writeHead(302, { Location: "/web/system/home", "Set-Cookie": [`afg=${afg}; path=/`] });
		return res.end();
	}
	if (p === "/web/system/home" || p === "/default.aspx") {
		res.writeHead(200, { "Content-Type": "text/html" });
		return res.end("<html>ok</html>");
	}
	if (p.startsWith("/web/api/")) {
		// Every API call needs a live session and the anti-forgery header matching the afg cookie.
		if (!mock.sessions.has(c.afg) || req.headers.ajaxrequestuniquekey !== c.afg) {
			return json(res, 403, { errors: [{ status: "403", detail: "Invalid Anti Forgery" }] });
		}
		const tfa = "/web/api/engines/twoFactorAuthentication/twoFactorAuthentications/ident1";
		if (p === "/web/api/identities") return json(res, 200, { data: [{ id: "ident1", type: "identity" }] });
		if (p === tfa) {
			return json(res, 200, {
				data: { id: "ident1", attributes: { enabledTwoFactorTypes: 6, isCurrentDeviceTrusted: c.twoFactorAuthenticationId === "TRUSTED", email: "u***@example.com", smsMobileNumber: { mobileNumber: "***1234" } } },
			});
		}
		if (p === `${tfa}/sendTwoFactorAuthenticationCodeViaSms`) return json(res, 200, { value: true });
		if (p === `${tfa}/verifyTwoFactorCode`) {
			const b = JSON.parse(await body(req));
			if (b.code !== "123456" || b.typeOf2FA !== OtpType.Sms) return json(res, 422, { errors: [{ status: "422" }] });
			return json(res, 200, { value: true });
		}
		if (p === `${tfa}/trustTwoFactorDevice`) {
			assert.match(JSON.parse(await body(req)).deviceName, /Test device/);
			return json(res, 200, { value: true }, { "Set-Cookie": "twoFactorAuthenticationId=TRUSTED; path=/; expires=Fri, 01 Jan 2100 00:00:00 GMT" });
		}
		if (p === "/web/api/systems/availableSystemItems") return json(res, 200, { data: [{ id: "sys1", attributes: { isSelected: true } }] });
		if (p === "/web/api/systems/systems/sys1") {
			return json(res, 200, {
				data: { id: "sys1", relationships: { partitions: { data: [{ id: "sys1-127", type: "devices/partition" }] }, sensors: { data: ["s1", "s2", "s3", "m1"].map((id) => ({ id, type: "devices/sensor" })) } } },
			});
		}
		if (p === "/web/api/devices/partitions/sys1-127") {
			// Panel "settles" on the next poll after a command.
			const out = { state: mock.state, desiredState: mock.desired };
			mock.state = mock.desired;
			return json(res, 200, { data: { id: "sys1-127", attributes: { description: "House", ...out } } });
		}
		if (p === "/web/api/devices/sensors") {
			assert.deepEqual(u.searchParams.getAll("ids[]"), ["s1", "s2", "s3", "m1"]);
			return json(res, 200, {
				data: [
					{ id: "s1", type: "devices/sensor", attributes: { description: "Front Door", state: 1, deviceType: 1 } },
					{ id: "s2", type: "devices/sensor", attributes: { description: "Kitchen Window", state: 2, deviceType: 1, isBypassed: true } },
					{ id: "s3", type: "devices/sensor", attributes: { description: "Garage <Side> & Co", state: 0, deviceType: 52 } },
					{ id: "m1", type: "devices/sensor", attributes: { description: "Hall Motion", state: 4, deviceType: 2 } },
				],
			});
		}
		const m = p.match(/^\/web\/api\/devices\/partitions\/sys1-127\/(disarm|armStay|armAway)$/);
		if (m && req.method === "POST") {
			const b = JSON.parse(await body(req));
			assert.equal(b.statePollOnly, false);
			if (m[1] !== "disarm") {
				mock.bypassCalls.push(b.forceBypass);
				if (b.forceBypass) return json(res, 422, { errors: [{ status: "422", detail: "nothing to bypass" }] });
			}
			mock.desired = { disarm: ArmState.Disarmed, armStay: ArmState.ArmedStay, armAway: ArmState.ArmedAway }[m[1]];
			return json(res, 200, { data: { id: "sys1-127" } });
		}
	}
	res.writeHead(404);
	res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// ------------------------------------------------------------------ tests
let passed = 0;
async function test(name, fn) {
	try {
		await fn();
		passed++;
		console.log(`  ✔ ${name}`);
	} catch (e) {
		console.log(`  ✘ ${name}\n    ${e.stack}`);
		process.exitCode = 1;
	}
}

let token;
await test("wrong password is reported as an auth error", async () => {
	const c = new AlarmClient("user", "nope", undefined, base);
	await assert.rejects(c.login(), (e) => e instanceof AlarmError && e.kind === "auth");
});

const client = new AlarmClient("user", "pa$$ word&=", undefined, base);
await test("untrusted device gets a 2FA challenge with SMS + email", async () => {
	const r = await client.login();
	assert.equal(r.ok, false);
	assert.deepEqual(r.twoFactor.methods, [OtpType.Sms, OtpType.Email]);
	assert.equal(r.twoFactor.sms, "***1234");
	assert.equal(client.isLoggedIn, false);
});
await test("wrong 2FA code is rejected", async () => {
	await client.sendTwoFactorCode(OtpType.Sms);
	await assert.rejects(client.verifyTwoFactor(OtpType.Sms, "000000", "Test device"), /not accepted/);
});
await test("correct 2FA code yields a trusted-device token", async () => {
	token = await client.verifyTwoFactor(OtpType.Sms, " 123456 ", "Test device");
	assert.equal(token, "TRUSTED");
	assert.equal(client.isLoggedIn, true);
});
await test("lists partitions with state", async () => {
	const parts = await client.getPartitions();
	assert.deepEqual(parts, [{ id: "sys1-127", name: "House", state: ArmState.Disarmed, desiredState: ArmState.Disarmed }]);
});
await test("armStay with bypass retries without bypass on 422", async () => {
	await client.command("sys1-127", "armStay", { forceBypass: true });
	assert.deepEqual(mock.bypassCalls, [true, false]);
	assert.equal((await client.getPartition("sys1-127")).desiredState, ArmState.ArmedStay);
	assert.equal((await client.getPartition("sys1-127")).state, ArmState.ArmedStay);
});
await test("disarm", async () => {
	await client.command("sys1-127", "disarm");
	await client.getPartition("sys1-127");
	assert.equal((await client.getPartition("sys1-127")).state, ArmState.Disarmed);
});
await test("trusted token skips 2FA on the next login", async () => {
	const c2 = new AlarmClient("user", "pa$$ word&=", token, base);
	assert.deepEqual(await c2.login(), { ok: true });
	assert.equal(c2.mfaCookie, "TRUSTED");
});
await test("lists door/window sensors only, with open/closed, kind and flags", async () => {
	const sensors = await client.getContactSensors();
	assert.deepEqual(sensors, [
		{ id: "s1", name: "Front Door", kind: "door", open: false, unknown: false, bypassed: false },
		{ id: "s3", name: "Garage <Side> & Co", kind: "door", open: false, unknown: true, bypassed: false },
		{ id: "s2", name: "Kitchen Window", kind: "window", open: true, unknown: false, bypassed: true },
	]);
});
await test("expired session surfaces as kind=session", async () => {
	mock.sessions.clear();
	await assert.rejects(client.getPartition("sys1-127"), (e) => e instanceof AlarmError && e.kind === "session");
	assert.equal(client.isLoggedIn, false);
});

server.close();
fs.rmSync(tmp, { recursive: true });
console.log(`${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
