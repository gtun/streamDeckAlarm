import streamDeck from "@elgato/streamdeck";

import { ArmAwayKey, ArmStayKey, DisarmKey, SensorsKey, ToggleKey, ToggleSensorsKey } from "./actions";
import { popup } from "./popup";
import { alarm } from "./service";

// NB: do not raise the log level to "trace" — trace logging records every message between
// Stream Deck and the plugin, which would include your Alarm.com password in the log files.
streamDeck.logger.setLevel("info");

streamDeck.actions.registerAction(new DisarmKey());
streamDeck.actions.registerAction(new ArmStayKey());
streamDeck.actions.registerAction(new ArmAwayKey());
streamDeck.actions.registerAction(new ToggleKey());
streamDeck.actions.registerAction(new SensorsKey());
streamDeck.actions.registerAction(new ToggleSensorsKey());

popup.log = (msg) => streamDeck.logger.warn(`popup: ${msg}`);

type PiMessage =
	| { cmd: "getStatus" }
	| { cmd: "login"; username: string; password: string }
	| { cmd: "sendCode"; method: number }
	| { cmd: "verify"; method: number; code: string }
	| { cmd: "selectPartition"; id: string }
	| { cmd: "setLocal"; code: string }
	| { cmd: "clearLocal" }
	| { cmd: "refresh" }
	| { cmd: "logout" };

// Messages from the (shared) property inspector drive the login flow.
streamDeck.ui.onSendToPlugin(async (ev) => {
	const msg = ev.payload as unknown as PiMessage;
	switch (msg?.cmd) {
		case "getStatus":
			break;
		case "login":
			await alarm.loginWithCredentials(String(msg.username ?? ""), String(msg.password ?? ""));
			break;
		case "sendCode":
			await alarm.sendTwoFactorCode(Number(msg.method));
			break;
		case "verify":
			await alarm.verifyTwoFactor(Number(msg.method), String(msg.code ?? ""));
			break;
		case "selectPartition":
			await alarm.selectPartition(String(msg.id));
			break;
		case "setLocal":
			await alarm.setLocalCode(String(msg.code ?? ""));
			break;
		case "clearLocal":
			await alarm.clearLocal();
			break;
		case "refresh":
			await alarm.refresh().catch(() => undefined);
			break;
		case "logout":
			await alarm.logout();
			break;
	}
	await streamDeck.ui.sendToPropertyInspector({ type: "status", status: alarm.current });
});

streamDeck.connect().then(() => alarm.init());
