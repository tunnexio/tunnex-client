// MDM-1 D4/D5/D6 — managed configuration (configuration profile / Windows policy registry).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  MANAGED_PREFERENCE_DOMAIN,
  MANAGED_UPDATES_NOTE,
  NO_POLICY,
  WINDOWS_POLICY_KEY,
  applyUpdatePolicy,
  firstRunServerUrl,
  managedConfigFrom,
  parseRegQuery,
  readManagedConfig,
} from "../src/main/managedconfig";
import { offerFor } from "../src/main/updateoffer";
import { NotificationInbox, type StoredNotice } from "../src/main/notificationinbox";

const prefix = "https://github.com/tunnexio/tunnex-client/releases/download/v0.1.20/";
const payload = {
  version: "0.1.20",
  downloads: {
    macos: { url: `${prefix}Tunnex-macOS-universal.pkg`, size: 1000 },
    checksums: `${prefix}SHA256SUMS`,
  },
};

test("D4: the policy locations are the documented ones", () => {
  assert.equal(MANAGED_PREFERENCE_DOMAIN, "io.tunnex.desktop");
  assert.equal(WINDOWS_POLICY_KEY, "HKLM\\SOFTWARE\\Policies\\Tunnex\\Client");
  assert.deepEqual(NO_POLICY, { disableInAppUpdates: false, serverUrl: null });
});

test("D4: DisableInAppUpdates is on only for boolean true or the number 1", () => {
  assert.equal(managedConfigFrom({ DisableInAppUpdates: true }).disableInAppUpdates, true);
  assert.equal(managedConfigFrom({ DisableInAppUpdates: 1 }).disableInAppUpdates, true);
  for (const wrong of [false, 0, 2, "true", "1", "YES", null, undefined, {}, []]) {
    assert.equal(managedConfigFrom({ DisableInAppUpdates: wrong }).disableInAppUpdates, false, String(wrong));
  }
});

test("D4: ServerURL must pass the setup screen's URL rule, otherwise it is ignored", () => {
  assert.equal(managedConfigFrom({ ServerURL: " https://cp.example.com/ " }).serverUrl, "https://cp.example.com");
  assert.equal(managedConfigFrom({ ServerURL: "https://cp.example.com:8443" }).serverUrl, "https://cp.example.com:8443");
  for (const wrong of ["", "cp.example.com", "ftp://cp.example.com", "https://cp.example.com/path", "https://x?y=1", 5, true, null]) {
    assert.equal(managedConfigFrom({ ServerURL: wrong }).serverUrl, null, String(wrong));
  }
});

test("D4: reg query output is parsed by type; other types are ignored", () => {
  const out = [
    "",
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Tunnex\\Client",
    "    DisableInAppUpdates    REG_DWORD    0x1",
    "    ServerURL    REG_SZ    https://cp.example.com",
    "    Other    REG_BINARY    0102",
    "    Spaced    REG_SZ    a b c",
    "",
  ].join("\r\n");
  assert.deepEqual(parseRegQuery(out), { DisableInAppUpdates: 1, ServerURL: "https://cp.example.com", Spaced: "a b c" });
  assert.deepEqual(managedConfigFrom(parseRegQuery(out)), { disableInAppUpdates: true, serverUrl: "https://cp.example.com" });
  assert.equal(managedConfigFrom(parseRegQuery("    DisableInAppUpdates    REG_DWORD    0x0")).disableInAppUpdates, false);
  // A string "1" in the registry is the wrong type, not an on switch.
  assert.equal(managedConfigFrom(parseRegQuery("    DisableInAppUpdates    REG_SZ    1")).disableInAppUpdates, false);
  assert.deepEqual(parseRegQuery(""), {});
});

test("D4: readManagedConfig uses the platform's store and never throws", async () => {
  const mac = await readManagedConfig("darwin", {
    macDefault: (key, type) => (key === "DisableInAppUpdates" && type === "boolean" ? true : key === "ServerURL" && type === "string" ? "https://cp.example.com" : undefined),
    regQuery: async () => { throw new Error("not on macOS"); },
  });
  assert.deepEqual(mac, { disableInAppUpdates: true, serverUrl: "https://cp.example.com" });
  // macOS returns "" / false for a missing key.
  assert.deepEqual(await readManagedConfig("darwin", { macDefault: (_k, t) => (t === "boolean" ? false : ""), regQuery: async () => null }), NO_POLICY);
  const win = await readManagedConfig("win32", {
    macDefault: () => { throw new Error("not on Windows"); },
    regQuery: async () => "    DisableInAppUpdates    REG_DWORD    0x1",
  });
  assert.deepEqual(win, { disableInAppUpdates: true, serverUrl: null });
  assert.deepEqual(await readManagedConfig("win32", { macDefault: () => undefined, regQuery: async () => null }), NO_POLICY);
  assert.deepEqual(await readManagedConfig("win32", { macDefault: () => undefined, regQuery: async () => { throw new Error("reg failed"); } }), NO_POLICY);
  assert.deepEqual(await readManagedConfig("darwin", { macDefault: () => { throw new Error("boom"); }, regQuery: async () => null }), NO_POLICY);
  assert.deepEqual(await readManagedConfig("linux", { macDefault: () => true, regQuery: async () => "x" }), NO_POLICY);
});

test("D5: with updates managed, the version is still reported but there is no offer and no action", () => {
  const free = offerFor("0.1.16", payload, "darwin", "arm64");
  assert.equal(free.check.kind === "available" && free.check.install, "in-app");
  assert.ok(free.offer);
  assert.deepEqual(applyUpdatePolicy(free, NO_POLICY), free, "no policy changes nothing");

  const managed = applyUpdatePolicy(free, { disableInAppUpdates: true, serverUrl: null });
  assert.equal(managed.offer, null);
  assert.deepEqual(managed.check, { kind: "available", version: "0.1.20", install: "managed", note: MANAGED_UPDATES_NOTE });
  assert.equal(MANAGED_UPDATES_NOTE, "Updates are managed by your organization.");

  const windows = applyUpdatePolicy(offerFor("0.1.16", payload, "win32", "x64"), { disableInAppUpdates: true, serverUrl: null });
  assert.equal(windows.check.kind === "available" && windows.check.install, "managed");

  const current = applyUpdatePolicy(offerFor("0.1.20", payload, "darwin", "arm64"), { disableInAppUpdates: true, serverUrl: null });
  assert.deepEqual(current.check, { kind: "current", version: "0.1.20" });
});

test("D5: a managed release check records no update notice and removes an old one", () => {
  let saved: StoredNotice[] = [];
  const inbox = new NotificationInbox({ read: () => saved, write: (e) => { saved = e; } }, () => null);
  inbox.release({ kind: "available", version: "0.1.20", install: "in-app" });
  assert.equal(inbox.list().length, 1);
  inbox.release({ kind: "available", version: "0.1.20", install: "managed", note: MANAGED_UPDATES_NOTE });
  assert.equal(inbox.list().length, 0);
  inbox.release({ kind: "available", version: "0.1.21", install: "managed", note: MANAGED_UPDATES_NOTE });
  assert.equal(inbox.list().length, 0);
});

test("D6: ServerURL is used once, only when the user has no server", () => {
  const policy = { disableInAppUpdates: false, serverUrl: "https://cp.example.com" };
  assert.equal(firstRunServerUrl("", policy), "https://cp.example.com");
  assert.equal(firstRunServerUrl("https://mine.example.com", policy), null);
  assert.equal(firstRunServerUrl("", NO_POLICY), null);
});

test("D4/D5/D6: main wires the policy in (startup default, every check, start/install refuse, SIGTERM)", () => {
  // Windows runners check files out with CRLF; the checks below are written against LF.
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "main", "index.ts"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(src.includes("firstRunServerUrl("), "first-run default applied");
  assert.ok(src.indexOf("firstRunServerUrl(") < src.indexOf("createWindow(config);\n  if (focusPending)"), "before the window opens");
  assert.ok(src.includes("applyUpdatePolicy("), "policy applied to every release check");
  assert.match(src, /update:start[\s\S]{0,300}disableInAppUpdates/);
  assert.match(src, /update:install[\s\S]{0,300}disableInAppUpdates/);
  assert.match(src, /updatesManaged/);
  assert.match(src, /process\.on\("SIGTERM"/);
});
