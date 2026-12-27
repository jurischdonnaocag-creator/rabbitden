'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { check, collect, gate, assertGate } = require('../src/checks.cjs');
const { diagnostics } = require('../src/core.cjs');

test('a pass without evidence, an exception and a timeout are all incomplete', async () => {
  assert.equal(check('a', 'A', 'pass').state, 'incomplete');
  assert.equal((await collect('b', 'B', {}, () => { throw new Error('boom'); })).state, 'incomplete');
  assert.match((await collect('c', 'C', {}, () => new Promise(() => {}), 20)).evidence, /超时/);
  assert.throws(() => check('d', 'D', 'maybe', { evidence: 'x' }));
});
test('only critical checks block, and incomplete evidence blocks like a failure', () => {
  const pass = check('p', 'P', 'pass', { critical: true, evidence: 'seen' });
  const soft = check('s', 'S', 'fail', { evidence: 'bad' });
  const unknown = check('u', 'U', 'incomplete', { critical: true, evidence: 'no answer', remedy: '请重试' });
  assert.equal(gate([pass, soft]).allowed, true);
  assert.deepEqual(gate([pass, soft, unknown]).blocking.map(c => c.id), ['u']);
  assert.throws(() => assertGate([unknown], '连接'), /连接已阻断：U证据不完整（no answer），请重试/);
});
test('diagnostics distinguish our own listener from a foreign one and give evidence for every item', async t => {
  const server = net.createServer(s => s.end());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port, engine = { available: true, version: 'sing-box test' };
  const offline = { lookup: async () => { throw Object.assign(new Error(), { code: 'ENOTFOUND' }); }, request: async () => ({ ok: false, error: 'TIMEOUT' }) };
  const foreign = await diagnostics({ port, engine, connected: false, ...offline });
  const own = await diagnostics({ port, engine, connected: true, ...offline });
  const find = (list, id) => list.find(c => c.id === id);
  assert.equal(find(foreign, 'port').state, 'fail');
  assert.equal(find(own, 'port').state, 'pass');
  assert.equal(gate(foreign).allowed, false);
  assert.equal(gate(own).allowed, true);
  assert.equal(find(await diagnostics({ port, engine: { available: false }, connected: true, ...offline }), 'engine').state, 'fail');
  assert.ok([...foreign, ...own].every(c => c.evidence && c.checkedAt));
});
