// Clear the client log on request (Logs → Clear). Electron-free so it is unit-tested.
import * as fs from "node:fs";
import * as path from "node:path";

/** electron-log rotates `main.log` to `main.old.log`; clearing means both. */
export function rotatedLogPath(logPath: string): string {
  const ext = path.extname(logPath);
  return ext ? `${logPath.slice(0, -ext.length)}.old${ext}` : `${logPath}.old`;
}

/**
 * Empties the current log and deletes its rotated copy. The file itself stays (the logger keeps
 * appending to it). Throws if the current log cannot be emptied, so the UI can say so.
 */
export function clearLogFiles(logPath: string): void {
  if (fs.existsSync(logPath)) fs.truncateSync(logPath, 0);
  fs.rmSync(rotatedLogPath(logPath), { force: true });
}
