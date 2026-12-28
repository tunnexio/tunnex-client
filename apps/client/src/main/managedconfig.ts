// MDM-1 D4/D5/D6 — settings an organization pushes with its MDM.
//
//   macOS:   configuration profile, preference domain `io.tunnex.desktop`
//            (read through NSUserDefaults, which includes /Library/Managed Preferences)
//   Windows: HKLM\SOFTWARE\Policies\Tunnex\Client (read with reg.exe; no native module)
//
// Keys: DisableInAppUpdates (boolean / DWORD 1), ServerURL (string, first-run default only).
// Pure and Electron-free: the platform reads are injected so every rule is unit-tested
// (test/managedconfig.test.ts). Any read error means "no policy", never a failed launch.
import { normalizeServerUrl } from "./serverurl";
import type { ReleaseCheck } from "./releaseview";
import type { UpdateOffer } from "./updateoffer";

export const MANAGED_PREFERENCE_DOMAIN = "io.tunnex.desktop";
export const WINDOWS_POLICY_KEY = "HKLM\\SOFTWARE\\Policies\\Tunnex\\Client";
export const MANAGED_UPDATES_NOTE = "Updates are managed by your organization.";

export type ManagedConfig = {
  /** The organization pushes versions; the app never offers to update itself (D5). */
  disableInAppUpdates: boolean;
  /** Server used when the user has none yet (D6). Null when absent or invalid. */
  serverUrl: string | null;
};

export const NO_POLICY: ManagedConfig = Object.freeze({ disableInAppUpdates: false, serverUrl: null }) as ManagedConfig;

/** Wrong types are ignored: only boolean true or the number 1 turn updates off. */
export function managedConfigFrom(raw: Record<string, unknown>): ManagedConfig {
  const disable = raw.DisableInAppUpdates;
  let serverUrl: string | null = null;
  if (typeof raw.ServerURL === "string" && raw.ServerURL.trim() !== "") {
    try {
      serverUrl = normalizeServerUrl(raw.ServerURL);
    } catch {
      serverUrl = null;
    }
  }
  return { disableInAppUpdates: disable === true || disable === 1, serverUrl };
}

/** `reg query <key>` output → values by name. REG_DWORD becomes a number, REG_SZ a string. */
export function parseRegQuery(stdout: string): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+(REG_[A-Z_]+)\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    const [, name, type, data] = m;
    if (type === "REG_DWORD" && /^0x[0-9a-fA-F]+$/.test(data)) values[name] = parseInt(data, 16);
    else if (type === "REG_SZ") values[name] = data;
  }
  return values;
}

export type ManagedSources = {
  /** Electron systemPreferences.getUserDefault (macOS). */
  macDefault(key: string, type: "boolean" | "string"): unknown;
  /** stdout of `reg query WINDOWS_POLICY_KEY`, or null when the key does not exist (Windows). */
  regQuery(): Promise<string | null>;
};

export async function readManagedConfig(platform: string, sources: ManagedSources): Promise<ManagedConfig> {
  try {
    if (platform === "darwin") {
      return managedConfigFrom({
        DisableInAppUpdates: sources.macDefault("DisableInAppUpdates", "boolean"),
        ServerURL: sources.macDefault("ServerURL", "string"),
      });
    }
    if (platform === "win32") {
      const out = await sources.regQuery();
      return out ? managedConfigFrom(parseRegQuery(out)) : NO_POLICY;
    }
  } catch {
    /* no policy */
  }
  return NO_POLICY;
}

/**
 * D5: with updates managed, the release check still reports the version, but main keeps no
 * offer and the page shows no Update or Download action.
 */
export function applyUpdatePolicy(
  result: { check: ReleaseCheck; offer: UpdateOffer | null },
  policy: ManagedConfig,
): { check: ReleaseCheck; offer: UpdateOffer | null } {
  if (!policy.disableInAppUpdates || result.check.kind !== "available") {
    return policy.disableInAppUpdates ? { check: result.check, offer: null } : result;
  }
  return {
    check: { kind: "available", version: result.check.version, install: "managed", note: MANAGED_UPDATES_NOTE },
    offer: null,
  };
}

/** D6: the server URL to save once at launch, or null. Never replaces a URL the user has. */
export function firstRunServerUrl(current: string, policy: ManagedConfig): string | null {
  return current === "" && policy.serverUrl ? policy.serverUrl : null;
}
