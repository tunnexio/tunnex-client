# SCAN-2 — CodeQL `js/bad-code-sanitization` alerts

Written 2026-12-28.

## Problem

Five open CodeQL alerts (#6–#10, medium) all point at
`apps/client/dev/beam-electron-authenticated.cjs`. That script is a local qualification harness
(run by hand against a local control plane). It drives the renderer with
`win.webContents.executeJavaScript(source)` and built `source` by pasting
`JSON.stringify(value)` into a template string:

| Alert | Line | Value pasted into renderer code |
|---|---|---|
| #6, #7 | 142 (`click`) | button label and article name |
| #8, #9 | 201 (`createThroughUI`) | share name and local port |
| #10 | 210 (`createThroughUI`) | link lifetime |

`JSON.stringify` quotes a string but leaves `<`, `>`, `&`, U+2028 and U+2029 as they are, so it
is not a complete escape for generated JavaScript.

## Decisions

### D1. Fix, do not dismiss

Exposure is low: `dev/` is not compiled by `tsconfig.build.json` and is not in the packaged app
(`electron-builder.yml` ships `dist/**` only), and today every value is set by the harness itself
(constant labels, `Desktop qualification <timestamp>`, numbers). We still fix it, because the fix
is small, the harness also pastes a server-supplied share id (line ~451, same pattern, not
flagged), and a correct helper is better than a dismissal that someone has to re-justify.

### D2. One helper, `dev/jsliteral.cjs`

`jsLiteral(value)` returns `JSON.stringify(value)` with `<`, `>`, `&`, `/`, U+2028 and U+2029
replaced by `\uXXXX` escapes. The result is a valid JavaScript literal that evaluates to the same
value and cannot close a `<script>` element or break a line in older engines. `undefined`,
functions and symbols are refused (they would otherwise produce the text `undefined`).

Every value interpolated into `evaluate(...)` source in the harness goes through `jsLiteral`,
including the share id in the quit check (D1).

### D3. Nothing else changes

No change to the CSP, `contextIsolation`, sandbox, preload or IPC allowlist. The harness still
uses `executeJavaScript`; passing data through a new preload channel would widen the production
bridge for a test script.

## Tests

`apps/client/test/devjsliteral.test.ts`:

- values containing `</script>`, `<!--`, `&`, U+2028, U+2029, quotes and backslashes round-trip
  through `eval` unchanged and the output contains none of the raw characters;
- the literal embedded in an inline `<script>` cannot close it;
- `undefined` / functions are refused;
- the harness source (CRLF-normalized) has no `${JSON.stringify(` inside template strings.
