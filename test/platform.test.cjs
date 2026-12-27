'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SystemProxy } = require('../src/platform.cjs');
const initial = () => ({ ProxyEnable: { exists: true, value: 1, kind: 'DWord' }, ProxyServer: { exists: true, value: '127.0.0.1:10808', kind: 'String' }, ProxyOverride: { exists: true, value: 'intranet.local', kind: 'String' }, AutoConfigURL: { exists: false, value: null, kind: 'String' } });
function fixture() {
  let registry = initial(), backup = null;
  const proxy = new SystemProxy({ load: () => backup, save: v => { backup = v; }, read: async () => structuredClone(registry), write: async v => { registry = { ...registry, ...structuredClone(v) }; } });
  return { proxy, registry: () => registry, backup: () => backup, change: v => { registry = v; } };
}
test('system proxy restores exact prior proxy, bypass and PAC presence after owning a connection', async () => {
  const f = fixture(); await f.proxy.enable(17890);
  assert.equal(f.registry().ProxyServer.value, '127.0.0.1:17890'); assert.deepEqual(f.backup().before, initial());
  assert.deepEqual(await f.proxy.restore(), { restored: true }); assert.deepEqual(f.registry(), initial()); assert.equal(f.backup(), null);
});
test('restore preserves settings already changed by a different application', async () => {
  const f = fixture(); await f.proxy.enable(17890);
  const changed = initial(); changed.ProxyServer.value = '127.0.0.1:20000'; f.change(changed);
  assert.equal((await f.proxy.restore()).reason, 'changed_by_other_app'); assert.equal(f.registry().ProxyServer.value, changed.ProxyServer.value);
});
test('restore preserves a PAC or bypass edit by another app while restoring other owned values', async () => {
  const f = fixture(); await f.proxy.enable(17890);
  const changed = structuredClone(f.registry()); changed.AutoConfigURL = { exists: true, value: 'https://company.invalid/proxy.pac', kind: 'String' }; f.change(changed);
  assert.equal((await f.proxy.restore()).reason, 'changed_by_other_app');
  assert.equal(f.registry().AutoConfigURL.value, 'https://company.invalid/proxy.pac');
  assert.equal(f.registry().ProxyServer.value, initial().ProxyServer.value);
});
test('pending proxy backup cannot be overwritten by a second connection', async () => {
  const f = fixture(); await f.proxy.enable(17890);
  await assert.rejects(f.proxy.enable(17891)); assert.equal(f.backup().before.ProxyServer.value, '127.0.0.1:10808');
});
test('a new third-party server keeps its enabled state even when the original proxy was disabled', async () => {
  const f = fixture(); const before = initial(); before.ProxyEnable.value = 0; f.change(before);
  await f.proxy.enable(17890);
  const other = structuredClone(f.registry()); other.ProxyServer.value = '127.0.0.1:20000'; f.change(other);
  assert.equal((await f.proxy.restore()).reason, 'changed_by_other_app');
  assert.deepEqual(f.registry(), other);
});
test('a partially applied owned configuration is recoverable after a write failure', async () => {
  let registry = initial(), backup = null, first = true;
  const proxy = new SystemProxy({ load: () => backup, save: v => { backup = v; }, read: async () => structuredClone(registry), write: async values => {
    if (first) { first = false; registry.ProxyServer = structuredClone(values.ProxyServer); throw new Error('simulated write failure'); }
    registry = { ...registry, ...structuredClone(values) };
  } });
  await assert.rejects(proxy.enable(17890)); assert.ok(backup);
  assert.equal((await proxy.restore()).restored, true); assert.deepEqual(registry, initial()); assert.equal(backup, null);
});
