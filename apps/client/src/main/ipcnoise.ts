// LOG-NOISE-1 — background reads that fail for ordinary reasons (offline, a slow control plane,
// signed out, or a session that changed mid-read) are not errors. Electron logs every rejected
// ipcMain.handle as "Error occurred in handler …" with a stack, which made healthy clients look
// broken. Such handlers resolve null instead and log one warning line.

const EXPECTED_MESSAGES = new Set([
  "fetch failed",
  "control_plane_request_timeout",
  "managed credential is missing",
  "beam_session_changed",
  "beam_organization_required",
]);

/** True for failures a background read should shrug off and retry on its next tick. */
export function isExpectedBackgroundFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "StaleManagedLeaseError" || error.name === "AbortError") return true;
  return EXPECTED_MESSAGES.has(error.message);
}

/** One short line for the log, never a stack trace or a token. */
export function backgroundFailureLine(channel: string, error: unknown): string {
  const reason = error instanceof Error ? (error.name === "Error" ? error.message : error.name) : "unknown";
  return `${channel}: skipped (${reason}); retrying on the next check`;
}

/** Runs a background read; expected failures resolve null with one warning, others still throw. */
export async function quietBackgroundRead<T>(
  channel: string,
  read: () => Promise<T>,
  warn: (line: string) => void,
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (!isExpectedBackgroundFailure(error)) throw error;
    warn(backgroundFailureLine(channel, error));
    return null;
  }
}
