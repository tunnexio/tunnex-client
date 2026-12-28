import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { clearLogFiles, rotatedLogPath } from "../src/main/logclear";

test("rotated log path follows electron-log's naming", () => {
  assert.equal(rotatedLogPath(path.join("/x", "main.log")), path.join("/x", "main.old.log"));
});

test("clearing empties the log, keeps the file, and removes the rotated copy", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tnx-log-"));
  try {
    const main = path.join(dir, "main.log");
    fs.writeFileSync(main, "a\nb\n");
    fs.writeFileSync(rotatedLogPath(main), "old\n");
    clearLogFiles(main);
    assert.equal(fs.readFileSync(main, "utf8"), "");
    assert.ok(!fs.existsSync(rotatedLogPath(main)));
    clearLogFiles(main); // idempotent, nothing rotated left
    assert.equal(fs.readFileSync(main, "utf8"), "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("clearing a log that does not exist yet is fine", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tnx-log-"));
  try {
    assert.doesNotThrow(() => clearLogFiles(path.join(dir, "main.log")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
