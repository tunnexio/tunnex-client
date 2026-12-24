# UPD-1 — Update the desktop client from inside the app

Status: built on `story/upd-1-in-app-update`, local. Written 2026-12-24.

## Problem

Settings → About can tell a user that a newer version exists, but "Download vX" only opens
tunnex.io/download. The user then finds the right file, runs the installer and reopens the app.
The founder asked for one click: the app fetches the latest version, installs it and comes back.

## Constraints that shape the design

- The macOS client ships as a `.pkg` whose **root postinstall** installs the privileged helper and
  its LaunchDaemon. The Windows client is an NSIS installer that registers a service. An update
  that only replaced the app bundle would leave an old helper next to a new app.
- `updateview.ts` and `security.test.ts` record a standing decision: **no auto-updater that
  installs code without verifying who produced it.** `AUTOUPDATE_ENABLED` (electron-updater) is
  pinned `false` by a test.
- macOS installers are Developer ID signed and notarized from S6.5b onward. Windows installers are
  not signed yet (SignPath pending).
- tunnex.io/api/desktop-release returns the newest release **including release candidates**.

## Decisions

### D1. Our own installer hand-off, not electron-updater

electron-updater on macOS (Squirrel.Mac) swaps `Tunnex.app` from a zip and never runs the pkg's
postinstall, so the helper would not be updated. On Windows it expects its own NSIS update
metadata. Instead the main process downloads the **same installer a user would download**,
verifies it (D3), and hands it to the operating system's installer (D5). The pkg and NSIS scripts
keep doing what they do today, including the helper. `AUTOUPDATE_ENABLED` stays `false` and keeps
meaning "electron-updater is off"; nothing here uses electron-updater.

### D2. Where the release comes from, and what is accepted

- Source: `https://tunnex.io/api/desktop-release` (unchanged).
- The client accepts an installer URL only if it is exactly
  `https://github.com/tunnexio/tunnex-client/releases/download/v<version>/<asset>`, where
  `<asset>` is the expected name for this platform (`Tunnex-macOS-universal.pkg`,
  `Tunnex-Windows-x64.exe`), and `SHA256SUMS` only from the same prefix.
- Redirects are followed only to `github.com`, `objects.githubusercontent.com` and
  `release-assets.githubusercontent.com`, over HTTPS.
- The size must match the size the API reported and be under 1 GiB.
- Only a **newer** version is offered. A **release candidate is offered only to a client that is
  itself a release candidate**; a stable client treats an RC answer as "you have the latest
  release". (The website serves RCs deliberately; this keeps them away from stable users. While
  an RC is the newest release a stable client simply sees no update until the final ships.)
- The renderer never supplies a URL. It can only ask main to fetch "the offer main already
  checked".

### D3. Verification — the feature

Done in the main process after download, before anything runs:

1. SHA-256 of the file equals the line for the asset in `SHA256SUMS` from the same release.
2. **macOS:** `pkgutil --check-signature` reports a certificate chain issued by Apple for
   distribution whose first certificate is a **Developer ID Installer** identity ending in
   `(QHCA5XZBD2)` (our Team ID; the holder's name is never compared or stored here), **and**
   `spctl -a -vv -t install` reports `accepted` with `source=Notarized Developer ID`.
3. Any failure: the file is deleted and the user sees a plain reason plus the "Download" button.

The checksum alone proves nothing if the release or tunnex.io were compromised (both come from
the same place). The Developer ID check is what proves who produced the installer.

### D4. Windows keeps the download button until it is signed

Without an Authenticode signature there is nothing to verify the producer against, which is
exactly what the standing decision forbids. So on Windows the update card keeps "Download vX"
(opens tunnex.io/download), and says one line about why. When SignPath signing exists, the same
flow turns on with an Authenticode check pinned to our publisher (follow-up UPD-2).

### D5. Installing on macOS

1. The user presses **Install and restart**. The card warns first: "You will be disconnected
   while Tunnex updates (about a minute)."
2. Main writes a relaunch marker (D6), opens the verified pkg with **Installer.app**
   (`shell.openPath`), and quits. Quitting runs the existing graceful quit: the tunnel comes down
   and the helper releases routing and the kill switch before the app exits.
3. Installer.app shows our signed package; the user confirms and gives the macOS admin prompt.
   The postinstall replaces the helper as today.
4. The postinstall reopens the app (D6).

Not chosen: running `installer -pkg` through the root helper. That would give any compromised
renderer page a root-install channel. Not chosen: `osascript … with administrator privileges`,
which shows a generic prompt that does not say what is being installed. Installer.app shows our
signed identity and is what users already trust.

If the user cancels Installer.app, the old app and helper are untouched; they reopen Tunnex and
reconnect.

### D6. Coming back after the install

Before quitting, the app writes `~/Library/Application Support/Tunnex/relaunch-after-update`.
The postinstall, as its last step, looks up the console user, and if that user's marker exists,
is a regular file (not a link) and is less than an hour old, deletes it and opens
`/Applications/Tunnex.app` as that user. A fresh install from the website (no marker) behaves as
today. The marker can only cause our own installed app to open for the logged-in user.

### D7. Download hygiene

- Into a new private temp folder (`mkdtemp`, 0700) per attempt; removed on failure, cancel, a
  newer check, or the next launch.
- Streamed with progress (bytes / total) sent to the renderer.
- Cancel aborts the request and deletes the partial file.
- One update at a time; a second start while one runs returns the running one.

### D8. States the user sees (Settings → About)

`available` → **Update to vX** (macOS) / **Download vX** (Windows) → `downloading` (progress,
Cancel) → `verifying` → `ready` (**Install and restart**, with the disconnect warning) →
installer opens and the app quits. `failed` shows the reason and both **Try again** and
**Download vX**. The existing "Check for updates" button and the 6-hour background check stay.

### D9. What proves it

- Unit: URL pinning, redirect hosts, size, RC rule, SHA256SUMS parsing, pkgutil/spctl parsing
  (Team ID suffix, wrong type, unsigned, not notarized), state machine (cancel, failure cleanup,
  one-at-a-time), renderer states.
- Packaged proof needs **two signed releases**: release N contains this code and is signed;
  release N+1 is what N updates to. Until then the flow is exercised in a development build with
  a fixture endpoint that only exists when the app is not packaged (`TUNNEX_UPDATE_FIXTURE`,
  ignored and test-guarded in packaged builds).
- Real-Mac walk once N+1 exists: update from N, Installer.app shows our identity, app reopens,
  helper updated (`/usr/local/tunnex/tunnex-helper` signature and version), Connect works, and a
  cancelled install leaves N working.

### D10. Release timing

Ships in the first client release after the 25 December launch, after the S6.5b signed dry-run
has passed (the macOS check requires signed installers).

## Not in this story

- Windows in-app install (UPD-2, after SignPath).
- Automatic background install or silent updates.
- Delta updates.
