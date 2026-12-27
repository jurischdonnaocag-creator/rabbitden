'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { normalizeNode } = require('../src/core.cjs');
const { requestThroughProxy, startCore, testNodeThroughCore, dialReason } = require('../src/proxy-test.cjs');
const { engine, skip } = require('./engine.cjs');

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const close = s => new Promise(r => { s.closeAllConnections?.(); s.close(r); });
async function world(t, { auth } = {}) {
  const w = { hits: 0, tunnels: 0 };
  const target = http.createServer((_q, r) => { w.hits++; r.writeHead(204); r.end(); });
  const sockets = new Set();
  const upstream = http.createServer();
  upstream.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  upstream.on('connect', (req, client, head) => {
    client.on('error', () => {});
    if (auth && req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from(auth).toString('base64')) return client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
    w.tunnels++;
    const [host, port] = req.url.split(':');
    const remote = net.connect(port, host, () => { client.write('HTTP/1.1 200 OK\r\n\r\n'); if (head.length) remote.write(head); remote.pipe(client); client.pipe(remote); });
    remote.on('error', () => client.destroy());
  });
  w.target = `http://127.0.0.1:${await listen(target)}/`;
  w.upstreamPort = await listen(upstream);
  w.cut = async () => { for (const s of sockets) s.destroy(); await close(upstream); };
  w.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-test-'));
  w.node = extra => normalizeNode({ id: 'n', name: 'n', type: 'http', server: '127.0.0.1', port: w.upstreamPort, ...extra });
  t.after(async () => { await close(target); if (upstream.listening) await w.cut(); fs.rmSync(w.dir, { recursive: true, force: true }); });
  return w;
}

test('a working proxy is reported only after the target answered through it', async t => {
  const w = await world(t);
  const result = await requestThroughProxy({ port: w.upstreamPort, target: w.target });
  assert.deepEqual([result.ok, result.stage, result.status, w.hits, w.tunnels], [true, 'target', 204, 1, 1]);
});
test('no proxy listening: fails at the core and never contacts the target, even with proxy bypass variables', async t => {
  const w = await world(t);
  await w.cut();
  const old = process.env.NO_PROXY; process.env.NO_PROXY = '*';
  t.after(() => { if (old === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = old; });
  const result = await requestThroughProxy({ port: w.upstreamPort, target: w.target });
  assert.deepEqual([result.ok, result.stage, w.hits], [false, 'core', 0]);
});
test('a silent proxy times out', async t => {
  const silent = net.createServer(s => s.on('error', () => {}).resume());
  const port = await listen(silent);
  const result = await requestThroughProxy({ port, target: 'http://127.0.0.1:9/', timeoutMs: 200 });
  silent.close();
  assert.deepEqual([result.ok, result.stage, result.detail], [false, 'proxy', '请求超时']);
});
test('dial reasons are fixed words that never repeat log text', () => {
  assert.match(dialReason('using outbound/http[proxy]: dial tcp 203.0.113.9:1080: connection refused'), /拒绝连接/);
  assert.match(dialReason('using outbound/http[proxy]: authentication required'), /认证/);
  assert.equal(dialReason('using outbound/http[proxy]: secret text'), '');
  assert.equal(dialReason('dns: lookup failed, connection refused'), '');
});

test('real core: request travels through the selected node and the temporary config is removed', { skip }, async t => {
  const w = await world(t, { auth: 'user:pass' });
  const result = await testNodeThroughCore({ enginePath: engine, node: w.node({ username: 'user', password: 'pass' }), dir: w.dir, target: w.target });
  assert.deepEqual([result.ok, w.hits, w.tunnels], [true, 1, 1], result.detail);
  assert.deepEqual(fs.readdirSync(w.dir), []);
});
test('real core: wrong credentials and a dead node fail without contacting the target', { skip }, async t => {
  const w = await world(t, { auth: 'user:pass' });
  const denied = await testNodeThroughCore({ enginePath: engine, node: w.node({ username: 'user', password: 'bad' }), dir: w.dir, target: w.target });
  assert.equal(denied.ok, false); assert.match(denied.detail, /认证/);
  await w.cut();
  const dead = await testNodeThroughCore({ enginePath: engine, node: w.node(), dir: w.dir, target: w.target });
  assert.equal(dead.ok, false); assert.match(dead.detail, /拒绝连接/);
  assert.equal(w.hits, 0);
});
test('real core: cutting the node mid-session stops traffic instead of going direct', { skip }, async t => {
  const w = await world(t);
  const core = await startCore({ enginePath: engine, node: w.node(), dir: w.dir });
  try {
    assert.equal((await requestThroughProxy({ port: core.port, target: w.target })).ok, true);
    await w.cut();
    assert.equal((await requestThroughProxy({ port: core.port, target: w.target })).ok, false);
    assert.equal(w.hits, 1);
  } finally { await core.stop(); }
});
test('real core: rules route, bypass and block by domain', { skip }, async t => {
  const w = await world(t);
  const port = new URL(w.target).port;
  const core = await startCore({ enginePath: engine, node: w.node(), dir: w.dir, rules: [{ domain: 'localhost', action: 'direct' }, { domain: 'blocked.localhost', action: 'block' }] });
  try {
    const direct = await requestThroughProxy({ port: core.port, target: `http://localhost:${port}/` });
    assert.equal(w.tunnels, 0);
    if (process.platform === 'win32') assert.deepEqual([direct.ok, w.hits], [true, 1], direct.detail);
    else {
      // Wine lacks the socket call the core's resolver needs, so only the chosen route is observable.
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.match(core.log(), /localhost:\d+ using outbound\/direct/);
    }
    const before = w.hits;
    assert.equal((await requestThroughProxy({ port: core.port, target: `http://blocked.localhost:${port}/` })).ok, false);
    assert.equal((await requestThroughProxy({ port: core.port, target: w.target })).ok, true);
    assert.deepEqual([w.hits, w.tunnels], [before + 1, 1]);
  } finally { await core.stop(); }
});
