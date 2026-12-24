// UPD-1 D2/D4 — turn the website's release answer into an offer the app may act on.
// Pure and Electron-free so every rule is unit-tested (test/updates.test.ts).
import { DESKTOP_RELEASE_ENDPOINT, releaseCheckFor, type ReleaseCheck } from "./releaseview";

/** Our Apple Developer Team ID. Public: it is printed in every signed installer. Never the name. */
export const TEAM_ID = "QHCA5XZBD2";
export const RELEASE_DOWNLOAD_PREFIX = "https://github.com/tunnexio/tunnex-client/releases/download/";
export const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

export type UpdateOffer = {
  version: string;
  installer: { url: string; size: number; name: string };
  checksumsUrl: string;
};

/** The release asset a user on this platform installs; null where there is no installer. */
export function assetNameFor(platform: string, arch: string): string | null {
  if (platform === "darwin") return "Tunnex-macOS-universal.pkg";
  if (platform === "win32" && arch === "x64") return "Tunnex-Windows-x64.exe";
  return null;
}

/** D9: a development build may point at a fixture; a packaged build never does. */
export function releaseEndpoint(isPackaged: boolean, env: Record<string, string | undefined>): string {
  const fixture = env.TUNNEX_UPDATE_FIXTURE;
  return !isPackaged && fixture ? fixture : DESKTOP_RELEASE_ENDPOINT;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

const DOWNLOAD_ONLY_WINDOWS =
  "Windows installers are not code-signed yet, so Tunnex cannot verify an update by itself. Use the download page.";
const DOWNLOAD_ONLY_UNVERIFIABLE = "Tunnex could not verify this release's installer details. Use the download page.";

/**
 * The release check the user sees, plus an offer when the app may download and verify the
 * installer itself. Any doubt about the URLs or size downgrades to the download page; the
 * version is still announced.
 */
export function offerFor(
  currentVersion: string,
  payload: unknown,
  platform: string,
  arch: string,
): { check: ReleaseCheck; offer: UpdateOffer | null } {
  const base = releaseCheckFor(currentVersion, payload);
  if (base.kind !== "available") return { check: base, offer: null };
  const download = (note: string): { check: ReleaseCheck; offer: null } => ({
    check: { ...base, install: "download", note },
    offer: null,
  });
  if (platform === "win32") return download(DOWNLOAD_ONLY_WINDOWS);
  const name = assetNameFor(platform, arch);
  if (!name) return download(DOWNLOAD_ONLY_UNVERIFIABLE);

  const downloads = record(record(payload)?.downloads);
  const asset = record(downloads?.[platform === "darwin" ? "macos" : "windows"]);
  const prefix = `${RELEASE_DOWNLOAD_PREFIX}v${base.version}/`;
  const url = asset?.url;
  const size = asset?.size;
  const checksumsUrl = downloads?.checksums;
  if (
    url !== `${prefix}${name}` ||
    checksumsUrl !== `${prefix}SHA256SUMS` ||
    typeof size !== "number" ||
    !Number.isInteger(size) ||
    size <= 0 ||
    size > MAX_INSTALLER_BYTES
  ) {
    return download(DOWNLOAD_ONLY_UNVERIFIABLE);
  }
  return {
    check: { ...base, install: "in-app" },
    offer: { version: base.version, installer: { url, size, name }, checksumsUrl },
  };
}
