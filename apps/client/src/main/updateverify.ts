// UPD-1 D2/D3 — pure checks used before an installer is allowed to run.
const DOWNLOAD_HOSTS = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);

/** HTTPS to GitHub's release hosts only (the release URL and its asset redirects). */
export function isAllowedDownloadUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.username && !url.password && !url.port && DOWNLOAD_HOSTS.has(url.hostname);
}

/**
 * The SHA-256 for exactly `asset` in a `sha256sum` file (`<hash>  ./name`, `<hash>  name`,
 * `<hash> *name`). Two different hashes for one name is refused.
 */
export function parseSha256Sums(text: string, asset: string): string | null {
  let found: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64}) [ *](?:\.\/)?(.+?)\s*$/.exec(line);
    if (!m || m[2] !== asset) continue;
    const hash = m[1].toLowerCase();
    if (found !== null && found !== hash) return null;
    found = hash;
  }
  return found;
}

/**
 * `pkgutil --check-signature` output: signed for distribution by Apple, and the LEAF certificate
 * is a Developer ID Installer identity of our team. The holder's name is not compared.
 */
export function pkgutilAccepts(output: string, teamId: string): boolean {
  if (!/Status: signed by a developer certificate issued by Apple for distribution/.test(output)) return false;
  const leaf = /^\s*1\.\s+(.+?)\s*$/m.exec(output);
  if (!leaf) return false;
  return leaf[1].startsWith("Developer ID Installer: ") && leaf[1].endsWith(`(${teamId})`);
}

/** `spctl -a -vv -t install` output: Gatekeeper accepts it as notarized Developer ID. */
export function spctlAccepts(output: string): boolean {
  return /: accepted\b/.test(output) && /^source=Notarized Developer ID\s*$/m.test(output);
}
