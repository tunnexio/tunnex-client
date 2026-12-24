// UPD-1 — in-app update. Every rule here is from docs/UPD-1-in-app-update-decisions.md.
import { test } from "node:test";
import assert from "node:assert/strict";

import { releaseCheckFor } from "../src/main/releaseview";
import {
  assetNameFor,
  offerFor,
  releaseEndpoint,
  TEAM_ID,
  MAX_INSTALLER_BYTES,
} from "../src/main/updateoffer";
import {
  isAllowedDownloadUrl,
  parseSha256Sums,
  pkgutilAccepts,
  spctlAccepts,
} from "../src/main/updateverify";
import { Updater, type UpdaterDeps, type UpdateState } from "../src/main/updater-flow";

const PREFIX = "https://github.com/tunnexio/tunnex-client/releases/download";
function payload(version: string, over: Record<string, unknown> = {}) {
  return {
    version,
    downloads: {
      macos: { url: `${PREFIX}/v${version}/Tunnex-macOS-universal.pkg`, size: 1000 },
      windows: { url: `${PREFIX}/v${version}/Tunnex-Windows-x64.exe`, size: 2000 },
      checksums: `${PREFIX}/v${version}/SHA256SUMS`,
    },
    ...over,
  };
}

// ── D2: what is offered ─────────────────────────────────────────────────────────────────────────
test("D2: a stable client is never offered a release candidate", () => {
  assert.deepEqual(releaseCheckFor("0.1.14", { version: "0.1.15-rc.1" }), { kind: "current", version: "0.1.14" });
  assert.equal(offerFor("0.1.14", payload("0.1.15-rc.1"), "darwin", "arm64").offer, null);
});

test("D2: a release-candidate client may be offered a newer candidate or the final", () => {
  assert.equal(releaseCheckFor("0.1.15-rc.1", { version: "0.1.15-rc.2" }).kind, "available");
  assert.equal(releaseCheckFor("0.1.15-rc.2", { version: "0.1.15" }).kind, "available");
});

test("D2: never the same or an older version", () => {
  assert.equal(offerFor("0.1.15", payload("0.1.15"), "darwin", "arm64").offer, null);
  assert.equal(offerFor("0.1.16", payload("0.1.15"), "darwin", "arm64").offer, null);
});

test("D2: the installer URL must be exactly the pinned release asset for this platform", () => {
  const good = offerFor("0.1.14", payload("0.1.15"), "darwin", "arm64");
  assert.equal(good.offer?.installer.url, `${PREFIX}/v0.1.15/Tunnex-macOS-universal.pkg`);
  assert.equal(good.offer?.checksumsUrl, `${PREFIX}/v0.1.15/SHA256SUMS`);
  const evil = [
    payload("0.1.15", { downloads: { ...payload("0.1.15").downloads, macos: { url: "https://evil.example/Tunnex-macOS-universal.pkg", size: 1000 } } }),
    payload("0.1.15", { downloads: { ...payload("0.1.15").downloads, macos: { url: `${PREFIX}/v0.1.14/Tunnex-macOS-universal.pkg`, size: 1000 } } }),
    payload("0.1.15", { downloads: { ...payload("0.1.15").downloads, macos: { url: `${PREFIX}/v0.1.15/Other.pkg`, size: 1000 } } }),
    payload("0.1.15", { downloads: { ...payload("0.1.15").downloads, macos: { url: `http://github.com/tunnexio/tunnex-client/releases/download/v0.1.15/Tunnex-macOS-universal.pkg`, size: 1000 } } }),
    payload("0.1.15", { downloads: { ...payload("0.1.15").downloads, checksums: "https://evil.example/SHA256SUMS" } }),
    payload("0.1.15", { downloads: { ...payload("0.1.15").downloads, macos: { url: `${PREFIX}/v0.1.15/Tunnex-macOS-universal.pkg`, size: MAX_INSTALLER_BYTES + 1 } } }),
    payload("0.1.15", { downloads: { ...payload("0.1.15").downloads, macos: { url: `${PREFIX}/v0.1.15/Tunnex-macOS-universal.pkg`, size: 0 } } }),
  ];
  for (const p of evil) {
    const r = offerFor("0.1.14", p, "darwin", "arm64");
    assert.equal(r.offer, null);
    assert.equal(r.check.kind, "available", "the version is still announced, with the download page");
    if (r.check.kind === "available") assert.equal(r.check.install, "download");
  }
});

test("D2/D4: platform and arch pick the asset; Windows is download-only until signed", () => {
  assert.equal(assetNameFor("darwin", "arm64"), "Tunnex-macOS-universal.pkg");
  assert.equal(assetNameFor("darwin", "x64"), "Tunnex-macOS-universal.pkg");
  assert.equal(assetNameFor("win32", "x64"), "Tunnex-Windows-x64.exe");
  assert.equal(assetNameFor("linux", "x64"), null);
  const mac = offerFor("0.1.14", payload("0.1.15"), "darwin", "arm64");
  assert.ok(mac.check.kind === "available" && mac.check.install === "in-app");
  const win = offerFor("0.1.14", payload("0.1.15"), "win32", "x64");
  assert.equal(win.offer, null);
  assert.ok(win.check.kind === "available" && win.check.install === "download" && /signed/i.test(win.check.note ?? ""));
});

test("D9: the fixture release endpoint is honoured only in an unpackaged build", () => {
  assert.equal(releaseEndpoint(true, { TUNNEX_UPDATE_FIXTURE: "http://127.0.0.1:9/x.json" }), "https://tunnex.io/api/desktop-release");
  assert.equal(releaseEndpoint(false, { TUNNEX_UPDATE_FIXTURE: "http://127.0.0.1:9/x.json" }), "http://127.0.0.1:9/x.json");
  assert.equal(releaseEndpoint(false, {}), "https://tunnex.io/api/desktop-release");
});

// ── D2/D3: verification helpers ─────────────────────────────────────────────────────────────────
test("D2: downloads and redirects only over HTTPS to GitHub's release hosts", () => {
  for (const ok of [
    `${PREFIX}/v0.1.15/Tunnex-macOS-universal.pkg`,
    "https://objects.githubusercontent.com/github-production-release-asset/1?x=y",
    "https://release-assets.githubusercontent.com/github-production-release-asset/1",
  ]) assert.ok(isAllowedDownloadUrl(ok), ok);
  for (const bad of [
    "http://objects.githubusercontent.com/x",
    "https://evil.example/x",
    "https://objects.githubusercontent.com.evil.example/x",
    "https://user@github.com/x",
    "not a url",
  ]) assert.ok(!isAllowedDownloadUrl(bad), bad);
});

test("D3: SHA256SUMS lines are matched by exact asset name", () => {
  const h1 = "a".repeat(64), h2 = "b".repeat(64);
  const text = `${h1}  ./Tunnex-macOS-universal.pkg\n${h2}  ./Tunnex-Windows-x64.exe\n`;
  assert.equal(parseSha256Sums(text, "Tunnex-macOS-universal.pkg"), h1);
  assert.equal(parseSha256Sums(text, "Tunnex-Windows-x64.exe"), h2);
  assert.equal(parseSha256Sums(`${h1} *Tunnex-macOS-universal.pkg`, "Tunnex-macOS-universal.pkg"), h1);
  assert.equal(parseSha256Sums(text, "macOS-universal.pkg"), null);
  assert.equal(parseSha256Sums(`${h1}  ./Tunnex-macOS-universal.pkg\n${h2}  Tunnex-macOS-universal.pkg`, "Tunnex-macOS-universal.pkg"), null, "two different hashes for one name is refused");
  assert.equal(parseSha256Sums("zz  ./Tunnex-macOS-universal.pkg", "Tunnex-macOS-universal.pkg"), null);
});

const PKGUTIL_OK = `Package "Tunnex-macOS-universal.pkg":
   Status: signed by a developer certificate issued by Apple for distribution
   Notarization: trusted by the Apple notary service
   Signed with a trusted timestamp on: 2027-01-10 10:00:00 +0000
   Certificate Chain:
    1. Developer ID Installer: Somebody (${TEAM_ID})
       Expires: 2028-01-23 05:05:59 +0000
    2. Developer ID Certification Authority
    3. Apple Root CA
`;

test("D3: pkgutil must show Apple distribution signing by OUR Developer ID Installer team", () => {
  assert.ok(pkgutilAccepts(PKGUTIL_OK, TEAM_ID));
  assert.ok(!pkgutilAccepts(PKGUTIL_OK.replace(TEAM_ID, "ZZZZZZZZZZ"), TEAM_ID), "other team");
  assert.ok(!pkgutilAccepts(PKGUTIL_OK.replace("Developer ID Installer", "Developer ID Application"), TEAM_ID), "wrong certificate type");
  assert.ok(!pkgutilAccepts(`Package "x.pkg":\n   Status: no signature\n`, TEAM_ID), "unsigned");
  assert.ok(!pkgutilAccepts(PKGUTIL_OK.replace("issued by Apple for distribution", "issued by Apple (Development)"), TEAM_ID));
  assert.ok(!pkgutilAccepts(PKGUTIL_OK.replace("1. Developer ID Installer", "2. Developer ID Installer").replace("    2. Developer ID Certification", "    1. Developer ID Certification"), TEAM_ID), "the leaf must be ours");
});

test("D3: spctl must accept it as notarized Developer ID", () => {
  assert.ok(spctlAccepts("Tunnex.pkg: accepted\nsource=Notarized Developer ID\norigin=Developer ID Installer: X (T)"));
  assert.ok(!spctlAccepts("Tunnex.pkg: accepted\nsource=Developer ID\n"), "signed but not notarized");
  assert.ok(!spctlAccepts("Tunnex.pkg: rejected\nsource=Notarized Developer ID\n"));
  assert.ok(!spctlAccepts(""));
});

// ── D5/D7/D8: the flow ──────────────────────────────────────────────────────────────────────────
function harness(over: Partial<UpdaterDeps> = {}) {
  const log: string[] = [];
  const states: UpdateState[] = [];
  let removed: string[] = [];
  const deps: UpdaterDeps = {
    makeTempDir: async () => { log.push("mkdtemp"); return "/tmp/upd-1"; },
    removeDir: async (d) => { removed.push(d); },
    download: async (_url, dest, onProgress) => { onProgress(500, 1000); onProgress(1000, 1000); return { bytes: 1000, sha256: "c".repeat(64), file: dest }; },
    fetchText: async () => `${"c".repeat(64)}  ./Tunnex-macOS-universal.pkg\n`,
    verifyInstaller: async () => ({ ok: true }),
    writeRelaunchMarker: async () => { log.push("marker"); },
    openInstaller: async (f) => { log.push(`open ${f}`); },
    quit: () => { log.push("quit"); },
    ...over,
  };
  const u = new Updater(deps, s => states.push(s));
  return { u, log, states, removed: () => removed };
}
const offer = offerFor("0.1.14", payload("0.1.15"), "darwin", "arm64").offer!;

test("D7/D8: download, verify, ready, then install opens the installer and quits", async () => {
  const h = harness();
  await h.u.start(offer);
  assert.deepEqual(h.states.map(s => s.kind), ["downloading", "downloading", "downloading", "verifying", "ready"]);
  assert.deepEqual(h.states[2], { kind: "downloading", version: "0.1.15", received: 1000, total: 1000 });
  await h.u.install();
  assert.deepEqual(h.log, ["mkdtemp", "marker", `open ${path.join("/tmp/upd-1", "Tunnex-macOS-universal.pkg")}`, "quit"]);
});

test("D3: a checksum mismatch fails, deletes the download and never opens anything", async () => {
  const h = harness({ fetchText: async () => `${"d".repeat(64)}  ./Tunnex-macOS-universal.pkg\n` });
  await h.u.start(offer);
  const last = h.states.at(-1)!;
  assert.equal(last.kind, "failed");
  assert.match(last.kind === "failed" ? last.reason : "", /checksum/i);
  assert.deepEqual(h.removed(), ["/tmp/upd-1"]);
  await assert.rejects(h.u.install());
  assert.ok(!h.log.some(l => l.startsWith("open")));
});

test("D3: a size mismatch or a failed signature check fails and cleans up", async () => {
  const small = harness({ download: async (_u, dest) => ({ bytes: 999, sha256: "c".repeat(64), file: dest }) });
  await small.u.start(offer);
  assert.equal(small.states.at(-1)!.kind, "failed");
  assert.deepEqual(small.removed(), ["/tmp/upd-1"]);
  const unsigned = harness({ verifyInstaller: async () => ({ ok: false, reason: "The installer is not signed by Tunnex." }) });
  await unsigned.u.start(offer);
  const last = unsigned.states.at(-1)!;
  assert.ok(last.kind === "failed" && /signed by Tunnex/.test(last.reason));
  assert.deepEqual(unsigned.removed(), ["/tmp/upd-1"]);
});

test("D7: cancel aborts the download, deletes it, and returns to idle", async () => {
  let aborted = false;
  const h = harness({
    download: (_u, _d, _p, signal) => new Promise((_res, rej) => {
      signal.addEventListener("abort", () => { aborted = true; rej(new Error("aborted")); });
    }),
  });
  const run = h.u.start(offer);
  await new Promise(r => setImmediate(r));
  await h.u.cancel();
  await run;
  assert.ok(aborted);
  assert.equal(h.states.at(-1)!.kind, "idle");
  assert.deepEqual(h.removed(), ["/tmp/upd-1"]);
});

test("D7: one update at a time — a second start while running is ignored", async () => {
  let release!: () => void;
  let downloads = 0;
  const h = harness({
    download: async (_u, dest) => { downloads += 1; await new Promise<void>(r => { release = r; }); return { bytes: 1000, sha256: "c".repeat(64), file: dest }; },
  });
  const a = h.u.start(offer);
  await new Promise(r => setImmediate(r));
  const b = h.u.start(offer);
  release();
  await Promise.all([a, b]);
  assert.equal(downloads, 1);
  assert.equal(h.states.at(-1)!.kind, "ready");
});

test("D5: install without a verified download is refused", async () => {
  const h = harness();
  await assert.rejects(h.u.install(), /not ready/i);
  assert.deepEqual(h.log, []);
});

// ── D6: the pkg postinstall reopens the app only after an in-app update ─────────────────────────
import * as fs from "node:fs";
import * as path from "node:path";
import { relaunchMarkerPathFor } from "../src/main/updatemarker";

test("D6: the app and the postinstall agree on the relaunch marker, and the postinstall guards it", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "build", "pkg-scripts", "postinstall"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(relaunchMarkerPathFor("/Users/a"), "/Users/a/Library/Application Support/Tunnex/relaunch-after-update");
  assert.ok(script.includes('MARKER="$USER_HOME/Library/Application Support/Tunnex/relaunch-after-update"'));
  for (const guard of ['[ -f "$MARKER" ]', '[ ! -L "$MARKER" ]', 'stat -f%Su "$MARKER"', '-mmin -60', 'rm -f "$MARKER"']) {
    assert.ok(script.includes(guard), guard);
  }
  assert.ok(script.includes('/usr/bin/open -a "$APP"'), "opens only our installed app");
  assert.ok(script.indexOf("relaunch-after-update") > script.indexOf('launchctl bootstrap system "$PLIST"'), "reopen only after the helper is back");
});

// Real outputs captured on macOS 2026-12-24 (unsigned Tunnex pkg; an Apple-signed Software Update
// pkg). Both must be refused: neither is a Developer ID Installer of our team.
test("D3: real pkgutil/spctl output for unsigned and Apple-signed packages is refused", () => {
  assert.ok(!pkgutilAccepts(`Package "Tunnex-macOS-universal.pkg":\n   Status: no signature\n`, TEAM_ID));
  assert.ok(!spctlAccepts("/Users/x/Downloads/Tunnex-macOS-universal.pkg: rejected\nsource=no usable signature\n"));
  const apple = `Package "CLTools_macOS_SDK.pkg":
   Status: signed Apple Software
   Signed with a trusted timestamp on: 2026-11-30 06:12:40 +0000
   Certificate Chain:
    1. Software Update
       Expires: 2029-04-14 21:28:23 +0000
    2. Apple Software Update Certification Authority
`;
  assert.ok(!pkgutilAccepts(apple, TEAM_ID));
  assert.ok(!spctlAccepts("/Library/Updates/x/CLTools_macOS_SDK.pkg: accepted\nsource=Apple Installer\norigin=Software Update\n"));
});

// Real output of the S6.5b signed dry-run pkg (run 51542464473), captured 2026-12-24 on macOS.
// The holder's name is replaced; the parser never looks at it.
test("D3: the real signed and notarized Tunnex pkg is accepted", () => {
  const pkgutil = `Package "Tunnex-macOS-universal.pkg":
   Status: signed by a developer certificate issued by Apple for distribution
   Notarization: trusted by the Apple notary service
   Signed with a trusted timestamp on: 2026-12-24 08:14:05 +0000
   Certificate Chain:
    1. Developer ID Installer: Holder Name (QHCA5XZBD2)
       Expires: 2028-01-23 05:05:59 +0000
    2. Developer ID Certification Authority
       Expires: 2031-09-17 00:00:00 +0000
    3. Apple Root CA
       Expires: 2035-02-09 21:40:36 +0000
`;
  const spctl = `/tmp/Tunnex-macOS-universal.pkg: accepted
source=Notarized Developer ID
origin=Developer ID Installer: Holder Name (QHCA5XZBD2)
`;
  assert.ok(pkgutilAccepts(pkgutil, TEAM_ID));
  assert.ok(spctlAccepts(spctl));
});
