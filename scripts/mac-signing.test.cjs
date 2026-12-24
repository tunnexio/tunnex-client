// S6.5b — macOS signing guards. Signing only runs on a tag with real credentials, so a mistake in
// this wiring would first show up on release day. These checks read the committed files and fail
// on the specific regressions the decision paper (docs/S6.5b-mac-signing-decisions.md) names.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
// Windows runners check files out with CRLF; every check below is written against LF.
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

// Text of one top-level job in ci.yml: from "  <name>:" to the next two-space key or comment
// (the comment block above the next job belongs to that job, not this one).
function job(yml, name) {
  const lines = yml.split('\n');
  const start = lines.findIndex(l => l === `  ${name}:`);
  assert.notEqual(start, -1, `job ${name} missing from ci.yml`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  (#|[A-Za-z0-9_-]+:\s*$)/.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}

// Order of first appearance of each needle, failing if any is missing.
function indexes(text, needles) {
  return needles.map(n => {
    const i = text.indexOf(n);
    assert.notEqual(i, -1, `missing: ${n}`);
    return i;
  });
}

test('D10: unsigned builds stay unsigned — identity null kept, signing settings inert without it', () => {
  const yml = read('apps/client/electron-builder.yml');
  assert.match(yml, /^\s{2}identity: null\s*$/m);
  assert.match(yml, /^\s{2}hardenedRuntime: true\s*$/m);
  assert.match(yml, /^\s{2}notarize: false\s*$/m);
  assert.match(yml, /^\s{2}entitlements: build\/entitlements\.mac\.plist\s*$/m);
  assert.match(yml, /^\s{2}entitlementsInherit: build\/entitlements\.mac\.inherit\.plist\s*$/m);
});

test('D5: electron-builder never re-signs the helper (it would add the inherit entitlements)', () => {
  const yml = read('apps/client/electron-builder.yml');
  const m = yml.match(/^\s{2}signIgnore:\s*\n((?:\s{4}- .*\n)+)/m);
  assert.ok(m, 'mac.signIgnore list missing');
  const patterns = [...m[1].matchAll(/- "(.*)"/g)].map(x => new RegExp(x[1]));
  const helper = '/tmp/x/Tunnex.app/Contents/Resources/helper/tunnex-helper';
  assert.ok(patterns.some(re => re.test(helper)), 'no signIgnore pattern matches the helper');
  const electronHelper = '/tmp/x/Tunnex.app/Contents/Frameworks/Tunnex Helper (Renderer).app';
  assert.ok(!patterns.some(re => re.test(electronHelper)), 'signIgnore must not skip Electron helpers');
});

test('D6: entitlements are allow-jit only — no library-validation or unsigned-memory escape hatches', () => {
  for (const f of ['apps/client/build/entitlements.mac.plist', 'apps/client/build/entitlements.mac.inherit.plist']) {
    const text = read(f);
    const keys = [...text.matchAll(/<key>([^<]+)<\/key>/g)].map(x => x[1]);
    assert.deepEqual(keys, ['com.apple.security.cs.allow-jit'], f);
  }
});

test('D5: helper is Developer-ID signed with hardened runtime and no entitlements when an identity is given', () => {
  const sh = read('apps/client/scripts/stage-helper.sh');
  assert.ok(sh.includes('TUNNEX_MAC_SIGN_IDENTITY'));
  const signed = sh.match(/codesign --force --options runtime --timestamp[^\n]*/);
  assert.ok(signed, 'Developer ID codesign line missing');
  assert.ok(signed[0].includes('--identifier io.tunnex.helper'));
  const codesignLines = sh.split('\n').filter(l => /^\s*codesign /.test(l));
  assert.ok(!codesignLines.some(l => l.includes('--entitlements')), 'the helper must not get entitlements');
  // the ad-hoc path is kept for unsigned builds
  assert.ok(sh.includes('codesign --force --sign - --timestamp=none'));
});

test('D9: postinstall stops the daemon and replaces the file before copying, never force re-signs', () => {
  const sh = read('apps/client/build/pkg-scripts/postinstall');
  assert.ok(!/^codesign --force --sign - "\$DEST"/m.test(sh), 'unconditional ad-hoc re-sign is back');
  const [bootout, rm, cp] = indexes(sh, ['launchctl bootout system "$PLIST"', 'rm -f "$DEST"', 'cp "$HELPER_SRC" "$DEST"']);
  assert.ok(bootout < rm && rm < cp, 'order must be bootout, rm, cp');
  // Unsigned builds still get the S6.5a ad-hoc re-sign; only a Developer ID helper is kept as is.
  assert.match(sh, /if ! codesign -dvv "\$DEST" 2>&1 \| grep -q '\^Authority=Developer ID Application: '; then\n\s+codesign --force --sign - "\$DEST"/);
  assert.ok(sh.lastIndexOf('launchctl bootstrap system "$PLIST"') > cp);
});

test('D1/D2/D11: signing runs only in the tag/dry-run job that names the environment; the matrix never does', () => {
  const yml = read('.github/workflows/ci.yml');
  const signed = job(yml, 'client-macos-signed');
  assert.match(signed, /^\s{4}if: startsWith\(github\.ref, 'refs\/tags\/v'\) \|\| github\.ref == 'refs\/heads\/release\/signing-dryrun'\s*$/m);
  // the dry-run branch never reaches the release job
  assert.match(job(yml, 'release'), /^\s{4}if: startsWith\(github\.ref, 'refs\/tags\/v'\)\s*$/m);
  assert.match(signed, /^\s{4}environment: macos-signing\s*$/m);
  assert.match(signed, /^\s{4}runs-on: macos-(latest|15-intel)\s*$/m);
  assert.ok(!job(yml, 'client').includes('macos-signing'), 'the build matrix must not name the environment');
  assert.ok(!job(yml, 'release').includes('secrets.CSC_'), 'release must not touch signing secrets');
});

test('D3/D4: keychain gets the pinned Apple intermediate and must show both identities as valid', () => {
  const signed = job(read('.github/workflows/ci.yml'), 'client-macos-signed');
  assert.ok(signed.includes('https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer'));
  assert.ok(signed.includes('F16CD3C54C7F83CEA4BF1A3E6A0819C8AAA8E4A1528FD144715F350643D2DF3A'));
  assert.ok(signed.includes('set-key-partition-list'));
  assert.match(signed, /Developer ID Application/);
  assert.match(signed, /Developer ID Installer/);
  assert.ok(signed.includes('--config.mac.identity="$APPLE_TEAM_ID"'));
  assert.ok(!/^\s+CSC_(INSTALLER_)?LINK: \$\{\{/m.test(signed), 'electron-builder must not import CSC_LINK itself (D3)');
});

test('D7: notarize, staple and assess the pkg before checksums; checks run on the final artifacts', () => {
  const signed = job(read('.github/workflows/ci.yml'), 'client-macos-signed');
  const [build, helperCheck, submit, staple, validate, spctl, sums] = indexes(signed, [
    'electron-builder --mac --universal',
    'codesign -dv --entitlements',
    'xcrun notarytool submit',
    'xcrun stapler staple',
    'xcrun stapler validate',
    'spctl -a -vv -t install',
    'sha256sums.sh',
  ]);
  assert.ok(build < helperCheck && helperCheck < submit && submit < staple && staple < validate && validate < spctl && spctl < sums);
  assert.ok(signed.includes('Notarized Developer ID'));
  assert.ok(signed.includes('notarytool log'), 'a rejected submission must print its log');
});

test('D3/D7: temp keychain and key files are removed even when a step fails', () => {
  const signed = job(read('.github/workflows/ci.yml'), 'client-macos-signed');
  const cleanup = signed.slice(signed.lastIndexOf('- name:'));
  assert.match(cleanup, /if: always\(\)/);
  assert.ok(cleanup.includes('security delete-keychain'));
  assert.ok(cleanup.includes('$RUNNER_TEMP'));
});

test('D8: release picks the signed pkg by an explicit branch and says which one shipped', () => {
  const release = job(read('.github/workflows/ci.yml'), 'release');
  assert.match(release, /needs: \[helper, client, installer-integrity, client-macos-signed\]/);
  assert.ok(release.includes('signed-macos/Tunnex-macOS-universal.pkg'));
  assert.ok(release.includes('using the SIGNED macOS installer'));
  assert.ok(release.includes('publishing the UNSIGNED macOS installer'));
});
