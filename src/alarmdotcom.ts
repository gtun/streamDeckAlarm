/**
 * Minimal client for Alarm.com's (unofficial) customer web API — the same API the
 * www.alarm.com web portal uses. Modeled on the open-source pyalarmdotcomajax library.
 *
 * No third-party dependencies: uses Node's built-in fetch with a tiny cookie jar.
 */

const DEFAULT_BASE = "https://www.alarm.com";
const USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

/** Cookie holding the "trusted device" token issued after a successful 2FA verification. */
export const MFA_COOKIE = "twoFactorAuthenticationId";

/** Alarm.com partition states (from Alarm.com's web client enums). */
export enum ArmState {
	Unknown = 0,
	Disarmed = 1,
	ArmedStay = 2,
	ArmedAway = 3,
	ArmedNight = 4,
	Hidden = 5,
}

/** Bit flags in `enabledTwoFactorTypes`. */
export enum OtpType {
	App = 1,
	Sms = 2,
	Email = 4,
}

export type PartitionCommand = "disarm" | "armStay" | "armAway";

/** Alarm.com sensor states (subset we care about). */
export enum SensorState {
	Unknown = 0,
	Closed = 1,
	Open = 2,
}

/** Sensor `deviceType` values that are door/window contacts: contact sensor, contact-shock sensor. */
const CONTACT_TYPES = new Set([1, 52]);

export type ContactSensor = {
	id: string;
	name: string;
	kind: "door" | "window";
	open: boolean;
	/** State is neither open nor closed (e.g. offline / trouble). Shown with the closed ones, flagged. */
	unknown: boolean;
	bypassed: boolean;
};

export type Partition = {
	id: string;
	name: string;
	state: ArmState;
	desiredState: ArmState;
};

export type TwoFactorChallenge = {
	methods: OtpType[];
	email?: string;
	sms?: string;
};

export type LoginResult = { ok: true } | { ok: false; twoFactor: TwoFactorChallenge };

export class AlarmError extends Error {
	constructor(
		message: string,
		readonly kind: "auth" | "session" | "twoFactor" | "locked" | "http" | "unexpected" = "unexpected",
		readonly status?: number,
	) {
		super(message);
		this.name = "AlarmError";
	}
}

type JsonApiResource = {
	id: string;
	type: string;
	attributes?: Record<string, any>;
	relationships?: Record<string, { data?: { id: string; type: string } | { id: string; type: string }[] | null }>;
};

/** Very small cookie jar — everything lives on *.alarm.com so domain/path scoping is ignored. */
class CookieJar {
	private readonly cookies = new Map<string, string>();

	get(name: string): string | undefined {
		return this.cookies.get(name);
	}

	set(name: string, value: string): void {
		this.cookies.set(name, value);
	}

	absorb(headers: Headers): void {
		for (const raw of headers.getSetCookie()) {
			const [pair, ...attrs] = raw.split(";");
			const eq = pair.indexOf("=");
			if (eq < 1) continue;
			const name = pair.slice(0, eq).trim();
			const value = pair.slice(eq + 1).trim();
			const expired = attrs.some((a) => {
				const [k, v] = a.split("=").map((s) => s?.trim());
				if (k?.toLowerCase() === "max-age") return Number(v) <= 0;
				if (k?.toLowerCase() === "expires") return Date.parse(v ?? "") < Date.now();
				return false;
			});
			if (expired || value === "") this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}

	header(): string {
		return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	}

	clear(keep: string[] = []): void {
		for (const k of [...this.cookies.keys()]) if (!keep.includes(k)) this.cookies.delete(k);
	}
}

export class AlarmClient {
	private readonly jar = new CookieJar();
	private identityId?: string;
	private loggedIn = false;
	private systemIds?: string[];
	private readonly base: string;
	private readonly apiBase: string;
	private readonly twoFactorBase: string;

	/**
	 * @param username Alarm.com username.
	 * @param password Alarm.com password.
	 * @param mfaCookie Previously obtained trusted-device token, if any.
	 * @param baseUrl Override for tests only.
	 */
	constructor(
		private readonly username: string,
		private readonly password: string,
		mfaCookie?: string,
		baseUrl: string = DEFAULT_BASE,
	) {
		if (mfaCookie) this.jar.set(MFA_COOKIE, mfaCookie);
		this.base = baseUrl;
		this.apiBase = `${baseUrl}/web/api`;
		this.twoFactorBase = `${this.apiBase}/engines/twoFactorAuthentication/twoFactorAuthentications`;
	}

	/** The trusted-device token, to be persisted so 2FA isn't requested again. */
	get mfaCookie(): string | undefined {
		return this.jar.get(MFA_COOKIE);
	}

	get isLoggedIn(): boolean {
		return this.loggedIn;
	}

	// ---------------------------------------------------------------- HTTP

	/** Performs a request, following redirects manually so every Set-Cookie is captured. */
	private async http(
		method: string,
		url: string,
		opts: { headers?: Record<string, string>; body?: string; ajax?: boolean } = {},
	): Promise<{ res: Response; url: string; text: string }> {
		let current = url;
		let currentMethod = method;
		let body = opts.body;
		for (let hop = 0; hop < 10; hop++) {
			const headers: Record<string, string> = {
				"User-Agent": USER_AGENT,
				Referer: `${this.base}/web/system/home`,
				...opts.headers,
			};
			const cookie = this.jar.header();
			if (cookie) headers.Cookie = cookie;
			const afg = this.jar.get("afg");
			if (opts.ajax && afg) headers.AjaxRequestUniqueKey = afg;

			const res = await fetch(current, {
				method: currentMethod,
				headers,
				body,
				redirect: "manual",
				signal: AbortSignal.timeout(20_000),
			});
			this.jar.absorb(res.headers);

			const location = res.headers.get("location");
			if (res.status >= 300 && res.status < 400 && location) {
				current = new URL(location, current).toString();
				if (res.status !== 307 && res.status !== 308) {
					currentMethod = "GET";
					body = undefined;
				}
				continue;
			}
			return { res, url: current, text: await res.text() };
		}
		throw new AlarmError("Too many redirects from Alarm.com", "unexpected");
	}

	/** JSON:API request. Maps Alarm.com error codes to {@link AlarmError} kinds. */
	private async api(method: "GET" | "POST", url: string, json?: unknown, accept = "application/vnd.api+json"): Promise<any> {
		const { res, text } = await this.http(method, url, {
			ajax: true,
			headers: {
				Accept: accept,
				...(json !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}),
			},
			body: json !== undefined ? JSON.stringify(json) : undefined,
		});

		let doc: any;
		try {
			doc = text ? JSON.parse(text) : {};
		} catch {
			// HTML instead of JSON almost always means we were bounced to the login page.
			this.loggedIn = false;
			throw new AlarmError("Alarm.com session expired", "session", res.status);
		}

		const errCode = Number(doc?.errors?.[0]?.status ?? doc?.errors?.[0]?.code ?? (res.ok ? 0 : res.status));
		if (errCode) {
			const detail = doc?.errors?.[0]?.detail ?? doc?.errors?.[0]?.title ?? res.statusText;
			if (errCode === 401 || errCode === 403) {
				this.loggedIn = false;
				throw new AlarmError(`Alarm.com session expired (${errCode})`, "session", errCode);
			}
			if (errCode === 409) throw new AlarmError("Two-factor authentication required", "twoFactor", errCode);
			if (errCode === 423) throw new AlarmError("Alarm.com account is locked", "locked", errCode);
			throw new AlarmError(`Alarm.com error ${errCode}${detail ? `: ${detail}` : ""}`, "http", errCode);
		}
		return doc;
	}

	// ---------------------------------------------------------------- Auth

	/**
	 * Logs in with username/password. If the account uses 2FA and this device isn't trusted yet,
	 * returns the challenge; call {@link sendTwoFactorCode} (SMS/email) then {@link verifyTwoFactor}.
	 */
	async login(): Promise<LoginResult> {
		if (!this.username || !this.password) throw new AlarmError("Username and password are required", "auth");
		this.loggedIn = false;
		this.jar.clear([MFA_COOKIE]);

		// 1. Load the login page to collect ASP.NET form state.
		const page = await this.http("GET", `${this.base}/login.aspx`, {
			headers: { Accept: "text/html,application/xhtml+xml,application/xml" },
		});
		const hidden = (name: string) => {
			const tag = page.text.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`, "i"))?.[0];
			return tag?.match(/value="([^"]*)"/i)?.[1] ?? "";
		};
		const viewState = hidden("__VIEWSTATE");
		if (!viewState) throw new AlarmError("Could not read the Alarm.com login page (layout may have changed)", "unexpected");

		// 2. Post the credentials.
		const form = new URLSearchParams({
			"ctl00$ContentPlaceHolder1$loginform$txtUserName": this.username,
			txtPassword: this.password,
			__VIEWSTATE: viewState,
			__VIEWSTATEGENERATOR: hidden("__VIEWSTATEGENERATOR"),
			__EVENTVALIDATION: hidden("__EVENTVALIDATION"),
			__PREVIOUSPAGE: hidden("__PREVIOUSPAGE"),
			__EVENTTARGET: "",
			__EVENTARGUMENT: "",
			__VIEWSTATEENCRYPTED: "",
			IsFromNewSite: "1",
			JavaScriptTest: "1",
		});
		const post = await this.http("POST", `${this.base}/web/Default.aspx`, {
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				Accept: "text/html,application/xhtml+xml,application/xml",
				Origin: this.base,
				Referer: `${this.base}/login.aspx`,
			},
			body: form.toString(),
		});
		if (/m=LockedOut/i.test(post.url)) throw new AlarmError("Alarm.com account is locked out", "locked");
		if (/m=login_fail/i.test(post.url) || /login\.aspx/i.test(post.url)) {
			throw new AlarmError("Alarm.com rejected the username or password", "auth");
		}

		// 3. Identify the user and check whether 2FA is needed for this device.
		const identities = await this.api("GET", `${this.apiBase}/identities`);
		const identity: JsonApiResource | undefined = identities?.data?.[0];
		if (!identity?.id) throw new AlarmError("Logged in, but Alarm.com returned no identity", "unexpected");
		this.identityId = identity.id;

		const mfa = (await this.api("GET", `${this.twoFactorBase}/${this.identityId}`))?.data?.attributes ?? {};
		if (mfa.showSuggestedSetup === true) {
			throw new AlarmError(
				"Alarm.com wants you to finish setting up two-factor authentication. Log in once at www.alarm.com, complete the setup, then try again.",
				"twoFactor",
			);
		}
		const mask = Number(mfa.enabledTwoFactorTypes ?? 0);
		const methods = [OtpType.App, OtpType.Sms, OtpType.Email].filter((t) => mask & t);
		if (mask > 0 && methods.length > 0 && mfa.isCurrentDeviceTrusted !== true) {
			return {
				ok: false,
				twoFactor: {
					methods,
					email: mfa.email ?? undefined,
					sms: mfa.smsMobileNumber?.mobileNumber ?? undefined,
				},
			};
		}

		this.loggedIn = true;
		return { ok: true };
	}

	/** Asks Alarm.com to send a one-time code by SMS or email (authenticator apps need no request). */
	async sendTwoFactorCode(method: OtpType): Promise<void> {
		if (!this.identityId) throw new AlarmError("Log in first", "auth");
		if (method === OtpType.App) return;
		const action = method === OtpType.Sms ? "sendTwoFactorAuthenticationCodeViaSms" : "sendTwoFactorAuthenticationCodeViaEmail";
		await this.api("POST", `${this.twoFactorBase}/${this.identityId}/${action}`, undefined, "application/json");
	}

	/** Verifies the one-time code and registers this device as trusted. Returns the trusted-device token. */
	async verifyTwoFactor(method: OtpType, code: string, deviceName: string): Promise<string> {
		if (!this.identityId) throw new AlarmError("Log in first", "auth");
		try {
			await this.api(
				"POST",
				`${this.twoFactorBase}/${this.identityId}/verifyTwoFactorCode`,
				{ code: code.trim(), typeOf2FA: method },
				"application/json",
			);
		} catch (e) {
			if (e instanceof AlarmError && e.status === 422) throw new AlarmError("That code was not accepted", "twoFactor", 422);
			throw e;
		}
		await this.api(
			"POST",
			`${this.twoFactorBase}/${this.identityId}/trustTwoFactorDevice`,
			{ deviceName },
			"application/json",
		);
		const token = this.mfaCookie;
		if (!token) throw new AlarmError("Code accepted, but Alarm.com did not issue a trusted-device token", "unexpected");
		this.loggedIn = true;
		return token;
	}

	// ---------------------------------------------------------------- Partitions

	/** Lists the partitions of the account's selected system(s), with their current state. */
	async getPartitions(): Promise<Partition[]> {
		const systems = await this.api("GET", `${this.apiBase}/systems/availableSystemItems`);
		const items: JsonApiResource[] = systems?.data ?? [];
		const selected = items.filter((s) => s.attributes?.isSelected);
		this.systemIds = (selected.length ? selected : items).map((s) => s.id);

		const partitionIds = await this.systemDeviceIds("devices/partition");
		return Promise.all(partitionIds.map((id) => this.getPartition(id)));
	}

	/** IDs of a device type (e.g. "devices/sensor"), read from the selected system(s)' relationships. */
	private async systemDeviceIds(type: string): Promise<string[]> {
		if (!this.systemIds) await this.getPartitions();
		const ids: string[] = [];
		for (const sysId of this.systemIds ?? []) {
			const sys: JsonApiResource | undefined = (await this.api("GET", `${this.apiBase}/systems/systems/${encodeURIComponent(sysId)}`))?.data;
			for (const rel of Object.values(sys?.relationships ?? {})) {
				const list = Array.isArray(rel?.data) ? rel.data : rel?.data ? [rel.data] : [];
				for (const r of list) if (r.type === type && !ids.includes(r.id)) ids.push(r.id);
			}
		}
		return ids;
	}

	/**
	 * Door/window (contact) sensors with their open/closed state. Alarm.com doesn't distinguish
	 * doors from windows, so `kind` is guessed from the sensor's name.
	 */
	async getContactSensors(): Promise<ContactSensor[]> {
		const ids = await this.systemDeviceIds("devices/sensor");
		if (ids.length === 0) return [];
		const query = ids.map((id) => `ids[]=${encodeURIComponent(id)}`).join("&");
		const doc = await this.api("GET", `${this.apiBase}/devices/sensors?${query}`);
		const items: JsonApiResource[] = Array.isArray(doc?.data) ? doc.data : doc?.data ? [doc.data] : [];
		return items
			.filter((s) => CONTACT_TYPES.has(Number(s.attributes?.deviceType)))
			.map((s) => {
				const a = s.attributes ?? {};
				const name = String(a.description || a.name || `Sensor ${s.id}`).trim();
				const state = Number(a.state ?? 0);
				return {
					id: s.id,
					name,
					kind: /window|wndw/i.test(name) ? "window" : "door",
					open: state === SensorState.Open,
					unknown: state !== SensorState.Open && state !== SensorState.Closed,
					bypassed: a.isBypassed === true,
				} satisfies ContactSensor;
			})
			.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
	}

	async getPartition(id: string): Promise<Partition> {
		const data: JsonApiResource | undefined = (await this.api("GET", `${this.apiBase}/devices/partitions/${encodeURIComponent(id)}`))?.data;
		if (!data) throw new AlarmError(`Partition ${id} not found`, "unexpected");
		const a = data.attributes ?? {};
		return {
			id: data.id,
			name: a.description || a.name || `Partition ${a.partitionId ?? data.id}`,
			state: Number(a.state ?? 0),
			desiredState: Number(a.desiredState ?? a.state ?? 0),
		};
	}

	/** Sends disarm / armStay / armAway to a partition. */
	async command(id: string, cmd: PartitionCommand, opts: { forceBypass?: boolean } = {}): Promise<void> {
		const url = `${this.apiBase}/devices/partitions/${encodeURIComponent(id)}/${cmd}`;
		if (cmd === "disarm") {
			await this.api("POST", url, { statePollOnly: false });
			return;
		}
		const body = { statePollOnly: false, forceBypass: !!opts.forceBypass, noEntryDelay: false, silentArming: false };
		try {
			await this.api("POST", url, body);
		} catch (e) {
			// Alarm.com sometimes answers 422 when forceBypass is set but nothing needs bypassing.
			if (body.forceBypass && e instanceof AlarmError && e.status === 422) {
				await this.api("POST", url, { ...body, forceBypass: false });
				return;
			}
			throw e;
		}
	}
}

export function stateLabel(state: ArmState): string {
	switch (state) {
		case ArmState.Disarmed:
			return "Disarmed";
		case ArmState.ArmedStay:
			return "Armed Stay";
		case ArmState.ArmedAway:
			return "Armed Away";
		case ArmState.ArmedNight:
			return "Armed Night";
		case ArmState.Hidden:
			return "Armed";
		default:
			return "Unknown";
	}
}

export function isArmed(state: ArmState): boolean {
	return state >= ArmState.ArmedStay && state <= ArmState.Hidden;
}
