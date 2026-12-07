# Alarm.com for Stream Deck

Stream Deck keys for your Alarm.com security system:

> [!WARNING]
> **Unofficial, and use at your own risk.** This plugin controls a real security system. Read this first:
>
> - **Not affiliated** with, endorsed by or supported by Alarm.com or Elgato. "Alarm.com" and "Stream Deck" are their owners' trademarks.
> - **Unofficial API.** It uses Alarm.com's private web API, which can change or break without notice. Alarm.com's terms of service may not allow third-party clients, so check them yourself.
> - **Written with AI.** This project was coded with [Claude Code](https://claude.com/claude-code), Anthropic's AI coding assistant. It was reviewed and tested on one home system, not audited.
> - **Don't depend on it.** Always confirm your alarm's state in the official Alarm.com app or on your keypad. Don't rely on this plugin for your safety or anyone else's.
> - **Your password is stored on your computer** so the plugin can log in again by itself. See [Where your credentials go](#where-your-credentials-go).
>
> It's provided as is, with no warranty. See [LICENSE](LICENSE).

| Key | What it does |
| --- | --- |
| **Disarm** | Disarms the system. |
| **Arm Stay** | Arms in Stay mode. |
| **Arm Away** | Arms in Away mode. |
| **Toggle (Disarm / Stay)** | Shows the live state: green shield with a dash = Disarmed, orange shield with a person = Armed Stay, red shield with a check = Armed Away, amber hourglass = arming/disarming. Switches Disarmed → Armed Stay, or any armed mode → Disarmed. |
| **Doors and windows** | Shows *All closed* (green), the number open (amber) or *All open* (red). Press it to show the full list on your monitor. |
| **Toggle + Doors and windows** | The two keys above in one. Shows the alarm state like the Toggle, with a corner badge: a green check when everything's closed, or the number open (amber). Press once to show the door/window list; double-press (second press within half a second) to switch Disarmed → Armed Stay, or any armed mode → Disarmed (the list closes when it does). |

**Every alarm key needs two taps.** The first tap shows *Tap again*, and the second tap within 3 seconds sends the command. Stream Deck shows ✔ when Alarm.com accepts it, or ⚠ with a short reason if it fails.

The arm keys and both toggle keys each have a **Bypass open sensors** checkbox in their settings. Leave it off and Alarm.com refuses to arm while a door or window is open. Turn it on and it arms anyway, ignoring that sensor until you disarm.

### Doors and windows panel

Pressing the **Doors and windows** key (or a single press on **Toggle + Doors and windows**) fetches fresh sensor states and shows a small always-on-top panel on your main screen (top-right by default; each key can pick a different corner, edge or the center, and how far from the edge):

- **All closed:** a single "Everything's closed" message.
- **All open:** a single "Everything's open" message.
- **Some open:** two columns, *Open* and *Closed*.

The panel closes after 3 seconds (change **Close after** in the key's settings, in milliseconds, from 500 to 600000), when you press Esc or click it, or when you press the key again. Sensors marked *bypassed* or *status unknown* (offline or in trouble) are labelled. If Alarm.com can't be reached, the panel shows the last known state with a "Couldn't refresh" warning.

Limitations:

- **Windows only.** The panel is drawn by a small PowerShell/WPF helper (`popup/popup.ps1`) that the plugin keeps running in the background.
- **No "open for N minutes".** Alarm.com's sensor data has no time-of-change field.
- **Door vs. window is guessed from the name.** Alarm.com reports both as the same "contact sensor" type, so any sensor with "window" in its name gets the window icon.
- **Door and window sensors only.** Motion, glass-break, smoke and other sensors aren't shown.

The key's count refreshes every 30 seconds while it's on screen.

### Local panel connection (optional, Qolsys panels)

With a Qolsys panel, the keys can talk to it over your home network. They then work without internet, and Alarm.com is the fallback. It also adds **Read open sensors aloud** to the Doors and windows keys: the panel says which ones are open when you press it.

It needs an always-on Linux machine with Docker on the panel's network, and the panel's installer or dealer code. It's been tested on one IQ Panel 4.

1. Copy `local-service/` to that machine, copy `.env.example` to `.env`, fill it in, and run `mkdir data && chmod 600 .env && docker compose up -d --build`. The container runs as user 1000, which must own `data`.
2. On the panel, go to **Settings > Advanced Settings > Wifi devices > IQ Remote** and press **Pair**.
3. Back up `data/`. The panel issues one certificate per remote, and losing it may mean you can't pair again.
4. Run `docker compose exec local-alarm python server.py code` and paste the result into **Local panel connection** in any key's settings. Treat that code like a password: it can disarm your alarm.

Good to know:

- Give the panel a fixed IP address in your router.
- If the panel's **Auto Bypass** is on, arming locally skips open sensors even when **Bypass open sensors** is off.
- Sensors aren't labelled *bypassed* while the local connection is in use.
- If pairing finds nothing, your Wi-Fi may not pass multicast or broadcast traffic from wired devices to the panel.

To make the panel say anything you like, run this in the service's folder:

```bash
docker compose exec local-alarm python server.py say "Dinner is ready"
```

Other apps can send `{"text": "…"}` to `POST /v1/speak` on port 8790 over HTTPS with the header `Authorization: Bearer <SPEAK_TOKEN>`. Set `SPEAK_TOKEN` in `.env` first; it can only speak, not arm or disarm.

It's built on the unofficial [QolsysController](https://github.com/EHylands/QolsysController).

## Install

Requires Stream Deck 7.1 or later on Windows 10+ or macOS 12+. The Doors and windows panel works on Windows only.

**Easiest: download the release**

1. Download `com.gtun.alarmdotcom.streamDeckPlugin` from the [latest release](https://github.com/gtun/streamDeckAlarm/releases/latest).
2. Double-click it. Stream Deck asks to install the plugin.
3. Find the keys under the **Alarm.com** category and [log in](#log-in).

No Node.js or build tools needed.

To build it yourself instead:

**Option A: build the package**

```bash
npm install && npm run pack
```

Then open `dist/com.gtun.alarmdotcom.streamDeckPlugin` from Windows (for example `\\wsl$\…\streamDeckAlarm\dist`) and Stream Deck installs it.

**Option B: copy straight into Stream Deck (Windows / WSL)**

```bash
npm install && npm run install-windows
```

This builds the plugin, stops Stream Deck, copies the plugin into `%APPDATA%\Elgato\StreamDeck\Plugins`, and starts Stream Deck again. Use it again whenever you change the code.

## Log in

1. Drag any of the four keys from the **Alarm.com** category onto your Stream Deck.
2. In the settings panel below the key, enter your Alarm.com username and password and click **Log in**.
3. If your account uses two-factor authentication, pick text message, email or authenticator app. Click **Send** (not needed for an app), type the code and click **Verify**. Stream Deck is registered as a trusted device named *Stream Deck (your PC name)*, so you only do this once. You can remove that device later in the Alarm.com app or website under two-factor settings.
4. If your account has more than one partition, choose one from the **Partition** list.

One login covers every key. **Log out** in any key's settings forgets the password, the trusted-device token and the partition choice.

### Where your credentials go

- The username, password and trusted-device token are saved in Stream Deck's **plugin global settings** on this computer. The plugin needs the password so it can log in again on its own after Alarm.com ends an idle session.
- On Windows, Stream Deck keeps those settings in the registry (`HKCU\Software\Elgato Systems GmbH\StreamDeck`) as an encrypted-looking binary value, and keeps a per-plugin key (`com.gtun.alarmdotcom/com.gtun.alarmdotcom`) in Windows Credential Manager. Elgato doesn't document this, but it means other Windows accounts, a removed drive or a registry export can't read the password. Software running as you on this PC still can, which is true of any app that logs in without asking you.
- The password is never sent back to the settings panel or written to the plugin logs. Don't raise the log level to `trace` in `src/plugin.ts`, because trace logging records every message, including the login one.
- The plugin only talks to `https://www.alarm.com` and, if you set it up, your own local panel service. That connection code is saved with the other settings.
- After a wrong password or a locked account, the plugin stops logging in automatically until you enter credentials again, so it can't trigger a lockout.

## Test your login from a terminal (optional)

Before setting up Stream Deck, you can check that your account works with the plugin's client:

```bash
npm run build && npm run cli
```

It prompts for your username, password and, if needed, a 2FA code, then prints each partition's state and every door and window sensor. To send a command (it asks you to type `yes` first):

```bash
npm run cli -- armStay --bypass
```

The CLI keeps its own trusted-device token in `.alarm-cli.json` (git-ignored). Delete that file to forget it.

## How it works

Alarm.com has no public API. The plugin uses the same private web API as the www.alarm.com customer portal, following the approach of the open-source [pyalarmdotcomajax](https://github.com/pyalarmdotcom/pyalarmdotcomajax) library used by Home Assistant:

1. It loads `login.aspx`, posts the login form to `web/Default.aspx`, and keeps the `afg` anti-forgery cookie, which is sent as the `AjaxRequestUniqueKey` header on API calls.
2. It checks `web/api/identities` and the `twoFactorAuthentications` endpoint. If the device isn't trusted, it requests the code, verifies it and trusts the device, which yields the `twoFactorAuthenticationId` cookie that is then saved.
3. It finds partitions through `systems/availableSystemItems` and `systems/systems/{id}`, reads state from `devices/partitions/{id}` and door/window sensors from `devices/sensors?ids[]=…` (`deviceType` 1 or 52, `state` 1 = closed, 2 = open), and posts `disarm`, `armStay` or `armAway` to `devices/partitions/{id}/{command}`.

Polling happens every 30 s while a Toggle or Doors and windows key is on screen, every 3 s for about a minute after a command, and otherwise every 4 minutes to keep the session alive. When a session expires, the plugin logs in again transparently.

Because the API is private, Alarm.com can change it without notice. If keys start showing *Failed*, check the plugin log at `%APPDATA%\Elgato\StreamDeck\Plugins\com.gtun.alarmdotcom.sdPlugin\logs\`.

## Development

| Command | Purpose |
| --- | --- |
| `npm run build` | Bundle `src/` into `com.gtun.alarmdotcom.sdPlugin/bin/plugin.js` (and the CLI into `dist/cli.mjs`) |
| `npm run typecheck` | TypeScript check |
| `npm test` | Client tests against a local mock of the Alarm.com endpoints |
| `npm run validate` | Validate the plugin with Elgato's CLI |
| `npm run pack` | Build the `.streamDeckPlugin` installer in `dist/` |
| `npm run icons` | Re-render the PNG icons (needs Chrome/Edge and ImageMagick) |
| `npm run install-windows` | Build and install into Stream Deck on Windows / WSL |

| File | Contents |
| --- | --- |
| `src/alarmdotcom.ts` | Alarm.com client: login, 2FA, partitions, commands |
| `src/service.ts` | Shared session, credential storage, polling, re-login |
| `src/actions.ts` | The four keys, double-tap confirmation and rendering |
| `src/images.ts` | SVG key images |
| `src/local.ts` | Local panel client and the fallback to Alarm.com |
| `local-service/` | Optional service that connects to a Qolsys panel |
| `src/popup.ts` | Door/window panel layout (XAML) and the popup helper process |
| `com.gtun.alarmdotcom.sdPlugin/popup/popup.ps1` | Windows popup helper (WPF) |
| `com.gtun.alarmdotcom.sdPlugin/ui/settings.html` | Settings panel (login, 2FA, partition, bypass option) |


## License

[MIT](LICENSE). Provided as is, without warranty of any kind.
