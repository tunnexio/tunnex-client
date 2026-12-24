# Code signing

Current state: **Windows is unsigned** (SmartScreen warns). **macOS: signing is wired (S6.5b) and
runs on tags**; until the first signed final release, `install.md` keeps the right-click → Open
note. This file is how each gets fixed, and what each actually costs.

## Windows — free, via SignPath Foundation

SignPath sponsors free code-signing certificates for open-source projects. This repository qualifies
on the criteria that are objective: **public**, **OSI-approved licence** (Apache-2.0), and **built in
CI** from a workflow anyone can read.

### What to do

1. **Apply** at <https://signpath.org/apply> (the Foundation programme, not the paid product). Give
   the repository URL, the licence, and a short description of what the binary does — a VPN client
   with a privileged helper, so expect the review to be attentive rather than automatic.
2. **On approval** you get an organization ID, a project, and a signing policy. Create these in the
   SignPath console to match what the workflow already references, or change the workflow to match
   what you named them:
   - project slug: `tunnex-client`
   - signing policy slug: `release-signing`
3. **Add the credentials to this repository:**
   - secret `SIGNPATH_API_TOKEN` — Settings → Secrets and variables → Actions → Secrets
   - variable `SIGNPATH_ORGANIZATION_ID` — the same page, Variables tab
4. **Tag a release.** The signing step is gated on `SIGNPATH_API_TOKEN` being present, so it is inert
   until step 3 and active immediately after — no workflow edit on release day.

### What it does and does not buy

⚠ **The Foundation certificate is OV, not EV.** EV buys *immediate* SmartScreen reputation; OV accrues
it as downloads accumulate. So expect the warning to soften over time rather than vanish on the first
signed release. That is still a large improvement on unsigned, and it costs nothing.

⚠ **The workflow's signing step has never executed.** Its inputs are written from SignPath's
documentation, not from a run of this pipeline. Confirm the action version and input names against
their current docs before the first signed release, and treat that release as the test of the step.

## macOS — Developer ID, notarized (S6.5b)

Decisions and their reasons: `docs/S6.5b-mac-signing-decisions.md`. In short:

- **Where:** the job `client-macos-signed` in `ci.yml`, on `v*` tags and on the branch
  `release/signing-dryrun` (signs and uploads an artifact, publishes nothing). It names the GitHub
  environment `macos-signing`, whose deployment policy allows exactly those refs, so no other
  branch, pull request or fork can read the certificates. The unsigned `client` matrix still
  builds on every push.
- **Secrets** (environment `macos-signing`): `CSC_LINK`, `CSC_KEY_PASSWORD`, `CSC_INSTALLER_LINK`,
  `CSC_INSTALLER_KEY_PASSWORD`, `APPLE_TEAM_ID`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`,
  `APPLE_API_ISSUER`. All absent: the release ships unsigned and says so. Some absent: the job fails.
- **What gets signed:** the Go helper (by `stage-helper.sh`, hardened runtime, no entitlements),
  the app (electron-builder, hardened runtime, `allow-jit` only), the pkg (Developer ID Installer).
  electron-builder never re-signs the helper (`mac.signIgnore`).
- **Notarization:** the `.pkg` is submitted once with `notarytool`, stapled, and must pass
  `spctl -a -t install` as "Notarized Developer ID" before its checksum is taken.
- **Branch builds:** `mac.identity: null` stays in `electron-builder.yml`; only the tag job passes an
  identity. The postinstall keeps a valid signature and ad-hoc signs only an unsigned helper.
- **Renewal:** the certificates expire 23 Jan 2028. The setup and renewal runbook is kept privately
  by the maintainer, not in this repository.

Check a release installer on any Mac:

```
pkgutil --check-signature Tunnex-macOS-universal.pkg
spctl -a -vv -t install Tunnex-macOS-universal.pkg
xcrun stapler validate Tunnex-macOS-universal.pkg
```

## What signing does not fix

⛔ **A signed installer that does not work is worse than an unsigned one** — it carries the
authority of a signature and fails anyway. Two guards exist for that reason:

- a tagged Windows build **fails** if `wintun.dll` is missing (`ci.yml`), because without it the
  helper cannot create the tun adapter and the client installs cleanly then cannot tunnel
- the release job prefers the signed binary but says explicitly in the log which one it published,
  so a silent signing failure cannot ship an unsigned artifact under a release that implies signing

## Alternatives considered

| option | cost | why not |
| --- | --- | --- |
| Azure Trusted Signing | ~$10/month | organisation accounts need ~3 years of verifiable legal history — blocks a newly formed entity |
| Certum Open Source | ~€30/year | cheap, not free; fine as a fallback if the SignPath application is declined |
| sigstore / cosign | free | supply-chain attestation, **not** Authenticode — does nothing for SmartScreen |
