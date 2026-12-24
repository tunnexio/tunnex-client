// UPD-1 — the real side effects behind updater-flow.ts. Kept thin: every decision is in the pure
// modules (updateoffer.ts, updateverify.ts, updater-flow.ts).
import { app, shell } from "electron";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { MAX_INSTALLER_BYTES, TEAM_ID } from "./updateoffer";
import { relaunchMarkerPathFor } from "./updatemarker";
import type { UpdaterDeps } from "./updater-flow";
import { isAllowedDownloadUrl, pkgutilAccepts, spctlAccepts } from "./updateverify";

const run = promisify(execFile);
const TEMP_PREFIX = "tunnex-update-";
const MAX_REDIRECTS = 5;
const MAX_SUMS_BYTES = 64 * 1024;

/** D2: follow redirects by hand so every hop is checked against GitHub's release hosts. */
async function fetchPinned(url: string, signal: AbortSignal): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAllowedDownloadUrl(current)) throw new Error(`refused download host: ${new URL(current).host}`);
    const response = await fetch(current, { redirect: "manual", signal });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (!next) throw new Error("redirect without a location");
      current = new URL(next, current).toString();
      continue;
    }
    if (!response.ok || !response.body) throw new Error(`download failed: HTTP ${response.status}`);
    return response;
  }
  throw new Error("too many redirects");
}

/** D7: per-attempt private temp folders; anything left from an earlier run is removed at start-up. */
export async function removeStaleUpdateDownloads(): Promise<void> {
  const tmp = os.tmpdir();
  for (const entry of await fs.promises.readdir(tmp).catch(() => [] as string[])) {
    if (entry.startsWith(TEMP_PREFIX)) await fs.promises.rm(path.join(tmp, entry), { recursive: true, force: true }).catch(() => {});
  }
}

/** D6: tells the pkg postinstall to reopen the app for this user after the update. */
export function relaunchMarkerPath(home = os.homedir()): string {
  return relaunchMarkerPathFor(home);
}

export function realUpdaterDeps(): UpdaterDeps {
  return {
    async makeTempDir() {
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
      await fs.promises.chmod(dir, 0o700);
      return dir;
    },
    async removeDir(dir) {
      await fs.promises.rm(dir, { recursive: true, force: true });
    },
    async download(url, dest, onProgress, signal) {
      const response = await fetchPinned(url, signal);
      const declared = Number(response.headers.get("content-length") ?? "0");
      const total = declared > 0 ? declared : 0;
      if (total > MAX_INSTALLER_BYTES) throw new Error("installer too large");
      const hash = createHash("sha256");
      const out = fs.createWriteStream(dest, { mode: 0o600 });
      // A write error (full disk, temp folder removed) must reject this download, never surface
      // as an unhandled 'error' event that takes the main process (and the tunnel) down.
      let writeError: Error | null = null;
      out.on("error", (e) => { writeError = e; });
      let bytes = 0;
      let lastReport = 0;
      try {
        const reader = response.body!.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_INSTALLER_BYTES) throw new Error("installer too large");
          hash.update(value);
          if (writeError) throw writeError;
          if (!out.write(value)) {
            await new Promise<void>((resolve, reject) => {
              out.once("drain", () => resolve());
              out.once("error", reject);
            });
          }
          if (bytes - lastReport > 1024 * 1024 || bytes === total) {
            lastReport = bytes;
            onProgress(bytes, total || bytes);
          }
        }
        onProgress(bytes, total || bytes);
      } finally {
        await new Promise<void>((resolve) => out.end(() => resolve()));
      }
      if (writeError) throw writeError;
      return { bytes, sha256: hash.digest("hex"), file: dest };
    },
    async fetchText(url, signal) {
      const response = await fetchPinned(url, signal);
      const text = await response.text();
      if (text.length > MAX_SUMS_BYTES) throw new Error("checksum file too large");
      return text;
    },
    async verifyInstaller(file) {
      if (process.platform !== "darwin") return { ok: false, reason: "In-app updates are only available on macOS for now." };
      try {
        const pkg = await run("/usr/sbin/pkgutil", ["--check-signature", file]);
        if (!pkgutilAccepts(pkg.stdout, TEAM_ID)) return { ok: false, reason: "The installer is not signed by Tunnex." };
      } catch {
        return { ok: false, reason: "The installer is not signed by Tunnex." };
      }
      try {
        // spctl prints its verdict on stderr, and exits non-zero when it rejects.
        const gk = await run("/usr/sbin/spctl", ["-a", "-vv", "-t", "install", file]);
        if (!spctlAccepts(`${gk.stdout}\n${gk.stderr}`)) return { ok: false, reason: "macOS does not accept the installer as notarized." };
      } catch {
        return { ok: false, reason: "macOS does not accept the installer as notarized." };
      }
      return { ok: true };
    },
    async writeRelaunchMarker() {
      const marker = relaunchMarkerPath();
      await fs.promises.mkdir(path.dirname(marker), { recursive: true });
      await fs.promises.writeFile(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
    },
    async openInstaller(file) {
      const error = await shell.openPath(file);
      if (error) throw new Error(error);
    },
    quit() {
      app.quit();
    },
  };
}
