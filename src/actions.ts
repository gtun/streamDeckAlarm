import streamDeck, {
	action,
	type KeyAction,
	type KeyDownEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { ArmState, isArmed, type PartitionCommand, stateLabel } from "./alarmdotcom";
import { COLORS, type IconName, keyImage, type KeyImage } from "./images";
import { popup, sensorPanelXaml } from "./popup";
import { alarm, errText, keyPhase, type Status } from "./service";

/** Per-key settings, edited in the property inspector. */
export type KeySettings = {
	forceBypass?: boolean;
	/** Doors and windows key: how long the panel stays up, in milliseconds. */
	popupTimeoutMs?: number;
	/** Doors and windows key: the panel also reads the open ones aloud (needs the local connection). */
	readAloud?: boolean;
};

const CONFIRM_MS = 3000;
const FLASH_MS = 2500;

type Pending = { timer: NodeJS.Timeout; cmd: PartitionCommand };

/**
 * Base for all alarm keys: first tap arms a confirmation ("Tap again"), a second tap within
 * {@link CONFIRM_MS} executes the command.
 */
abstract class AlarmKey extends SingletonAction<KeySettings> {
	private readonly pending = new Map<string, Pending>();
	private readonly busy = new Set<string>();
	private readonly flashing = new Map<string, NodeJS.Timeout>();
	private unsubscribe?: () => void;

	/** The image for the key's resting state. */
	protected abstract idle(status: Status): KeyImage;
	/** Which command a press would send right now (undefined = nothing sensible to do). */
	protected abstract commandFor(status: Status): PartitionCommand | undefined;

	protected get keys(): KeyAction<KeySettings>[] {
		return [...this.actions].filter((a): a is KeyAction<KeySettings> => a.isKey());
	}

	override async onWillAppear(ev: WillAppearEvent<KeySettings>): Promise<void> {
		this.unsubscribe ??= alarm.subscribe(() => this.renderAll());
		if (ev.action.isKey()) await this.render(ev.action);
	}

	override onWillDisappear(ev: WillDisappearEvent<KeySettings>): void {
		this.cancelPending(ev.action.id);
		if (this.keys.filter((k) => k.id !== ev.action.id).length === 0) {
			this.unsubscribe?.();
			this.unsubscribe = undefined;
		}
	}

	override async onKeyDown(ev: KeyDownEvent<KeySettings>): Promise<void> {
		const key = ev.action;
		const id = key.id;
		if (this.busy.has(id)) return;

		const status = alarm.current;
		const phase = keyPhase(status);
		if (phase === "loggedOut" || phase === "twoFactor" || (phase === "error" && !status.partitionId)) {
			await this.flash(key, { icon: "key", color: COLORS.pending, lines: ["Open", "settings"] });
			await key.showAlert();
			return;
		}

		const armed = this.pending.get(id);
		if (!armed) {
			const cmd = this.commandFor(status);
			if (!cmd) {
				await this.flash(key, { icon: "question", color: COLORS.neutral, lines: ["State", "unknown"] });
				alarm.refresh().catch(() => undefined);
				return;
			}
			const timer = setTimeout(() => {
				this.pending.delete(id);
				this.render(key);
			}, CONFIRM_MS);
			this.pending.set(id, { timer, cmd });
			await this.render(key);
			return;
		}

		// Second tap: execute.
		this.cancelPending(id);
		this.busy.add(id);
		await key.setImage(keyImage({ icon: "hourglass", color: COLORS.pending, lines: ["Sending…"] }));
		try {
			const opts = armed.cmd === "disarm" ? {} : { forceBypass: !!ev.payload.settings.forceBypass };
			await alarm.command(armed.cmd, opts);
			this.busy.delete(id);
			await key.showOk();
			await this.render(key);
		} catch (e) {
			this.busy.delete(id);
			const msg = errText(e);
			streamDeck.logger.warn(`${armed.cmd} failed: ${msg}`);
			await this.flash(key, { icon: "alert", color: COLORS.away, lines: ["Failed", shortReason(msg)] });
			await key.showAlert();
		}
	}

	private cancelPending(id: string): void {
		const p = this.pending.get(id);
		if (p) clearTimeout(p.timer);
		this.pending.delete(id);
	}

	/** Shows a temporary image, then returns to the normal rendering. */
	private async flash(key: KeyAction<KeySettings>, img: KeyImage): Promise<void> {
		clearTimeout(this.flashing.get(key.id));
		await key.setImage(keyImage(img));
		this.flashing.set(
			key.id,
			setTimeout(() => {
				this.flashing.delete(key.id);
				this.render(key);
			}, FLASH_MS),
		);
	}

	private renderAll(): void {
		for (const key of this.keys) this.render(key).catch(() => undefined);
	}

	protected async render(key: KeyAction<KeySettings>): Promise<void> {
		if (this.busy.has(key.id) || this.flashing.has(key.id)) return;
		const status = alarm.current;
		const pending = this.pending.get(key.id);
		let img: KeyImage;
		if (pending) {
			const color = commandColor(pending.cmd);
			img = { icon: commandIcon(pending.cmd), color, lines: ["Tap again", commandVerb(pending.cmd)], ring: color };
		} else {
			img = this.idle(status);
		}
		await key.setImage(keyImage(img));
	}
}

// ---------------------------------------------------------------- set buttons

abstract class SetStateKey extends AlarmKey {
	protected abstract readonly cmd: PartitionCommand;
	protected abstract readonly label: string[];

	protected idle(status: Status): KeyImage {
		const needsSetup = ["loggedOut", "twoFactor"].includes(keyPhase(status));
		return {
			icon: commandIcon(this.cmd),
			color: needsSetup ? COLORS.neutral : commandColor(this.cmd),
			lines: needsSetup ? [this.label.join(" "), "Not logged in"] : this.label,
		};
	}

	protected commandFor(): PartitionCommand {
		return this.cmd;
	}
}

@action({ UUID: "com.gtun.alarmdotcom.disarm" })
export class DisarmKey extends SetStateKey {
	protected readonly cmd = "disarm";
	protected readonly label = ["Disarm"];
}

@action({ UUID: "com.gtun.alarmdotcom.armstay" })
export class ArmStayKey extends SetStateKey {
	protected readonly cmd = "armStay";
	protected readonly label = ["Arm Stay"];
}

@action({ UUID: "com.gtun.alarmdotcom.armaway" })
export class ArmAwayKey extends SetStateKey {
	protected readonly cmd = "armAway";
	protected readonly label = ["Arm Away"];
}

// ---------------------------------------------------------------- toggle (live state)

@action({ UUID: "com.gtun.alarmdotcom.toggle" })
export class ToggleKey extends AlarmKey {
	override async onWillAppear(ev: WillAppearEvent<KeySettings>): Promise<void> {
		alarm.addLiveViewer();
		await super.onWillAppear(ev);
	}

	override onWillDisappear(ev: WillDisappearEvent<KeySettings>): void {
		alarm.removeLiveViewer();
		super.onWillDisappear(ev);
	}

	protected commandFor(status: Status): PartitionCommand | undefined {
		// Act on where the panel is heading, so a second toggle while arming cancels it.
		const s = status.desiredState !== ArmState.Unknown ? status.desiredState : status.state;
		if (s === ArmState.Disarmed) return "armStay";
		if (isArmed(s)) return "disarm";
		return undefined;
	}

	protected idle(status: Status): KeyImage {
		switch (keyPhase(status)) {
			case "loggedOut":
			case "twoFactor":
				return { icon: "key", color: COLORS.neutral, lines: ["Alarm", "Not logged in"] };
			case "connecting":
				if (status.state === ArmState.Unknown) return { icon: "hourglass", color: COLORS.neutral, lines: ["Connecting…"] };
				break;
			case "error":
				if (status.state === ArmState.Unknown) return { icon: "alert", color: COLORS.away, lines: ["Alarm", "Offline"] };
				break;
		}

		const { state, desiredState } = status;
		if (desiredState !== ArmState.Unknown && desiredState !== state) {
			return {
				icon: "hourglass",
				color: COLORS.pending,
				lines: [desiredState === ArmState.Disarmed ? "Disarming…" : "Arming…", stateLabel(desiredState)],
			};
		}
		if (state === ArmState.Disarmed) return { icon: "shieldDisarmed", color: COLORS.disarm, lines: ["Disarmed"] };
		if (state === ArmState.ArmedStay || state === ArmState.ArmedNight) {
			return { icon: "shieldStay", color: COLORS.stay, lines: [stateLabel(state)] };
		}
		if (isArmed(state)) return { icon: "shieldAway", color: COLORS.away, lines: [stateLabel(state)] };
		return { icon: "question", color: COLORS.neutral, lines: ["Alarm", "Unknown"] };
	}
}

// ---------------------------------------------------------------- door/window sensors

const POPUP_MS = { default: 3000, min: 500, max: 600_000 };
const popupTimeout = (s: KeySettings): number => {
	const ms = Math.round(Number(s.popupTimeoutMs));
	return Number.isFinite(ms) && ms > 0 ? Math.min(POPUP_MS.max, Math.max(POPUP_MS.min, ms)) : POPUP_MS.default;
};
const STALE_OK_MS = 2 * 60_000;

/** Shows door/window status on the key; a press opens (or closes) the on-screen panel. */
@action({ UUID: "com.gtun.alarmdotcom.sensors" })
export class SensorsKey extends SingletonAction<KeySettings> {
	private unsubscribe?: () => void;
	private busy = false;

	override async onWillAppear(ev: WillAppearEvent<KeySettings>): Promise<void> {
		alarm.addSensorViewer();
		popup.warmUp();
		this.unsubscribe ??= alarm.subscribe(() => this.renderAll());
		if (ev.action.isKey()) await ev.action.setImage(keyImage(this.idle(alarm.current)));
	}

	override onWillDisappear(): void {
		alarm.removeSensorViewer();
	}

	override async onKeyDown(ev: KeyDownEvent<KeySettings>): Promise<void> {
		const key = ev.action;
		const { readAloud } = ev.payload.settings;
		if (!popup.supported && !readAloud) {
			await key.showAlert();
			return;
		}
		if (popup.isOpen) {
			popup.close();
			return;
		}
		if (this.busy) return;
		this.busy = true;
		try {
			const status = alarm.current;
			if (["loggedOut", "twoFactor"].includes(keyPhase(status))) {
				await key.showAlert();
				return;
			}
			if (readAloud) {
				alarm.announceSensors().catch((e) => {
					streamDeck.logger.warn(`read aloud failed: ${errText(e)}`);
					key.showAlert().catch(() => undefined);
				});
			}
			if (!popup.supported) return;
			let sensors = status.sensors;
			let stale = false;
			try {
				sensors = await alarm.refreshSensors(); // always show fresh data
			} catch (e) {
				streamDeck.logger.warn(`sensor refresh failed: ${errText(e)}`);
				const age = Date.now() - (status.sensorsUpdatedAt ?? 0);
				if (!sensors || age > STALE_OK_MS * 5) {
					await key.showAlert();
					return;
				}
				stale = true;
			}
			popup.show(sensorPanelXaml(sensors, new Date(stale ? status.sensorsUpdatedAt! : Date.now()), { stale }), popupTimeout(ev.payload.settings));
		} finally {
			this.busy = false;
		}
	}

	private renderAll(): void {
		for (const a of this.actions) if (a.isKey()) a.setImage(keyImage(this.idle(alarm.current))).catch(() => undefined);
	}

	private idle(status: Status): KeyImage {
		if (["loggedOut", "twoFactor"].includes(keyPhase(status))) {
			return { icon: "sensors", color: COLORS.neutral, lines: ["Sensors", "Not logged in"] };
		}
		const sensors = status.sensors;
		const fresh = Date.now() - (status.sensorsUpdatedAt ?? 0) < STALE_OK_MS * 5;
		if (!sensors || !fresh) return { icon: "sensors", color: COLORS.neutral, lines: ["Doors and", "windows"] };
		if (sensors.length === 0) return { icon: "sensors", color: COLORS.neutral, lines: ["No sensors"] };
		const open = sensors.filter((s) => s.open).length;
		if (open === 0) return { icon: "door", color: COLORS.disarm, lines: ["All closed"] };
		if (open === sensors.length) return { icon: "doorOpen", color: COLORS.away, lines: ["All open"] };
		return { icon: "door", color: COLORS.pending, big: String(open), lines: ["open"] };
	}
}

// ---------------------------------------------------------------- helpers

function commandIcon(cmd: PartitionCommand): IconName {
	return cmd === "disarm" ? "shieldDisarmed" : cmd === "armStay" ? "shieldStay" : "shieldAway";
}

function commandColor(cmd: PartitionCommand): string {
	return cmd === "disarm" ? COLORS.disarm : cmd === "armStay" ? COLORS.stay : COLORS.away;
}

function commandVerb(cmd: PartitionCommand): string {
	return cmd === "disarm" ? "to Disarm" : cmd === "armStay" ? "to Arm Stay" : "to Arm Away";
}

function shortReason(msg: string): string {
	if (/session|log ?in|password|two-factor|verification/i.test(msg)) return "Login issue";
	if (/respond|timeout|fetch failed|network/i.test(msg)) return "No response";
	if (/bypass|open|fault|422/i.test(msg)) return "Sensor open?";
	return "See logs";
}
