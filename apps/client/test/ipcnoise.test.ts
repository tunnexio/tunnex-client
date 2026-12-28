// LOG-NOISE-1
import { test } from "node:test";
import assert from "node:assert/strict";
import { backgroundFailureLine, isExpectedBackgroundFailure, quietBackgroundRead } from "../src/main/ipcnoise";

class StaleManagedLeaseError extends Error { constructor() { super("managed lifecycle lease is stale"); this.name = "StaleManagedLeaseError"; } }

test("ordinary background failures are expected; real bugs are not", () => {
  for (const e of [new TypeError("fetch failed"), new Error("control_plane_request_timeout"), new Error("managed credential is missing"), new StaleManagedLeaseError(), new Error("beam_session_changed"), new Error("beam_organization_required")]) {
    assert.ok(isExpectedBackgroundFailure(e), e.message);
  }
  for (const e of [new Error("HTTP 500"), new TypeError("Cannot read properties of undefined"), "fetch failed", null]) {
    assert.ok(!isExpectedBackgroundFailure(e), String(e));
  }
});

test("an expected failure resolves null and logs one line without a stack", async () => {
  const lines: string[] = [];
  const out = await quietBackgroundRead("beam:notifications", async () => { throw new TypeError("fetch failed"); }, l => lines.push(l));
  assert.equal(out, null);
  assert.deepEqual(lines, ["beam:notifications: skipped (TypeError); retrying on the next check"]);
  assert.equal(backgroundFailureLine("x", new Error("control_plane_request_timeout")), "x: skipped (control_plane_request_timeout); retrying on the next check");
  assert.equal(backgroundFailureLine("x", new StaleManagedLeaseError()), "x: skipped (StaleManagedLeaseError); retrying on the next check");
});

test("an unexpected failure still rejects (so it is still logged as an error)", async () => {
  await assert.rejects(quietBackgroundRead("beam:notifications", async () => { throw new Error("HTTP 500"); }, () => {}), /HTTP 500/);
});

test("success passes the value through", async () => {
  assert.deepEqual(await quietBackgroundRead("c", async () => ({ ok: 1 }), () => {}), { ok: 1 });
});
