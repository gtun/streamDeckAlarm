# Alarm.com for Stream Deck

Unofficial Stream Deck plugin for Alarm.com. The repo is **public** (github.com/gtun/streamDeckAlarm), so everything committed is visible to anyone. README.md covers features, install and architecture.

## Releases: Claude does these

Whenever a change is ready to ship, or the user asks for a release, Claude does the whole release, not just the code change:

1. **Bump the version in both places, kept in sync:**
   - `com.gtun.alarmdotcom.sdPlugin/manifest.json` → `"Version": "X.Y.Z.0"` (Stream Deck requires 4 parts)
   - `package.json` → `"version": "X.Y.Z"`
   Use semver: patch for fixes, minor for new features or settings, major for breaking changes (e.g. the user must log in again).
2. **Check:** `npm run typecheck`, `npm test`, `npm run validate` must all pass.
3. **Build the package:** `npm run pack` → `dist/com.gtun.alarmdotcom.streamDeckPlugin`.
4. **Scan the package for personal data** before uploading: unzip it into a fresh `mktemp -d` folder and grep for the owner's email, `192.168.`, and `/home/`. It must contain only `bin/`, `imgs/`, `popup/`, `ui/` and `manifest.json` (no `logs/`).
5. **Commit and push** the version bump (with any README changes). `streamdeck pack` strips the newline at the end of `manifest.json`; keep the newline.
6. **Publish:** `gh release create vX.Y.Z dist/com.gtun.alarmdotcom.streamDeckPlugin --repo gtun/streamDeckAlarm --target main --title vX.Y.Z --notes-file <notes>`. Notes: the "unofficial / not affiliated / use at your own risk / confirm state in the official app" warning first (copy it from the v1.1.0 release), then what changed.
7. **Verify:** `gh release download` into a fresh temp folder and compare its sha256 with the local file.
8. Optionally `npm run install-windows` so the user's own Stream Deck runs the release build.

## Rules

- **Commit email:** commits must use the GitHub noreply address (`22106139+gtun@users.noreply.github.com`), never a personal email. It's set in this repo's local git config; check `git config user.email` in a fresh clone.
- **Stage files by name, never `git add -A` / `git add .`.** The owner sometimes keeps unrelated personal notes in this folder (e.g. homelab guides); they must never reach the public repo.
- **No personal data in the repo or packages:** no account names, home IPs, sensor names from the real system, logs or credentials.
- **Never log the password.** Plugin log level stays `info`; `trace` logs every message, including the login one.
- **Key images must be strict XML.** Stream Deck silently rejects invalid SVG (e.g. a duplicate attribute) and shows the manifest default image instead. `test/images.test.mjs` checks this; keep it passing.
- **Popup helper (`popup/popup.ps1`):** never block the WPF UI thread. In Windows PowerShell, `[Console]::In.ReadLineAsync()` is synchronous, so stdin is read on a background thread.
- Testing real Alarm.com commands (arm/disarm) affects the owner's actual alarm: ask first.
