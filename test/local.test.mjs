// Exercises the local panel client and its Alarm.com fallback against a mock of local-service.
// Run: npm test (needs openssl for a throwaway certificate)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localtest-"));
execFileSync("npx", ["tsc", "src/local.ts", "--outDir", tmp, "--module", "commonjs", "--target", "es2022", "--skipLibCheck", "--esModuleInterop", "--types", "node"], { stdio: "inherit" });
const { LocalClient, commandWithFallback, parseConnectionCode } = (await import(url.pathToFileURL(path.join(tmp, "local.js")).href)).default;

const makeCert = (name) => {
	const key = path.join(tmp, `${name}.key`);
	const crt = path.join(tmp, `${name}.crt`);
	execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-subj", "/CN=local-alarm", "-days", "2", "-keyout", key, "-out", crt], { stdio: "ignore" });
	return { key: fs.readFileSync(key), cert: fs.readFileSync(crt), b64: fs.readFileSync(crt, "utf8").replace(/-----.*-----|\s/g, "") };
};
const good = makeCert("good");
const other = makeCert("other");

const mock = { status: "DISARM", calls: [], reply: 200, act: true };
const server = https.createServer(good, (req, res) => {
	let b = "";
	req.on("data", (c) => (b += c));
	req.on("end", () => {
		const send = (code, obj) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(obj));
		if (req.headers.authorization !== "Bearer secret") return send(401, {});
		if (req.url === "/v1/state") {
			return send(200, {
				partitions: [{ id: "0", name: "SYSTEM", status: mock.status }],
				sensors: [{ id: "1", name: "Kitchen Window", partition: "0", open: true, unknown: false }],
			});
		}
		const body = JSON.parse(b);
		mock.calls.push([req.url, body]);
		if (mock.act && req.url === "/v1/arm") mock.status = body.mode === "stay" ? "ARM-STAY" : "ARM-AWAY-EXIT-DELAY";
		if (mock.act && req.url === "/v1/disarm") mock.status = "DISARM";
		send(mock.reply, {});
	});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const code = (over = {}) => Buffer.from(JSON.stringify({ host: "127.0.0.1", port: server.address().port, token: "secret", cert: good.b64, ...over })).toString("base64url");

const run = async (cmd, client = new LocalClient(code()), opts = {}) => {
	mock.calls = [];
	let cloud = 0;
	let error;
	await commandWithFallback(client, undefined, cmd, opts, async () => void cloud++, 10).catch((e) => (error = e));
	return { cloud, error, calls: mock.calls.length };
};

// Reading state
let snap = await new LocalClient(code()).snapshot();
assert.equal(snap.state, 1);
assert.deepEqual(snap.sensors.map((s) => [s.name, s.kind, s.open]), [["Kitchen Window", "window", true]]);

// Normal commands go to the panel only
assert.deepEqual(await run("armAway", undefined, { forceBypass: true }), { cloud: 0, error: undefined, calls: 1 });
assert.deepEqual(mock.calls[0], ["/v1/arm", { partition: "0", mode: "away", bypass: true }]);
snap = await new LocalClient(code()).snapshot();
assert.deepEqual([snap.state, snap.desiredState], [1, 3], "exit delay shows as arming");
assert.deepEqual(await run("disarm"), { cloud: 0, error: undefined, calls: 1 });

// Panel unclear but it acted: not sent again
mock.reply = 504;
assert.deepEqual(await run("armStay"), { cloud: 0, error: undefined, calls: 1 });
// Panel unclear and nothing happened: Alarm.com
mock.act = false;
assert.deepEqual(await run("disarm"), { cloud: 1, error: undefined, calls: 1 });
// Refused because a sensor is open: no second attempt
mock.reply = 409;
const refused = await run("armAway");
assert.equal(refused.cloud, 0);
assert.match(refused.error.message, /open/);
// Service not connected to the panel, wrong token, or service down: Alarm.com
mock.reply = 503;
assert.equal((await run("disarm")).cloud, 1);
assert.deepEqual(await run("disarm", new LocalClient(code({ token: "wrong" }))), { cloud: 1, error: undefined, calls: 0 });
assert.deepEqual(await run("disarm", new LocalClient(code({ port: 1 }))), { cloud: 1, error: undefined, calls: 0 });
// Another certificate is refused before the token is sent
assert.deepEqual(await run("disarm", new LocalClient(code({ cert: other.b64 }))), { cloud: 1, error: undefined, calls: 0 });

assert.throws(() => parseConnectionCode("nonsense"), /valid connection code/);

server.close();
server.closeAllConnections();
fs.rmSync(tmp, { recursive: true });
console.log("local tests passed");
