import streamDeck from "@elgato/streamdeck";
import os from "node:os";

import { AlarmClient, AlarmError, ArmState, type ContactSensor, OtpType, type Partition, type PartitionCommand } from "./alarmdotcom";
import { commandWithFallback, LocalClient, targetState } from "./local";

/** Persisted in Stream Deck's plugin-wide (global) settings. Never sent to the property inspector. */
export type GlobalSettings = {
	username?: string;
	password?: string;
	mfaCookie?: string;
	partitionId?: string;
	/** Connection code for the optional local panel service (contains its access token). */
	localCode?: string;
};

export type Phase = "loggedOut" | "connecting" | "twoFactor" | "ready" | "error";

/** Snapshot sent to buttons and to the property inspector (no secrets). */
export type Status = {
	phase: Phase;
	message?: string;
	username?: string;
	partitions: { id: string; name: string }[];
	partitionId?: string;
	twoFactor?: { methods: OtpType[]; email?: string; sms?: string };
	state: ArmState;
	desiredState: ArmState;
	updatedAt?: number;
	/** Door/window sensors; undefined until first fetched. */
	sensors?: ContactSensor[];
	sensorsUpdatedAt?: number;
	/** Set when a local panel connection is configured. */
	local?: { connected: boolean; message?: string };
};

/** The phase as the keys see it: a working local panel connection needs no Alarm.com login. */
export const keyPhase = (s: Status): Phase => (s.local?.connected ? "ready" : s.phase);

const LIVE_POLL_MS = 30_000; // while a Toggle key is visible
const IDLE_POLL_MS = 4 * 60_000; // keep the session warm otherwise
const FAST_POLL_MS = 3_000; // right after a command, until the panel settles
const FAST_POLL_MAX = 30;

const log = () => streamDeck.logger.createScope("alarm");

class AlarmService {
	private settings: GlobalSettings = {};
	private client?: AlarmClient;
	private local?: LocalClient;
	private connecting?: Promise<void>;
	private status: Status = { phase: "loggedOut", partitions: [], state: ArmState.Unknown, desiredState: ArmState.Unknown };
	private readonly listeners = new Set<(s: Status) => void>();
	private liveViewers = 0;
	private sensorViewers = 0;
	private pollTimer?: NodeJS.Timeout;
	private fastPolls = 0;
	private pollInFlight = false;

	// ------------------------------------------------------------ lifecycle

	async init(): Promise<void> {
		this.settings = (await streamDeck.settings.getGlobalSettings<GlobalSettings>()) ?? {};
		this.update({ username: this.settings.username, partitionId: this.settings.partitionId });
		if (this.settings.username && this.settings.password) {
			this.connect().catch(() => undefined);
		}
		if (this.settings.localCode) this.useLocal(this.settings.localCode);
		this.schedulePoll();
		if (this.local) this.poll();
	}

	get current(): Status {
		return this.status;
	}

	subscribe(fn: (s: Status) => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	/** Toggle keys call this so the panel state is polled frequently while they're on screen. */
	addLiveViewer(): void {
		this.liveViewers++;
		this.schedulePoll();
		if (this.liveViewers === 1 && keyPhase(this.status) === "ready") this.poll();
	}

	removeLiveViewer(): void {
		this.liveViewers = Math.max(0, this.liveViewers - 1);
		this.schedulePoll();
	}

	/** Sensor keys call this so door/window state is polled (at the live rate) while they're on screen. */
	addSensorViewer(): void {
		this.sensorViewers++;
		this.addLiveViewer();
		if (this.sensorViewers === 1 && keyPhase(this.status) === "ready") this.refreshSensors().catch(() => undefined);
	}

	removeSensorViewer(): void {
		this.sensorViewers = Math.max(0, this.sensorViewers - 1);
		this.removeLiveViewer();
	}

	async refreshSensors(): Promise<ContactSensor[]> {
		if (await this.refreshLocal()) return this.status.sensors ?? [];
		const sensors = await this.withSession((c) => c.getContactSensors());
		this.update({ sensors, sensorsUpdatedAt: Date.now() });
		return sensors;
	}

	private update(patch: Partial<Status>): void {
		this.status = { ...this.status, ...patch };
		for (const fn of this.listeners) {
			try {
				fn(this.status);
			} catch (e) {
				log().error(`listener failed: ${e}`);
			}
		}
		streamDeck.ui.sendToPropertyInspector({ type: "status", status: this.status }).catch(() => undefined);
	}

	private async save(patch: Partial<GlobalSettings>): Promise<void> {
		this.settings = { ...this.settings, ...patch };
		await streamDeck.settings.setGlobalSettings(this.settings);
	}

	// ------------------------------------------------------------ local panel connection

	private useLocal(code: string): void {
		try {
			this.local = new LocalClient(code);
			this.update({ local: { connected: false } });
		} catch (e) {
			this.local = undefined;
			this.update({ local: { connected: false, message: errText(e) } });
		}
	}

	async setLocalCode(code: string): Promise<void> {
		this.useLocal(code);
		if (!this.local) return;
		await this.save({ localCode: code.trim() });
		await this.refreshLocal();
	}

	async clearLocal(): Promise<void> {
		this.local = undefined;
		await this.save({ localCode: undefined });
		this.update({ local: undefined });
	}

	private get partitionName(): string | undefined {
		return this.status.partitions.find((p) => p.id === this.status.partitionId)?.name;
	}

	/** Updates state and sensors from the panel. False if there's no working local connection. */
	private async refreshLocal(): Promise<boolean> {
		const local = this.local;
		if (!local) return false;
		try {
			const { state, desiredState, sensors } = await local.snapshot(this.partitionName);
			if (this.local !== local) return false;
			const now = Date.now();
			this.update({ state, desiredState, sensors, updatedAt: now, sensorsUpdatedAt: now, local: { connected: true } });
			return true;
		} catch (e) {
			if (this.local === local) {
				if (this.status.local?.connected) log().warn(`local connection lost: ${errText(e)}`);
				this.update({ local: { connected: false, message: errText(e) } });
			}
			return false;
		}
	}

	async announceSensors(): Promise<void> {
		if (!this.local) throw new AlarmError("Reading aloud needs the local panel connection");
		await this.local.announce();
	}

	// ------------------------------------------------------------ auth flow (driven by the property inspector)

	async loginWithCredentials(username: string, password: string): Promise<void> {
		username = username.trim();
		if (!username || !password) {
			this.update({ phase: "error", message: "Enter your Alarm.com username and password." });
			return;
		}
		// A different account invalidates the trusted-device token and partition choice.
		const sameUser = username.toLowerCase() === this.settings.username?.toLowerCase();
		await this.save({
			username,
			password,
			mfaCookie: sameUser ? this.settings.mfaCookie : undefined,
			partitionId: sameUser ? this.settings.partitionId : undefined,
		});
		this.client = undefined;
		this.update({ username });
		await this.connect().catch(() => undefined);
	}

	async sendTwoFactorCode(method: OtpType): Promise<void> {
		if (!this.client || this.status.phase !== "twoFactor") return;
		try {
			await this.client.sendTwoFactorCode(method);
			const where = method === OtpType.Sms ? "by text message" : "by email";
			this.update({ message: `Code sent ${where}. Enter it below.` });
		} catch (e) {
			this.update({ message: `Couldn't send code: ${errText(e)}` });
		}
	}

	async verifyTwoFactor(method: OtpType, code: string): Promise<void> {
		if (!this.client || this.status.phase !== "twoFactor") return;
		try {
			this.update({ message: "Verifying code…" });
			const token = await this.client.verifyTwoFactor(method, code, `Stream Deck (${os.hostname()})`);
			await this.save({ mfaCookie: token });
			await this.afterLogin();
		} catch (e) {
			this.update({ message: errText(e) });
		}
	}

	async logout(): Promise<void> {
		this.client = undefined;
		this.connecting = undefined;
		// Keep the username for convenience; forget the password, device token, and partition.
		await this.save({ password: undefined, mfaCookie: undefined, partitionId: undefined });
		this.update({
			phase: "loggedOut",
			message: undefined,
			partitions: [],
			partitionId: undefined,
			twoFactor: undefined,
			sensors: undefined,
			state: ArmState.Unknown,
			desiredState: ArmState.Unknown,
		});
	}

	async selectPartition(id: string): Promise<void> {
		if (!this.status.partitions.some((p) => p.id === id)) return;
		await this.save({ partitionId: id });
		this.update({ partitionId: id, state: ArmState.Unknown, desiredState: ArmState.Unknown });
		this.poll();
	}

	/** Logs in (deduplicated). Resolves when ready; rejects if 2FA or credentials are needed. */
	private connect(): Promise<void> {
		this.connecting ??= this.doConnect().finally(() => (this.connecting = undefined));
		return this.connecting;
	}

	private async doConnect(): Promise<void> {
		const { username, password, mfaCookie } = this.settings;
		if (!username || !password) {
			this.update({ phase: "loggedOut", message: undefined });
			throw new AlarmError("Not logged in — open the button's settings to log in", "auth");
		}
		this.update({ phase: "connecting", message: "Logging in to Alarm.com…" });
		const client = new AlarmClient(username, password, mfaCookie);
		this.client = client;
		try {
			const result = await client.login();
			if (!result.ok) {
				this.update({
					phase: "twoFactor",
					twoFactor: result.twoFactor,
					message: "Alarm.com needs a verification code for this device.",
				});
				throw new AlarmError("Two-factor verification needed — open the button's settings", "twoFactor");
			}
			await this.afterLogin();
		} catch (e) {
			if (this.status.phase !== "twoFactor") {
				// Wrong password / locked account: stop and wait for the user, so we never hammer
				// Alarm.com with bad credentials (which could lock the account).
				const fatal = e instanceof AlarmError && (e.kind === "auth" || e.kind === "locked");
				if (fatal) this.client = undefined;
				this.update({ phase: "error", message: errText(e) });
			}
			throw e;
		}
	}

	private async afterLogin(): Promise<void> {
		const client = this.client!;
		if (client.mfaCookie && client.mfaCookie !== this.settings.mfaCookie) await this.save({ mfaCookie: client.mfaCookie });

		const partitions = await client.getPartitions();
		if (partitions.length === 0) throw new AlarmError("No alarm partitions found on this account", "unexpected");
		const chosen = partitions.find((p) => p.id === this.settings.partitionId) ?? partitions[0];
		if (chosen.id !== this.settings.partitionId) await this.save({ partitionId: chosen.id });

		this.update({
			phase: "ready",
			message: undefined,
			twoFactor: undefined,
			partitions: partitions.map((p) => ({ id: p.id, name: p.name })),
			partitionId: chosen.id,
		});
		if (!this.status.local?.connected) this.applyPartition(chosen);
		log().info(`logged in; ${partitions.length} partition(s)`);
	}

	/** Runs an API call, logging in first if needed and re-logging in once if the session expired. */
	private async withSession<T>(fn: (c: AlarmClient) => Promise<T>): Promise<T> {
		if (this.status.phase === "twoFactor") throw new AlarmError("Two-factor verification needed — open the button's settings", "twoFactor");
		if (this.status.phase === "error" && !this.client) throw new AlarmError(this.status.message ?? "Login failed", "auth");
		if (!this.client?.isLoggedIn) await this.connect();
		try {
			return await fn(this.client!);
		} catch (e) {
			if (e instanceof AlarmError && e.kind === "session") {
				log().info("session expired; logging in again");
				await this.connect();
				return await fn(this.client!);
			}
			throw e;
		}
	}

	// ------------------------------------------------------------ state

	private applyPartition(p: Partition): void {
		this.update({ state: p.state, desiredState: p.desiredState, updatedAt: Date.now() });
	}

	async refresh(): Promise<void> {
		if (!(await this.refreshLocal())) await this.refreshCloud();
	}

	private async refreshCloud(): Promise<void> {
		const id = this.status.partitionId;
		if (!id) {
			await this.withSession(async () => undefined);
			return;
		}
		const p = await this.withSession((c) => c.getPartition(id));
		this.applyPartition(p);
	}

	async command(cmd: PartitionCommand, opts: { forceBypass?: boolean } = {}): Promise<void> {
		const cloud = () =>
			this.withSession(async (c) => {
				const id = this.status.partitionId;
				if (!id) throw new AlarmError("No partition selected", "unexpected");
				await c.command(id, cmd, opts);
			});
		if (this.local) await commandWithFallback(this.local, this.partitionName, cmd, opts, cloud);
		else await cloud();
		this.update({ desiredState: targetState(cmd) });
		this.fastPolls = FAST_POLL_MAX;
		this.schedulePoll(FAST_POLL_MS);
	}

	private schedulePoll(delay?: number): void {
		clearTimeout(this.pollTimer);
		const ms = delay ?? (this.fastPolls > 0 ? FAST_POLL_MS : this.liveViewers > 0 ? LIVE_POLL_MS : IDLE_POLL_MS);
		this.pollTimer = setTimeout(() => this.poll(), ms);
	}

	private async poll(): Promise<void> {
		if (this.pollInFlight) return;
		this.pollInFlight = true;
		try {
			// Only poll when we have a usable session or can transparently re-establish one.
			const canPoll = this.status.phase === "ready" || (this.status.phase === "error" && !!this.client);
			if (await this.refreshLocal()) {
				// Keep retrying the Alarm.com login in the background so it's there as a fallback.
				if (this.status.phase === "error" && this.client) this.connect().catch(() => undefined);
			} else if (canPoll) {
				await this.refreshCloud();
				if (this.sensorViewers > 0 && this.fastPolls === 0) await this.refreshSensors();
				if (this.status.phase !== "ready") this.update({ phase: "ready", message: undefined });
			}
			if (this.fastPolls > 0) {
				this.fastPolls--;
				if (this.status.state === this.status.desiredState) this.fastPolls = 0;
			}
		} catch (e) {
			log().warn(`poll failed: ${errText(e)}`);
			this.fastPolls = 0;
		} finally {
			this.pollInFlight = false;
			this.schedulePoll();
		}
	}
}

export function errText(e: unknown): string {
	if (e instanceof AlarmError) return e.message;
	if (e instanceof Error) {
		if (e.name === "TimeoutError") return "Alarm.com didn't respond in time";
		return e.message;
	}
	return String(e);
}

export const alarm = new AlarmService();
