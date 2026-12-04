/**
 * Client for the optional local service (see `local-service/`), which talks to a Qolsys panel over
 * the home network so the keys keep working without internet or Alarm.com.
 */
import https from "node:https";
import type { TLSSocket } from "node:tls";

import { AlarmError, ArmState, type ContactSensor, type PartitionCommand } from "./alarmdotcom";

/** Contents of the connection code printed by the service. `cert` is the only certificate trusted. */
type Connection = { host: string; port: number; token: string; cert: string };

type PanelState = {
	partitions: { id: string; name: string; status: string }[];
	sensors: { id: string; name: string; partition: string; open: boolean; unknown: boolean }[];
};

export type LocalSnapshot = { partition: string; state: ArmState; desiredState: ArmState; sensors: ContactSensor[] };

const CONNECT_MS = 2500;
const REPLY_MS = 10_000;
const SETTLE_MS = 2000;

export class LocalError extends Error {
	constructor(
		message: string,
		/** notSent: the panel can't have received it. rejected: refused. uncertain: it may have acted. */
		readonly kind: "notSent" | "rejected" | "uncertain",
	) {
		super(message);
		this.name = "LocalError";
	}
}

export function parseConnectionCode(code: string): Connection {
	try {
		const c = JSON.parse(Buffer.from(code.trim(), "base64url").toString("utf8"));
		if (typeof c.host === "string" && Number.isInteger(c.port) && typeof c.token === "string" && typeof c.cert === "string") return c;
	} catch {
		// fall through
	}
	throw new AlarmError("That isn't a valid connection code");
}

const STATES: Record<string, ArmState> = {
	DISARM: ArmState.Disarmed,
	"ARM-STAY": ArmState.ArmedStay,
	"ARM-AWAY": ArmState.ArmedAway,
	"ARM-NIGHT": ArmState.ArmedNight,
};

export class LocalClient {
	private readonly conn: Connection;

	constructor(code: string) {
		this.conn = parseConnectionCode(code);
	}

	/** `partitionName` picks the partition when the panel has several. */
	async snapshot(partitionName?: string): Promise<LocalSnapshot> {
		const s = (await this.request("GET", "/v1/state")) as PanelState;
		const p = s.partitions.length === 1 ? s.partitions[0] : s.partitions.find((x) => x.name === partitionName);
		if (!p) throw new LocalError("Couldn't match the selected partition on the panel", "notSent");
		const arming = p.status.endsWith("-EXIT-DELAY");
		const desiredState = STATES[p.status.replace("-EXIT-DELAY", "")] ?? ArmState.Unknown;
		return {
			partition: p.id,
			state: arming ? ArmState.Disarmed : desiredState,
			desiredState,
			sensors: s.sensors
				.map((x) => ({
					id: x.id,
					name: x.name,
					kind: /window|wndw/i.test(x.name) ? ("window" as const) : ("door" as const),
					open: x.open,
					unknown: x.unknown,
					bypassed: false, // not reported locally
				}))
				.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
		};
	}

	async command(partition: string, cmd: PartitionCommand, opts: { forceBypass?: boolean } = {}): Promise<void> {
		if (cmd === "disarm") await this.request("POST", "/v1/disarm", { partition });
		else await this.request("POST", "/v1/arm", { partition, mode: cmd === "armStay" ? "stay" : "away", bypass: !!opts.forceBypass });
	}

	/** Has the panel read the open doors and windows aloud. */
	async announce(): Promise<void> {
		await this.request("POST", "/v1/announce", {});
	}

	private request(method: string, path: string, body?: object): Promise<unknown> {
		const { host, port, token, cert } = this.conn;
		return new Promise((resolve, reject) => {
			let sent = false;
			const req = https.request({
				host,
				port,
				path,
				method,
				agent: false,
				ca: `-----BEGIN CERTIFICATE-----\n${cert.replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n`,
				checkServerIdentity: () => undefined, // only this exact certificate is trusted, whatever its name
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			});
			const fail = (e: Error) => {
				clearTimeout(timer);
				reject(new LocalError(`Panel connection: ${e.message}`, sent ? "uncertain" : "notSent"));
			};
			const giveUp = () => req.destroy(new Error("no response"));
			let timer = setTimeout(giveUp, CONNECT_MS);
			req.on("socket", (socket) =>
				(socket as TLSSocket).once("secureConnect", () => {
					if (!(socket as TLSSocket).authorized) return;
					sent = true;
					clearTimeout(timer);
					timer = setTimeout(giveUp, REPLY_MS);
				}),
			);
			req.on("error", fail);
			req.on("response", (res) => {
				let text = "";
				res.setEncoding("utf8");
				res.on("data", (d) => (text += d));
				res.on("error", fail);
				res.on("end", () => {
					clearTimeout(timer);
					const status = res.statusCode ?? 0;
					if (status === 200) {
						try {
							resolve(JSON.parse(text));
						} catch {
							reject(new LocalError("Panel service sent an invalid reply", "uncertain"));
						}
					} else if (status === 409) reject(new LocalError("A door or window is open", "rejected"));
					else if (status === 502 || status === 504) reject(new LocalError("The panel didn't confirm", "uncertain"));
					else if (status === 503) reject(new LocalError("The service isn't connected to the panel", "notSent"));
					else if (status === 401) reject(new LocalError("Connection code no longer valid", "notSent"));
					else reject(new LocalError(`Panel service error ${status}`, "notSent"));
				});
			});
			req.end(body ? JSON.stringify(body) : undefined);
		});
	}
}

export function targetState(cmd: PartitionCommand): ArmState {
	return cmd === "disarm" ? ArmState.Disarmed : cmd === "armStay" ? ArmState.ArmedStay : ArmState.ArmedAway;
}

/**
 * Sends a command through the panel, falling back to Alarm.com. When it's unclear whether the panel
 * acted, its state is checked first so the command isn't sent twice.
 */
export async function commandWithFallback(
	local: LocalClient,
	partitionName: string | undefined,
	cmd: PartitionCommand,
	opts: { forceBypass?: boolean },
	cloud: () => Promise<void>,
	settleMs = SETTLE_MS,
): Promise<void> {
	try {
		const { partition } = await local.snapshot(partitionName).catch((e) => {
			throw new LocalError(String(e?.message ?? e), "notSent"); // only a read so far
		});
		await local.command(partition, cmd, opts);
	} catch (e) {
		if (!(e instanceof LocalError)) throw e;
		if (e.kind === "rejected") throw new AlarmError(e.message);
		if (e.kind === "uncertain") {
			await new Promise((r) => setTimeout(r, settleMs));
			const now = await local.snapshot(partitionName).catch(() => undefined);
			if (now?.desiredState === targetState(cmd)) return;
		}
		await cloud();
	}
}
