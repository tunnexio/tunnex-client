// UPD-1 D5/D7/D8 — the in-app update flow as a small state machine. Electron-free: every side
// effect is injected, so cancel, failure cleanup and one-at-a-time are unit-tested.
import * as path from "node:path";
import { parseSha256Sums } from "./updateverify";
import type { UpdateOffer } from "./updateoffer";

export type UpdateState =
  | { kind: "idle" }
  | { kind: "downloading"; version: string; received: number; total: number }
  | { kind: "verifying"; version: string }
  | { kind: "ready"; version: string }
  | { kind: "failed"; version: string; reason: string };

export type UpdaterDeps = {
  makeTempDir(): Promise<string>;
  removeDir(dir: string): Promise<void>;
  download(
    url: string,
    dest: string,
    onProgress: (received: number, total: number) => void,
    signal: AbortSignal,
  ): Promise<{ bytes: number; sha256: string; file: string }>;
  fetchText(url: string, signal: AbortSignal): Promise<string>;
  verifyInstaller(file: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  writeRelaunchMarker(): Promise<void>;
  openInstaller(file: string): Promise<void>;
  quit(): void;
};

class Refused extends Error {}

export class Updater {
  private state: UpdateState = { kind: "idle" };
  private running: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private dir: string | null = null;
  private file: string | null = null;

  constructor(private readonly deps: UpdaterDeps, private readonly onState: (s: UpdateState) => void) {}

  current(): UpdateState {
    return this.state;
  }

  private set(s: UpdateState): void {
    this.state = s;
    this.onState(s);
  }

  /** Download and verify `offer`. A second call while one runs joins the running one. */
  start(offer: UpdateOffer): Promise<void> {
    if (this.running) return this.running;
    if (this.state.kind === "ready" && this.state.version === offer.version) return Promise.resolve();
    this.running = this.run(offer).finally(() => {
      this.running = null;
      this.abort = null;
    });
    return this.running;
  }

  private async run(offer: UpdateOffer): Promise<void> {
    await this.discard();
    const abort = new AbortController();
    this.abort = abort;
    const total = offer.installer.size;
    this.set({ kind: "downloading", version: offer.version, received: 0, total });
    try {
      this.dir = await this.deps.makeTempDir();
      const dest = path.join(this.dir, offer.installer.name);
      const got = await this.deps.download(
        offer.installer.url,
        dest,
        (received, t) => this.set({ kind: "downloading", version: offer.version, received, total: t }),
        abort.signal,
      );
      if (abort.signal.aborted) throw new Error("aborted");
      this.set({ kind: "verifying", version: offer.version });
      if (got.bytes !== total) throw new Refused("The download was incomplete or the wrong size.");
      const sums = await this.deps.fetchText(offer.checksumsUrl, abort.signal);
      const expected = parseSha256Sums(sums, offer.installer.name);
      if (!expected) throw new Refused("The release has no checksum for this installer.");
      if (expected !== got.sha256.toLowerCase()) throw new Refused("The installer's checksum does not match the release.");
      const verdict = await this.deps.verifyInstaller(got.file);
      if (!verdict.ok) throw new Refused(verdict.reason);
      if (abort.signal.aborted) throw new Error("aborted");
      this.file = got.file;
      this.set({ kind: "ready", version: offer.version });
    } catch (error) {
      await this.discard();
      if (abort.signal.aborted) {
        this.set({ kind: "idle" });
        return;
      }
      const reason = error instanceof Refused ? error.message : "Tunnex could not download the update.";
      this.set({ kind: "failed", version: offer.version, reason });
    }
  }

  /** Abort a running download/verification, delete what was fetched, return to idle. */
  async cancel(): Promise<void> {
    if (this.running) {
      this.abort?.abort();
      await this.running;
      return;
    }
    await this.discard();
    this.set({ kind: "idle" });
  }

  /** Hand the verified installer to the operating system and quit (graceful quit disconnects). */
  async install(): Promise<void> {
    if (this.state.kind !== "ready" || !this.file) throw new Error("The update is not ready to install.");
    await this.deps.writeRelaunchMarker();
    await this.deps.openInstaller(this.file);
    this.deps.quit();
  }

  private async discard(): Promise<void> {
    const dir = this.dir;
    this.dir = null;
    this.file = null;
    if (dir) await this.deps.removeDir(dir).catch(() => {});
  }
}
