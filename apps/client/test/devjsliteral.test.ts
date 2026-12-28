import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { jsLiteral } = require("../dev/jsliteral.cjs") as { jsLiteral: (value: unknown) => string };

const hostile = [
  "</script><script>alert(1)</script>",
  "<!-- x",
  "a & b",
  "line\u2028sep\u2029para",
  `quote " and ' and \\ backslash`,
  "plain",
];

test("jsLiteral round-trips hostile strings and leaves no raw unsafe characters", () => {
  for (const value of hostile) {
    const literal = jsLiteral(value);
    assert.doesNotMatch(literal, /[<>&\u2028\u2029]/, literal);
    assert.equal(literal.includes("/"), false, literal);
    assert.equal(new Function(`return ${literal}`)(), value);
  }
  const nested = { label: hostile[0], port: "8080", list: hostile };
  assert.deepEqual(new Function(`return ${jsLiteral(nested)}`)(), nested);
});

test("jsLiteral output cannot close an inline script element", () => {
  const html = `<script>const v=${jsLiteral(hostile[0])};</script>`;
  assert.equal(html.match(/<\/script/gi)?.length, 1);
});

test("jsLiteral refuses values without a JSON form", () => {
  assert.throws(() => jsLiteral(undefined), TypeError);
  assert.throws(() => jsLiteral(() => 1), TypeError);
});

test("authenticated Beam harness never pastes raw JSON.stringify into renderer code", () => {
  const source = fs
    .readFileSync(path.join(__dirname, "../dev/beam-electron-authenticated.cjs"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.equal(source.includes("${JSON.stringify("), false);
  assert.match(source, /require\("\.\/jsliteral\.cjs"\)/);
});
