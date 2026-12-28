# Deploying and updating Tunnex with an MDM

For admins who install the Tunnex desktop client on managed Macs and Windows PCs with Intune,
Kandji, Jamf Pro or another MDM, and push new versions centrally. Decisions behind this page:
[MDM-1-decisions.md](MDM-1-decisions.md).

Download the installers from the GitHub release (same files as tunnex.io/download):

| Platform | File | Check |
| --- | --- | --- |
| macOS (Apple Silicon + Intel) | `Tunnex-macOS-universal.pkg` | `SHA256SUMS` on the release; `pkgutil --check-signature` shows Developer ID Installer, Team ID `QHCA5XZBD2` |
| Windows x64 | `Tunnex-Windows-x64.exe` | `SHA256SUMS` on the release |

---

## macOS

### What the package is

- A flat `.pkg`, **Developer ID signed, notarized and stapled** (from v0.1.15). It installs without
  any Gatekeeper prompt.
- Installs `Tunnex.app` to `/Applications` (fixed; the package is not relocatable).
- Its root scripts install the privileged helper as the LaunchDaemon `io.tunnex.helper`
  (`/usr/local/tunnex/tunnex-helper`) and add the `anchor "tunnex"` line to `/etc/pf.conf`.
- Silent install: `installer -pkg Tunnex-macOS-universal.pkg -target /` (as root). This is what
  every MDM runs. No user interaction, no password prompt.
- Upgrades install over the old version the same way. There is no separate upgrade package.

### Detection

- App bundle id `io.tunnex.desktop`, version = `CFBundleShortVersionString` of
  `/Applications/Tunnex.app` (for example `0.1.17`).
- Or the package receipt: `pkgutil --pkg-info io.tunnex.desktop` (its `version:` line).

### Intune

Either app type works with the release pkg as it is:

- **macOS app (PKG)** ("unmanaged" pkg): upload `Tunnex-macOS-universal.pkg`. Detection: bundle id
  `io.tunnex.desktop` with the version above.
- **Line-of-business app (.pkg)**: needs a signed pkg, which this is. Intune reads the bundle id and
  version from the package.

To update, upload the new release's pkg to the same app and keep the assignment.

### Kandji

**Library → Add new → Custom App**, installer type **Package**, upload the pkg. Choose "Audit and
enforce" with an audit script that compares `CFBundleShortVersionString` of
`/Applications/Tunnex.app` with the version you want, or "Install once" and replace the package to
update.

### Jamf Pro

Upload the pkg in **Settings → Computer management → Packages**, add it to a **Policy** (Packages:
Install), scope it, trigger on check-in or enrollment. For updates, upload the new pkg and point the
policy (or a Patch Management title using the bundle id `io.tunnex.desktop`) at it.

### What users see during an MDM update

1. If Tunnex is open, it quits by itself as the install starts. The tunnel disconnects cleanly and
   the internet works as normal (the kill switch is released, as on a normal quit).
2. About a minute later, when the install finishes, Tunnex opens again for the user who is logged in
   at the screen. It does not reconnect by itself unless it normally would.
3. If nobody is logged in (login window), the app is not opened; the user opens it as usual.
4. If Tunnex was not open, nothing opens after the install.

Users on other fast-user-switched sessions have their Tunnex quit but not reopened.

### Managed settings (configuration profile)

Deliver a **Custom Settings / Application & Custom Settings** payload for the preference domain
**`io.tunnex.desktop`**:

| Key | Type | Effect |
| --- | --- | --- |
| `DisableInAppUpdates` | Boolean | `true`: the app never offers to update itself. About shows "Updates are managed by your organization." and the latest version, with no Update or Download button, and there is no "Update available" notice. |
| `ServerURL` | String | Your Tunnex server (for example `https://vpn.example.com`), used when the user has not set one yet, so the first-run server screen is skipped. It is a default, not a lock: the user can change it in Settings, and changing the profile later does not move users who already have a server. |

Wrong types are ignored (a string `"true"` does not turn updates off). The app reads the policy at
launch and at every update check.

Example `.mobileconfig` (replace the UUIDs and the URL):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>com.example.tunnex</string>
  <key>PayloadUUID</key><string>00000000-0000-0000-0000-000000000001</string>
  <key>PayloadDisplayName</key><string>Tunnex</string>
  <key>PayloadScope</key><string>System</string>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.apple.ManagedClient.preferences</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>com.example.tunnex.prefs</string>
      <key>PayloadUUID</key><string>00000000-0000-0000-0000-000000000002</string>
      <key>PayloadContent</key>
      <dict>
        <key>io.tunnex.desktop</key>
        <dict>
          <key>Forced</key>
          <array>
            <dict>
              <key>mcx_preference_settings</key>
              <dict>
                <key>DisableInAppUpdates</key><true/>
                <key>ServerURL</key><string>https://vpn.example.com</string>
              </dict>
            </dict>
          </array>
        </dict>
      </dict>
    </dict>
  </array>
</dict>
</plist>
```

In Intune, Kandji and Jamf you can instead upload just the inner settings as a plist for the domain
`io.tunnex.desktop` (Intune: Devices → Configuration → macOS → Templates → Preference file;
Kandji: Custom Profile; Jamf: Application & Custom Settings → Upload):

```xml
<dict>
  <key>DisableInAppUpdates</key><true/>
  <key>ServerURL</key><string>https://vpn.example.com</string>
</dict>
```

Check on a Mac: `defaults read "/Library/Managed Preferences/io.tunnex.desktop"`.

### Optional: hide the "Background item added" notice (macOS 13+)

macOS tells the user when a LaunchDaemon is added. To approve the Tunnex helper silently, add a
**Managed Login Items** (`com.apple.servicemanagement`) payload with a rule:

```xml
<key>Rules</key>
<array>
  <dict>
    <key>RuleType</key><string>TeamIdentifier</string>
    <key>RuleValue</key><string>QHCA5XZBD2</string>
    <key>Comment</key><string>Tunnex helper</string>
  </dict>
</array>
```

(`RuleType` `Label` with `io.tunnex.helper` also works.) Tunnex needs no other privacy (PPPC),
system extension or network extension payloads: the helper uses the system's `utun` interface.

### Uninstall

Remove `/Applications/Tunnex.app`; the helper removes itself within about 90 seconds (releases the
kill switch, restores `pf.conf`, unloads the daemon). For an immediate removal run, as root, the
repository's `scripts/macos-uninstall.sh`.

---

## Windows

### What the installer is

- NSIS installer, **per-machine** (all users, `C:\Program Files\Tunnex`), registers the
  `tunnex-helper` Windows service. Needs to run elevated; Intune runs it as SYSTEM.
- **Not code-signed yet.** Intune Win32 apps do not require a signature, but SmartScreen and some
  endpoint protection products may flag the file. Allow it by hash if needed.

| | Command |
| --- | --- |
| Install / upgrade | `Tunnex-Windows-x64.exe /S` |
| Uninstall | `"C:\Program Files\Tunnex\Uninstall Tunnex.exe" /allusers /S` |
| Custom folder (optional, must be last) | `Tunnex-Windows-x64.exe /S /D=D:\Apps\Tunnex` |

An upgrade runs the old version's uninstaller silently (app data kept), then installs the new
version and registers the service again.

### Detection

- Registry: `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\23fb4686-285a-5f8a-bed2-cbc6ab345a3f`,
  value `DisplayVersion` (for example `0.1.17`). The same key has `QuietUninstallString`.
- Or file: `C:\Program Files\Tunnex\Tunnex.exe`, file version.

### Intune (Win32 app)

1. Wrap the exe with the Microsoft Win32 Content Prep Tool (`IntuneWinAppUtil.exe`).
2. Install command `Tunnex-Windows-x64.exe /S`, uninstall command as above, install behaviour
   **System**, device restart behaviour **No specific action**.
3. Detection rule: registry, key above, value `DisplayVersion`, string comparison **Equals** (or
   version **Greater than or equal to**) the release version.
4. To update, create the new version as a new Win32 app that **supersedes** the old one (with
   "Uninstall previous version" off: the installer upgrades in place).

Other tools (ConfigMgr, PDQ, NinjaOne, ...) use the same commands and detection.

### What users see during a silent update

If Tunnex is open, the installer closes it (this is not a graceful quit; the helper service is
restarted by the install and releases the kill switch when it starts). The app is **not** reopened
afterwards on Windows; users open it from the Start menu. If the app cannot be closed, the silent
installer stops and the install fails; the MDM retries later.

### Managed settings (policy registry)

Key **`HKLM\SOFTWARE\Policies\Tunnex\Client`** (64-bit view):

| Value | Type | Effect |
| --- | --- | --- |
| `DisableInAppUpdates` | `REG_DWORD` `1` | as on macOS: no Update/Download action, "Updates are managed by your organization." |
| `ServerURL` | `REG_SZ` | as on macOS: server used when the user has not set one |

```bat
reg add "HKLM\SOFTWARE\Policies\Tunnex\Client" /v DisableInAppUpdates /t REG_DWORD /d 1 /f
reg add "HKLM\SOFTWARE\Policies\Tunnex\Client" /v ServerURL /t REG_SZ /d https://vpn.example.com /f
```

Deliver with Intune (a PowerShell/remediation script or the Registry CSP), Group Policy Preferences,
or your tool's registry action. Only HKLM is read; users cannot change it. Wrong types are ignored.

---

## Limits

- The Windows installer is not code-signed yet (above).
- On Windows the app is closed without a graceful disconnect and not reopened after a silent update.
- `ServerURL` is a first-run default, not a locked setting.
- In-app updates exist only on macOS today. On Windows the app only links to the download page, and
  with `DisableInAppUpdates` it does not do that either.
