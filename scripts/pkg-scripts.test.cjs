// MDM-1 — the macOS .pkg preinstall/postinstall reopen logic, run for real without root.
//
// Copies of the committed scripts are run with their one fixed root-only path (the reopen marker)
// moved into a temp folder and the system commands that need root or a console session replaced
// by stubs on PATH (stat, id, pgrep, ps is real, chown, dscl, launchctl). The "running Tunnex" is a
// real child process of this test, so `kill` is the real builtin. Nothing is installed and nothing
// outside the temp folder is touched. Decisions: docs/MDM-1-decisions.md (D1-D3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const scriptsDir = path.join(root, 'apps/client/build/pkg-scripts');
const read = name => fs.readFileSync(path.join(scriptsDir, name), 'utf8').replace(/\r\n/g, '\n');
const MARKER = '/private/var/run/io.tunnex.desktop.reopen-after-install';
const REOPEN_SECTION = '# --- reopen after install (UPD-1 D6, MDM-1 D3) ---';
const skip = process.platform === 'win32' ? 'bash pkg scripts are macOS-only' : false;

test('the pkg scripts are executable in git and the preinstall never uses set -e', { skip }, () => {
  const pre = read('preinstall');
  assert.ok(pre.startsWith('#!/bin/bash\n'));
  assert.doesNotMatch(pre, /^\s*set -e/m, 'a failing preinstall aborts the install');
  assert.match(pre, /\nexit 0\n?$/);
  for (const name of ['preinstall', 'postinstall']) {
    const mode = fs.statSync(path.join(scriptsDir, name)).mode;
    assert.ok(mode & 0o100, `${name} is executable`);
  }
  // The marker is root-only: never /tmp, never /usr/local.
  assert.ok(pre.includes(`REOPEN_MARKER=${MARKER}`));
  assert.ok(read('postinstall').includes(`REOPEN_MARKER=${MARKER}`));
  // The reopen section comes after the new helper is bootstrapped.
  const post = read('postinstall');
  assert.ok(post.indexOf(REOPEN_SECTION) > post.indexOf('launchctl bootstrap system "$PLIST"'));
  assert.equal(post.split('/usr/bin/open -a "$APP"').length - 1, 1, 'exactly one place opens the app');
});

function stubs(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const write = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  write('stat', [
    'last="${@: -1}"',
    'if [ "$last" = /dev/console ]; then printf "%s\\n" "$FAKE_CONSOLE_USER"; exit 0; fi',
    'case "$last" in *relaunch-after-update) printf "%s\\n" "${FAKE_USER_MARKER_OWNER:-$FAKE_CONSOLE_USER}";;',
    '  *) printf "%s\\n" "${FAKE_ROOT_MARKER_OWNER:-root}";; esac',
  ].join('\n'));
  write('id', '[ "$1" = -u ] && [ -n "$FAKE_CONSOLE_UID" ] && { printf "%s\\n" "$FAKE_CONSOLE_UID"; exit 0; }; exit 1');
  write('pgrep', '[ "$1 $2" = "-x Tunnex" ] || exit 2; [ -s "$FAKE_PIDS" ] || exit 1; cat "$FAKE_PIDS"');
  write('chown', 'exit 0');
  write('dscl', 'printf "NFSHomeDirectory: %s\\n" "$FAKE_HOME"');
  write('launchctl', 'printf "%s\\n" "$*" >> "$FAKE_LOG"');
  // Fast polling: the preinstall waits in 1-second steps.
  write('sleep', '/bin/sleep 0.05');
  return bin;
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunnex-pkg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'run', 'io.tunnex.desktop.reopen-after-install');
  fs.mkdirSync(path.dirname(marker));
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, 'Library', 'Application Support', 'Tunnex'), { recursive: true });
  const relocate = text => {
    assert.ok(text.includes(MARKER));
    return text.split(MARKER).join(marker);
  };
  const pre = path.join(dir, 'preinstall');
  fs.writeFileSync(pre, relocate(read('preinstall')), { mode: 0o755 });
  // The postinstall's helper half needs root; only its reopen section is run, under set -e like the
  // real script, with $APP as the real script defines it.
  const full = read('postinstall');
  const at = full.indexOf(REOPEN_SECTION);
  assert.notEqual(at, -1, 'reopen section marker missing from postinstall');
  const post = path.join(dir, 'postinstall-reopen');
  fs.writeFileSync(post, `#!/bin/bash\nset -e\nAPP="/Applications/Tunnex.app"\n${relocate(full.slice(at))}`, { mode: 0o755 });
  const env = {
    PATH: `${stubs(dir)}:/usr/bin:/bin`,
    FAKE_CONSOLE_USER: 'alice',
    FAKE_CONSOLE_UID: String(process.getuid()),
    FAKE_PIDS: path.join(dir, 'pids'),
    FAKE_HOME: home,
    FAKE_LOG: path.join(dir, 'launchctl.log'),
  };
  const run = (file, extra = {}) => new Promise((resolve, reject) => {
    execFile('/bin/bash', [file], { env: { ...env, ...extra }, timeout: 20000 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr })); else resolve({ stdout, stderr });
    });
  });
  const opens = () => (fs.existsSync(env.FAKE_LOG) ? fs.readFileSync(env.FAKE_LOG, 'utf8').trim().split('\n').filter(Boolean) : []);
  const userMarker = path.join(home, 'Library', 'Application Support', 'Tunnex', 'relaunch-after-update');
  // A stand-in for the running app: exits on SIGTERM (graceful, writes a file) or ignores it.
  const app = (graceful = true) => {
    const flag = path.join(dir, `graceful-${Math.random().toString(36).slice(2)}`);
    const body = graceful
      ? `trap 'echo yes > "${flag}"; exit 0' TERM; while :; do /bin/sleep 0.05; done`
      : `trap '' TERM; while :; do /bin/sleep 0.05; done`;
    const child = spawn('/bin/bash', ['-c', body], { stdio: 'ignore' });
    const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
    t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
    fs.appendFileSync(env.FAKE_PIDS, `${child.pid}\n`);
    return { child, exited, quitGracefully: () => fs.existsSync(flag) };
  };
  return { dir, marker, userMarker, env, run, pre, post, opens, app };
}

const settle = () => new Promise(r => setTimeout(r, 300));

test('fresh install, app not running: no marker, no open', { skip }, async t => {
  const s = setup(t);
  await s.run(s.pre);
  assert.equal(fs.existsSync(s.marker), false);
  await s.run(s.post);
  assert.deepEqual(s.opens(), []);
});

test('app open for the console user: SIGTERM quits it gracefully, reopened exactly once', { skip }, async t => {
  const s = setup(t);
  const a = s.app(true);
  await settle();
  await s.run(s.pre);
  const how = await a.exited;
  assert.equal(how.code, 0);
  assert.ok(a.quitGracefully(), 'the app saw SIGTERM and quit by itself');
  assert.equal(fs.readFileSync(s.marker, 'utf8').trim(), String(process.getuid()));
  // pkgbuild runs the scripts twice: the second preinstall must keep the marker.
  await s.run(s.pre);
  assert.ok(fs.existsSync(s.marker));
  await s.run(s.post);
  await s.run(s.post);
  assert.deepEqual(s.opens(), [`asuser ${process.getuid()} sudo -u alice /usr/bin/open -a /Applications/Tunnex.app`]);
  assert.equal(fs.existsSync(s.marker), false);
});

test('an app that ignores SIGTERM is killed after the bounded wait, then reopened once', { skip }, async t => {
  const s = setup(t);
  const a = s.app(false);
  await settle();
  await s.run(s.pre);
  const how = await a.exited;
  assert.equal(how.signal, 'SIGKILL');
  await s.run(s.post);
  assert.equal(s.opens().length, 1);
});

test('in-app update (UPD-1 marker only, app already quit): one open, marker removed', { skip }, async t => {
  const s = setup(t);
  fs.writeFileSync(s.userMarker, '');
  await s.run(s.pre);
  await s.run(s.post);
  await s.run(s.post);
  assert.equal(s.opens().length, 1);
  assert.equal(fs.existsSync(s.userMarker), false);
});

test('both markers present: still exactly one open, both removed', { skip }, async t => {
  const s = setup(t);
  fs.writeFileSync(s.userMarker, '');
  s.app(true);
  await settle();
  await s.run(s.pre);
  await s.run(s.post);
  assert.equal(s.opens().length, 1);
  assert.equal(fs.existsSync(s.userMarker), false);
  assert.equal(fs.existsSync(s.marker), false);
});

test('no console user (login window): app is quit, no marker, no open', { skip }, async t => {
  const s = setup(t);
  const a = s.app(true);
  await settle();
  await s.run(s.pre, { FAKE_CONSOLE_USER: 'loginwindow' });
  await a.exited;
  assert.equal(fs.existsSync(s.marker), false);
  // A leftover marker is still cleared when nobody is logged in.
  fs.writeFileSync(s.marker, `${process.getuid()}\n`);
  await s.run(s.post, { FAKE_CONSOLE_USER: 'loginwindow' });
  assert.deepEqual(s.opens(), []);
  assert.equal(fs.existsSync(s.marker), false);
});

test('an app of another user is quit but not reopened', { skip }, async t => {
  const s = setup(t);
  s.app(true);
  await settle();
  await s.run(s.pre, { FAKE_CONSOLE_UID: '99999' });
  assert.equal(fs.existsSync(s.marker), false);
});

test('marker guards: other uid, stale, not root-owned or a symlink never opens', { skip }, async t => {
  const s = setup(t);
  const cases = [
    ['other uid', () => fs.writeFileSync(s.marker, '12345\n'), {}],
    ['stale', () => { fs.writeFileSync(s.marker, `${process.getuid()}\n`); const old = new Date('2020-01-01'); fs.utimesSync(s.marker, old, old); }, {}],
    ['not root-owned', () => fs.writeFileSync(s.marker, `${process.getuid()}\n`), { FAKE_ROOT_MARKER_OWNER: 'mallory' }],
    ['symlink', () => { const target = path.join(s.dir, 'target'); fs.writeFileSync(target, `${process.getuid()}\n`); fs.symlinkSync(target, s.marker); }, {}],
  ];
  for (const [name, make, extra] of cases) {
    make();
    await s.run(s.post, extra);
    assert.deepEqual(s.opens(), [], name);
    assert.equal(fs.existsSync(s.marker) || fs.lstatSync(path.dirname(s.marker)).isDirectory() && fs.readdirSync(path.dirname(s.marker)).length > 0, false, `${name}: marker removed`);
  }
  assert.ok(fs.existsSync(path.join(s.dir, 'target')), 'removing a symlinked marker never deletes its target');
});
