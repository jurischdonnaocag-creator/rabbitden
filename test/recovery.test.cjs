'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { recover } = require('../src/recovery.cjs');
const { stopOrphans } = require('../src/platform.cjs');

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return { base, runtimeDir: path.join(base, 'runtime') };
}
test('after a clean exit nothing is inspected or changed', async t => {
  const { runtimeDir } = setup(t);
  const never = () => { throw new Error('must not run'); };
  assert.deepEqual(await recover({ runtimeDir, hasProxyBackup: false, restoreProxy: never, stopOrphans: never }), []);
});
test('after a crash the proxy is restored, the core stopped and credentials removed; user data stays', async t => {
  const { base, runtimeDir } = setup(t), calls = [];
  fs.mkdirSync(runtimeDir); fs.writeFileSync(path.join(runtimeDir, 'sing-box.json'), 'secret'); fs.writeFileSync(path.join(base, 'profiles.bin'), 'user');
  const notes = await recover({ runtimeDir, hasProxyBackup: true, restoreProxy: async () => calls.push('proxy'), stopOrphans: async () => { calls.push('core'); return 1; } });
  assert.deepEqual(calls, ['proxy', 'core']);
  assert.deepEqual(notes.map(n => n[0]), ['info', 'warn']);
  assert.equal(fs.existsSync(runtimeDir), false);
  assert.equal(fs.readFileSync(path.join(base, 'profiles.bin'), 'utf8'), 'user');
});
test('failures are reported and credentials are still removed', async t => {
  const { runtimeDir } = setup(t), fail = async () => { throw new Error('x'); };
  fs.mkdirSync(runtimeDir); fs.writeFileSync(path.join(runtimeDir, 'a.json'), 'secret');
  const notes = await recover({ runtimeDir, hasProxyBackup: true, restoreProxy: fail, stopOrphans: fail });
  assert.deepEqual(notes.map(n => n[0]), ['error', 'error']);
  assert.equal(fs.existsSync(runtimeDir), false);
});
test('only processes of the exact executable are stopped', { skip: process.platform === 'linux' ? 'needs Windows or macOS' : false, timeout: 60000 }, async t => {
  const { base } = setup(t);
  const run = name => { const dir = path.join(base, name); fs.mkdirSync(dir); const exe = path.join(dir, 'orphan-test.exe'); fs.copyFileSync(process.execPath, exe); return { exe, child: spawn(exe, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }) }; };
  const ours = run('ours'), other = run('other');
  const gone = new Promise(resolve => ours.child.once('exit', resolve));
  try {
    assert.equal(await stopOrphans(ours.exe), 1);
    await gone;
    assert.equal(other.child.exitCode, null);
  } finally { const closed = new Promise(resolve => other.child.once('exit', resolve)); other.child.kill(); await closed; }
});
