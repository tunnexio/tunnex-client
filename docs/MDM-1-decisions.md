# MDM-1 — Deploy and update the desktop client with an MDM

Status: built on `story/mdm-1`. Written 2026-12-28.

## Problem

Asked: can an admin deploy the Tunnex desktop client, and later push a newer version, to managed
endpoints with Intune, Kandji, Jamf or a similar MDM? If not, make it possible.

What was already there:

- macOS: a Developer ID signed, notarized and stapled universal `.pkg` (receipt and bundle id
  `io.tunnex.desktop`, installs to `/Applications`, not relocatable). Its root `postinstall`
  installs the helper LaunchDaemon `io.tunnex.helper`, adds the pf anchor, and reopens the app
  only after an in-app update (UPD-1 marker in the user's folder). No `preinstall`.
- Windows: NSIS `Tunnex-Windows-x64.exe`, assisted (`oneClick: false`), per-machine, registers the
  `tunnex-helper` service in `customInstall`. Not code-signed yet.
- In-app update (UPD-1) on macOS, download-only on Windows. Nothing an admin could turn off.
- The server URL is typed by each user on first run.

The `.pkg` and the NSIS installer can already be deployed by an MDM: both install silently
(`installer -pkg … -target /`, `Tunnex-Windows-x64.exe /S`). Four things were missing or wrong for
a managed fleet:

1. An MDM **upgrade on a Mac where Tunnex is open** restarted the helper under the running old app.
   The old app kept running against the new helper (tunnel dropped, old code in memory) and nobody
   reopened the new version.
2. Admins could not turn off the in-app updater, so users were told to update a version the admin
   controls centrally.
3. Admins could not pre-set the server URL.
4. No admin documentation.

## Facts checked while writing this

- **The pkg scripts run twice per install.** The v0.1.16 release pkg's `PackageInfo` lists
  `postinstall` twice: once as the bundle script (electron-builder sets
  `BundlePostInstallScriptPath` for any file named `*postinstall*`) and once as the package script
  (`pkgbuild --scripts`). `/var/log/install.log` on the build Mac shows two runs about a second
  apart for every install (2026-11-26, 2026-12-24, 2026-12-25). A `preinstall` is picked up the
  same way, so it will also run twice. Every script below is written to be safe when run twice.
- **Windows, from the electron-builder 26.15.3 templates:** per-machine (`INSTALL_MODE_PER_ALL_USERS`),
  so `/S` installs for all users into `C:\Program Files\Tunnex` without any page. An upgrade runs
  the old uninstaller silently (`/S /KEEP_APP_DATA --updated`), whose `customUnInstall` stops and
  deletes the service; the new `customInstall` registers it again. The uninstall key is
  `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\23fb4686-285a-5f8a-bed2-cbc6ab345a3f`
  (UUID v5 of `io.tunnex.desktop` in electron-builder's namespace, no braces, 64-bit view) with
  `DisplayVersion` and `QuietUninstallString` = `"C:\Program Files\Tunnex\Uninstall Tunnex.exe" /allusers /S`.
  A running `Tunnex.exe` is closed by the installer (`taskkill`, then forced) in silent mode.

## Decisions

### D1. A `preinstall` quits a running Tunnex before the files are replaced

`apps/client/build/pkg-scripts/preinstall` (root, before the payload):

- Finds running Tunnex apps with `pgrep -x Tunnex` (exact name: the Electron helper processes are
  `Tunnex Helper (…)`, the daemon is `tunnex-helper`, neither matches).
- Sends each one `SIGTERM` and waits up to 30 seconds for it to exit. The app's graceful quit
  disconnects the tunnel and releases the kill switch, as Cmd-Q does. If it is still running after
  30 seconds it is killed; the helper restart in the postinstall then releases any kill switch the
  dead app left (the helper's own startup self-heal).
- Only if one of those apps belonged to the **console user** does it record a reopen marker (D2).
  Apps of other, fast-user-switched sessions are quit but not reopened: we cannot open a window in
  a session that is not on screen.
- No `set -e`. A failing preinstall aborts the whole install, and nothing here is worth that. Every
  step tolerates failure; the script always exits 0.
- Safe to run twice: the second run finds nothing running and **never deletes** the marker.

Why `SIGTERM` and not AppleScript `quit`: a root script has no console session, and Apple Events
from it can hit the Automation (TCC) prompt or fail. A signal needs no permission. The app now
handles `SIGTERM` explicitly by calling `app.quit()` (so `before-quit` and the graceful teardown
run). **Versions up to 0.1.16 have no such handler** and rely on Electron's own signal handling;
whether that runs `before-quit` is not proven (walk item). The backstop for them is the 30-second
kill plus the helper restart.

Behaviour change: a user who double-clicks the pkg while Tunnex is open now sees Tunnex quit when
the install starts and open again when it finishes. Before, the old app stayed open on a restarted
helper. This is the same result the in-app update already gives.

### D2. The reopen marker is root-only and names the user

- Path: `/private/var/run/io.tunnex.desktop.reopen-after-install`. `/private/var/run` is
  `root:daemon` mode 775: writable by root and the `daemon` group only, so no ordinary user can
  plant the file or a symlink there. The preinstall still writes with `set -C` (O_EXCL), so even a
  file or symlink that appeared there is refused rather than followed. It is not `/tmp` (world-writable)
  and not `/usr/local/tunnex` (`/usr/local` is user-owned on many Intel Macs with Homebrew).
- Contents: the console user's uid.
- The postinstall reopens the app for the console user only if the marker is a regular file, not a
  symlink, owned by root, written in the last 60 minutes, and holds the current console user's uid.
- `/private/var/run` is emptied at every boot, so a marker cannot outlive a restart.

### D3. The postinstall reopens at most once, whichever marker asked

The postinstall now collects both reasons to reopen, the UPD-1 marker (the user's own folder, as
before, same checks) and the MDM-1 marker (D2), and opens the app **once** if either is valid. Both
markers are removed. Cases:

| Case | preinstall | postinstall |
| --- | --- | --- |
| Fresh install, app not running | nothing | no marker, no open |
| Website pkg double-clicked, app open | quits app, marker | opens once |
| In-app update (app already quit, wrote UPD-1 marker) | nothing running | opens once |
| MDM silent install, app open | quits app, marker | opens once |
| MDM install at the login window / nobody logged in | quits any app, no marker | no console user, no open; marker removed |
| Scripts run twice | 2nd run: nothing running, marker kept | 1st run opens and removes markers; 2nd run finds none |

The reopen happens after `launchctl bootstrap` of the new helper, as UPD-1 required.

Known and unchanged: because the postinstall runs twice, the second run restarts the helper about a
second after the first run reopened the app. This is how every install and the walked UPD-1 update
already behave; the app reconnects to the helper by itself. Removing the double run needs an
electron-builder change and is out of scope.

### D4. Managed configuration: two keys, read from the platform's policy store

| Key | Type | Meaning |
| --- | --- | --- |
| `DisableInAppUpdates` | boolean (macOS) / DWORD 1 (Windows) | the organization pushes versions; the app never offers to update itself |
| `ServerURL` | string | the server used when the user has not set one |

- macOS: preference domain `io.tunnex.desktop`, delivered by a configuration profile (Custom
  Settings payload). Read with Electron `systemPreferences.getUserDefault(key, type)`, which goes
  through `NSUserDefaults` and so includes managed (forced) values from `/Library/Managed Preferences`.
  A value the user wrote with `defaults write` is also read; that can only disable the user's own
  updates or pre-fill their own first-run server, so it is harmless.
- Windows: `HKLM\SOFTWARE\Policies\Tunnex\Client`, read with `reg.exe query … /reg:64` (no native
  module), 5-second timeout. Missing key = no policy. Only HKLM: a user cannot write it.
- The parser is pure (`src/main/managedconfig.ts`): `DisableInAppUpdates` is on only for boolean
  `true` or the number `1`; strings and other numbers are ignored. `ServerURL` must pass the same
  `normalizeServerUrl` rule the setup screen uses, otherwise it is ignored. Any read error means "no
  policy", never a failed launch.
- The policy is read again at every update check (manual and the 6-hour poll), so a profile that
  arrives while the app is running takes effect without a restart.

### D5. `DisableInAppUpdates`: no update action, the version is still reported

When on (enforced in the **main process**, not only in the page):

- The release check still runs and About still shows "Version X is available." or "You have the
  latest released version." Support and users can see that a device lags; the admin decides.
- About says **"Updates are managed by your organization."** There is no Update button **and no
  Download button**: the admin pushes versions, and a user-run pkg needs admin rights anyway.
- Main keeps no update offer, `update:start` and `update:install` refuse, a download that was
  already running is cancelled, and no "Update available" notice is recorded (an old one is removed).
- `diag:appInfo` reports `inAppUpdates: false` and `updatesManaged: true`.
- The "Check for updates" button stays: hiding it would hide the version comparison above.

### D6. `ServerURL` is a first-run default, not a lock

- At launch, before the window opens, if the user has no server URL and the policy has a valid one,
  it is saved once as the user's server URL. The setup screen is skipped.
- It is **not** read again later. Credentials are bound to the server they were minted against; if
  `getServerUrl()` followed the policy at read time, an admin changing the profile would silently
  move a signed-in user to a different server under the old credential. A later change goes through
  the existing server-change path (re-login when the origin differs).
- Not locked: the user can still change it in Settings. Locking needs its own UI states and is not
  needed to deploy. Recorded for later if an admin asks.
- No `/healthz` check for this one-time save: a device may start offline, and the admin chose the
  URL. A wrong URL shows the normal sign-in error and can be changed in Settings.

### D7. Windows silent install: works as built, documented, unchanged

- Install and upgrade: `Tunnex-Windows-x64.exe /S` (Intune runs it as SYSTEM, which the
  per-machine installer needs).
- Uninstall: `"C:\Program Files\Tunnex\Uninstall Tunnex.exe" /allusers /S`.
- Detection: the uninstall key above with `DisplayVersion`, or the file
  `C:\Program Files\Tunnex\Tunnex.exe` version.
- With the app open, the installer closes it (not a graceful quit: no tunnel teardown) and does
  not reopen it. The new `customInstall` restarts the helper service, whose startup self-heal
  releases the WFP kill switch. If the app cannot be closed, the silent installer gives up and the
  install fails; the MDM retries.
- The installer is not code-signed. Intune Win32 apps do not require a signature, but SmartScreen
  and some endpoint protection tools may flag it.

### D8. Admin documentation in `docs/mdm.md`

Intune (macOS LOB app and Win32 app), Kandji Custom App, Jamf Pro policy, the configuration profile
example, the Windows policy keys, the Managed Login Items payload that keeps macOS 13+ from showing
the "Background item added" notice for `io.tunnex.helper`, detection rules, what users see, and the
limits. The Gatekeeper "App Store only" claim from the brief is dropped: the pkg is Developer ID
signed and notarized, so it installs without a Gatekeeper prompt on any install path, and nothing
more needs to be claimed.

## What proves it

- `scripts/pkg-scripts.test.cjs`: runs copies of the real `preinstall` and `postinstall` reopen
  section with their fixed paths moved into a temp folder and the system commands replaced by
  stubs (no root, no install). Cases: not running; running and quitting on `SIGTERM` (one open);
  running and ignoring `SIGTERM` (killed, one open); UPD-1 marker only (one open); both markers
  (one open); no console user (no open, marker removed); preinstall twice (marker kept); a marker
  for another uid, a stale marker, a symlinked marker (no open).
- `apps/client/test/managedconfig.test.ts`: the parser, `reg query` output, the update policy
  applied to a release check and an offer, and the notice inbox under the policy.
- `apps/web/test/clientapp.test.tsx`: About when updates are managed (sentence, no Update, no
  Download, version still shown).
- `bash -n` and shellcheck on both pkg scripts.

## Not proven until walked

**Founder decision 2026-12-28: merge without the walk.** The items below stay unproven until the first
real MDM deployment or a later walk; treat the first fleet rollout as that test.

1. A real MDM-style silent install on a Mac with Tunnex open:
   `sudo installer -pkg Tunnex-macOS-universal.pkg -target /` from a build of this branch. Expect:
   Tunnex quits (tunnel down, internet works), install finishes, Tunnex opens once. Also the same
   upgrade from **0.1.16** (whether Electron's default `SIGTERM` handling runs the graceful quit).
2. A configuration profile with `DisableInAppUpdates` and `ServerURL` installed on a test Mac.
3. Windows: `Tunnex-Windows-x64.exe /S` fresh, over an older version with the app open, and the
   quiet uninstall; the policy registry keys.
4. An actual Intune / Kandji / Jamf deployment.
