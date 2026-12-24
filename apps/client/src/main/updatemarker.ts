// UPD-1 D6 — where the app asks the pkg postinstall to reopen it. Electron-free so the path the
// app writes and the path the postinstall reads are checked against each other in a test.
import * as path from "node:path";

export function relaunchMarkerPathFor(home: string): string {
  return path.join(home, "Library", "Application Support", "Tunnex", "relaunch-after-update");
}
