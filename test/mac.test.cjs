'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const mac = require('../src/platform-mac.cjs');
const { terminalScript, watchSession } = require('../src/terminal-mac.cjs');
const { AUTH, REPLACED } = require('../src/launcher.cjs');

const off = () => ({ enabled: false, server: '', port: 0, auth: false });
const initial = () => ({
  'Wi-Fi': { web: { enabled: true, server: '10.0.0.2', port: 8080, auth: false }, secure: off(), auto: { enabled: true, url: 'http://pac.example/p.pac' }, bypass: ['*.corp'] },
  'USB LAN': { web: off(), secure: off(), auto: { enabled: false, url: '' }, bypass: [] }
});
function fixture(state = initial()) {
  let backup = null, failAt = -1, writes = 0;
  const f = { state, get backup() { return backup; }, failOn(n) { writes = 0; failAt = n; } };
  f.proxy = new mac.MacSystemProxy({ load: () => backup, save: v => { backup = structuredClone(v); }, read: async () => structuredClone(f.state),
    write: async (s, key, value) => { if (++writes === failAt) throw new Error('write failed'); f.state[s][key] = structuredClone(value); } });
  return f;
}
test('macOS output is parsed, including disabled services and empty values', () => {
  assert.deepEqual(mac.parseServices('An asterisk (*) denotes that a network service is disabled.\nWi-Fi\n*Bluetooth PAN\nUSB 10/100 LAN\n'), ['Wi-Fi', 'USB 10/100 LAN']);
  assert.deepEqual(mac.parseProxy('Enabled: Yes\nServer: 127.0.0.1\nPort: 7890\nAuthenticated Proxy Enabled: 0\n'), { enabled: true, server: '127.0.0.1', port: 7890, auth: false });
  assert.deepEqual(mac.parseProxy('Enabled: No\nServer: \nPort: 0\nAuthenticated Proxy Enabled: 0\n'), off());
  assert.deepEqual(mac.parseAuto('URL: (null)\nEnabled: No\n'), { enabled: false, url: '' });
  assert.deepEqual(mac.parseBypass("There aren't any bypass domains set on Wi-Fi.\n"), []);
  assert.deepEqual(mac.parseBypass('*.local\n169.254/16\n'), ['*.local', '169.254/16']);
});
test('every network service gets the proxy and is restored exactly', async () => {
  const f = fixture(); await f.proxy.enable(17890);
  for (const s of Object.values(f.state)) { assert.deepEqual([s.web.server, s.web.port, s.secure.port, s.auto.enabled], ['127.0.0.1', 17890, 17890, false]); }
  await assert.rejects(f.proxy.enable(17891), /备份/);
  assert.deepEqual(await f.proxy.restore(), { restored: true });
  assert.deepEqual(f.state, initial()); assert.equal(f.backup, null);
});
test('settings changed by another app are kept, and a removed service is skipped', async () => {
  const f = fixture(); await f.proxy.enable(17890);
  f.state['Wi-Fi'].web.port = 20000; delete f.state['USB LAN'];
  assert.equal((await f.proxy.restore()).reason, 'changed_by_other_app');
  assert.equal(f.state['Wi-Fi'].web.port, 20000);
});
test('a failure at any single write is still fully recoverable', async () => {
  for (let n = 1; n <= 7; n++) {
    const f = fixture(); f.failOn(n);
    await assert.rejects(f.proxy.enable(17890)); f.failOn(-1); await f.proxy.restore();
    assert.deepEqual(f.state, initial(), `enable write ${n}`);
  }
  for (let n = 1; n <= 7; n++) {
    const f = fixture(); await f.proxy.enable(17890); f.failOn(n);
    await assert.rejects(f.proxy.restore()); assert.ok(f.backup); f.failOn(-1); await f.proxy.restore();
    assert.deepEqual(f.state, initial(), `restore write ${n}`);
  }
});
test('a restore interrupted between setting the server and its state can be retried', async () => {
  const f = fixture(); f.state['Wi-Fi'].web.enabled = false; const before = structuredClone(f.state);
  await f.proxy.enable(17890); f.failOn(1); await assert.rejects(f.proxy.restore()); f.failOn(-1);
  f.state['Wi-Fi'].web = { ...before['Wi-Fi'].web, enabled: true };
  await f.proxy.restore(); assert.deepEqual(f.state, before);
});
test('a proxy with a stored password is refused before anything changes', async () => {
  const f = fixture(); f.state['Wi-Fi'].web.auth = true;
  await assert.rejects(f.proxy.enable(17890), /账号密码/); assert.equal(f.backup, null);
});
test('the terminal script clears inherited logins and passes awkward paths as plain data', { skip: process.platform === 'win32' ? 'needs bash' : false }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-term-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const workDir = path.join(base, `it's $(touch pwned) "x"`), out = path.join(base, 'out'), exe = path.join(base, 'fake claude'), session = path.join(base, 's.pid'), file = path.join(base, 'run.command');
  fs.mkdirSync(workDir);
  fs.writeFileSync(exe, `#!/bin/bash\npwd > '${out}'; echo "$@" >> '${out}'; env >> '${out}'; test -s '${session}' && echo SESSION_SEEN >> '${out}'\n`, { mode: 0o755 });
  fs.writeFileSync(file, terminalScript({ executable: exe, env: { CLAUDE_CONFIG_DIR: `/p/it's`, HTTPS_PROXY: 'http://127.0.0.1:17890' }, remove: [...AUTH, ...REPLACED], workDir, session, login: true }), { mode: 0o700 });
  execFileSync('/bin/bash', [file], { env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'leak', CLAUDE_CODE_OAUTH_TOKEN: 'leak', https_proxy: 'http://leak', ALL_PROXY: 'leak', KEEP: 'yes' } });
  const text = fs.readFileSync(out, 'utf8'), lines = text.split('\n');
  assert.equal(fs.realpathSync(lines[0]), fs.realpathSync(workDir)); assert.equal(lines[1], 'auth login');
  assert.doesNotMatch(text, /leak/);
  for (const line of [`CLAUDE_CONFIG_DIR=/p/it's`, 'HTTPS_PROXY=http://127.0.0.1:17890', 'KEEP=yes', 'SESSION_SEEN']) assert.ok(lines.includes(line), line);
  assert.equal(fs.existsSync(file), false); assert.equal(fs.existsSync(session), false); assert.deepEqual(fs.readdirSync(workDir), []);
});
test('a closed terminal is noticed even when its session file is left behind', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-watch-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const session = path.join(base, 's.pid'), child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  fs.writeFileSync(session, String(child.pid)); let ended = false;
  const done = new Promise(resolve => watchSession(session, () => { ended = true; resolve(); }, { interval: 50 }));
  await new Promise(resolve => setTimeout(resolve, 300)); assert.equal(ended, false);
  child.kill('SIGKILL'); await Promise.race([done, new Promise((_, no) => setTimeout(() => no(new Error('not noticed')), 5000))]);
  assert.equal(fs.existsSync(session), false);
});
// Changes the machine's real settings, so it runs only on disposable CI machines.
test('real macOS: the system proxy is applied and restored', { skip: process.platform === 'darwin' && process.env.CI ? false : 'macOS CI only' }, async () => {
  let backup = null; const before = await mac.readProxy();
  const proxy = new mac.MacSystemProxy({ load: () => backup, save: v => { backup = v; } });
  try { await proxy.enable(17890); assert.match(execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' }), /HTTPSPort : 17890/); }
  finally { await proxy.restore(); }
  assert.deepEqual(await mac.readProxy(), before);
});
test('real macOS: Terminal runs the isolated program and its end is noticed', { skip: process.platform === 'darwin' && process.env.CI ? false : 'macOS CI only', timeout: 270000 }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-real-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  // Control: a trivial script that has nothing to do with this app. On some hosted Macs
  // Terminal itself hangs; only then is the check skipped, and the report says so.
  const control = path.join(base, 'control.command'), proof = path.join(base, 'control-ran');
  fs.writeFileSync(control, `#!/bin/bash\ntouch '${proof}'\n`, { mode: 0o755 });
  execFileSync('/usr/bin/open', ['-a', 'Terminal', control], { timeout: 20000 });
  for (let i = 0; i < 120 && !fs.existsSync(proof); i++) await new Promise(resolve => setTimeout(resolve, 1000));
  if (!fs.existsSync(proof)) return t.skip('Terminal does not run any script on this machine');
  const { launchClaude } = require('../src/launcher.cjs');
  const executable = path.join(base, 'claude'), out = path.join(base, 'out');
  fs.writeFileSync(executable, `#!/bin/bash\necho "$CLAUDE_CONFIG_DIR" > '${out}'; sleep 5\n`, { mode: 0o755 });
  const profile = { configDir: path.join(base, 'profile'), workDir: path.join(base, 'work') };
  // The watcher never keeps a process alive by itself; here nothing else would.
  const alive = setInterval(() => {}, 1000); t.after(() => clearInterval(alive));
  const run = (file, args) => { try { return execFileSync(file, args, { encoding: 'utf8', timeout: 15000 }); } catch (e) { return String(e.message); } };
  await new Promise((resolve, reject) => {
    const late = setTimeout(() => {
      if (process.env.RUNNER_TEMP) run('/usr/sbin/screencapture', ['-x', path.join(process.env.RUNNER_TEMP, 'terminal.png')]);
      reject(new Error(`Terminal did not finish.\nran: ${fs.existsSync(out)}\nfiles: ${fs.readdirSync(path.join(base, 'terminals'))}\n${run('/bin/ps', ['-axww', '-o', 'pid=,ppid=,stat=,command=']).split('\n').filter(l => /Terminal|login|bash|claude|\.command|UserNotification|SecurityAgent|CoreServicesUIAgent/.test(l)).join('\n')}`));
    }, 45000);
    launchClaude({ executable, profile, port: 17890, terminalDir: path.join(base, 'terminals'), onExit: () => { clearTimeout(late); resolve(); } }).catch(reject);
  });
  assert.equal(fs.readFileSync(out, 'utf8').trim(), profile.configDir);
  assert.deepEqual(fs.readdirSync(path.join(base, 'terminals')), []);
});
