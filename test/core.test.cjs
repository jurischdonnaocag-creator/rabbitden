'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { normalizeNode, parseSubscription, mergeSubscription, normalizeRule, actionFor, createConfig, testNode } = require('../src/core.cjs');
const { MAX_BYTES } = require('../src/limits.cjs');
const { engine, skip } = require('./engine.cjs');
const UUID = '12345678-1234-1234-1234-123456789abc';

test('node validation prevents invalid destinations, ports and insecure TLS', () => {
  for (const server of ['https://example.com/path', 'evil.com;whoami', 'x\r\nHeader:value', 'user@host', '']) assert.throws(() => normalizeNode({ type: 'http', server, port: 80 }));
  for (const port of [0, 65536, -2, 1.5, '1;whoami', null]) assert.throws(() => normalizeNode({ type: 'http', server: 'example.com', port }));
  assert.throws(() => normalizeNode({ type: 'http', server: 'example.com', port: 443, tls: { enabled: true, insecure: true } }), /证书/);
  assert.throws(() => normalizeNode({ type: 'vless', server: 'example.com', port: 443, uuid: 'bad' }), /UUID/);
  assert.throws(() => normalizeNode({ type: 'trojan', server: 'example.com', port: 443 }), /密码/);
  assert.throws(() => normalizeNode({ type: 'shadowsocks', server: 'example.com', port: 443, password: 'test', method: 'rc4-md5' }), /AEAD/);
  const changedType = normalizeNode({ type: 'vless', server: 'example.com', port: 443, uuid: UUID, username: 'stale', password: 'stale' });
  assert.ok(!Object.hasOwn(changedType, 'username') && !Object.hasOwn(changedType, 'password'));
});

test('normalizes IPv6 and WS transport without accepting injected headers', () => {
  const n = normalizeNode({ type: 'vless', server: '[::1]', port: '443', uuid: UUID, tls: true, serverName: 'example.com', wsPath: '/ws', wsHost: 'example.com' });
  assert.equal(n.server, '::1');
  assert.deepEqual(n.transport, { type: 'ws', path: '/ws', headers: { Host: 'example.com' } });
  assert.throws(() => normalizeNode({ ...n, transport: { type: 'ws', path: '/', headers: { Host: 'x\r\nInjection:true' } } }));
});

test('parses share links and base64 subscriptions without exposing credentials in errors', () => {
  const encoded = Buffer.from('aes-128-gcm:p@ss:word').toString('base64url');
  const input = `ss://${encoded}@proxy.example.com:8388#Test\nsocks5://alice:p%40ss@127.0.0.1:1080#Local`;
  const result = parseSubscription(Buffer.from(input).toString('base64'));
  assert.equal(result.nodes.length, 2);
  assert.equal(result.nodes[0].password, 'p@ss:word');
  assert.equal(result.nodes[1].password, 'p@ss');
  assert.equal(result.nodes[1].name, 'Local');
  const mixed = parseSubscription(`http://127.0.0.1:8080#OK\ntrojan://secret@example.com:443?allowInsecure=1#Bad`);
  assert.equal(mixed.nodes.length, 1);
  assert.equal(mixed.warnings.length, 1);
  assert.ok(!mixed.warnings[0].includes('secret'));
});

test('parses Clash, sing-box, and VMess AEAD while rejecting unsupported plugin', () => {
  const clash = parseSubscription(`proxies:\n  - name: ws\n    type: vless\n    server: example.com\n    port: 443\n    uuid: ${UUID}\n    tls: true\n    network: ws\n    ws-opts:\n      path: /socket\n      headers: {Host: example.com}\n  - name: plugin\n    type: ss\n    server: example.com\n    port: 8388\n    cipher: aes-128-gcm\n    password: test\n    plugin: obfs\n`);
  assert.equal(clash.nodes.length, 1);
  assert.equal(clash.nodes[0].wsPath, '/socket');
  assert.match(clash.warnings[0], /插件/);
  const box = parseSubscription(JSON.stringify({ outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'socks', tag: 'test', server: '127.0.0.1', server_port: 1080, version: '5' }] }));
  assert.equal(box.nodes[0].type, 'socks5');
  assert.equal(box.warnings.length, 1);
  const vmess = parseSubscription('vmess://' + Buffer.from(JSON.stringify({ ps: 'vm', add: 'example.com', port: 443, id: UUID, aid: 0, net: 'tcp', tls: 'tls' })).toString('base64'));
  assert.equal(vmess.nodes[0].security, 'auto');
});

test('subscription errors are explicit and bounded; duplicate nodes deduplicated', () => {
  assert.throws(() => parseSubscription(''), /为空/);
  assert.throws(() => parseSubscription('x'.repeat(MAX_BYTES + 1)), /4 MiB/);
  assert.throws(() => parseSubscription('not a subscription'), /未找到/);
  assert.throws(() => parseSubscription('http://127.0.0.1:8080?unknown=1'), /不支持/);
  assert.equal(parseSubscription('http://127.0.0.1:8080#a\nhttp://127.0.0.1:8080#b').nodes.length, 1);
});

function refresh(state, text) {
  return mergeSubscription({ ...state, subscriptionId: 'sub', incoming: parseSubscription(text).nodes });
}
const line = (host, name, password = 'p') => `socks5://u:${password}@${host}.example.com:1080#${name}`;

test('refreshing a subscription keeps node IDs and the selected node', () => {
  const first = refresh({ nodes: [], selectedNodeId: null }, [line('a', 'A'), line('b', 'B'), line('c', 'C')].join('\n'));
  assert.equal(first.selectedNodeId, first.nodes[0].id);
  const [a, b, c] = first.nodes.map(n => n.id);
  // Stored state goes through JSON; reorder, rename B, and rotate C's password.
  const stored = JSON.parse(JSON.stringify({ nodes: first.nodes, selectedNodeId: b }));
  const second = refresh(stored, [line('c', 'C', 'rotated'), line('b', 'B2'), line('a', 'A')].join('\n'));
  assert.deepEqual(second.nodes.map(n => n.id), [c, b, a]);
  assert.equal(second.nodes[0].password, 'rotated');
  assert.equal(second.selectedNodeId, b);
  assert.equal(second.selectionLost, false);
});

test('a removed selected node is cleared instead of silently switching exits', () => {
  const manual = { ...normalizeNode({ type: 'http', server: '127.0.0.1', port: 8080 }), id: 'manual' };
  const first = refresh({ nodes: [manual], selectedNodeId: 'manual' }, [line('a', 'A'), line('b', 'B')].join('\n'));
  assert.equal(first.selectedNodeId, 'manual');
  const gone = refresh({ nodes: first.nodes, selectedNodeId: first.nodes[2].id }, line('a', 'A'));
  assert.equal(gone.selectedNodeId, null);
  assert.equal(gone.selectionLost, true);
  assert.deepEqual(gone.nodes.map(n => n.name), [manual.name, 'A']);
  assert.equal(refresh(gone, line('a', 'A')).selectedNodeId, null);
});

test('ambiguous names never share an ID, and swapped names follow the actual server', () => {
  const first = refresh({ nodes: [], selectedNodeId: null }, [line('a', 'X'), line('b', 'X'), line('c', 'C')].join('\n'));
  const next = refresh(first, [line('d', 'X'), line('e', 'X'), line('c', 'X'), line('f', 'C')].join('\n'));
  assert.equal(new Set(next.nodes.map(n => n.id)).size, 4);
  assert.equal(next.nodes[2].id, first.nodes[2].id);
  assert.notEqual(next.nodes[3].id, first.nodes[2].id);
});

test('large subscriptions are kept whole and overflow is an explicit error', () => {
  const many = n => Array.from({ length: n }, (_, i) => line(`h${i}`, `N${i}`)).join('\n');
  assert.equal(refresh({ nodes: [], selectedNodeId: null }, many(2000)).nodes.length, 2000);
  assert.throws(() => parseSubscription(many(2001)), /2000/);
  const padded = 'proxies:\n  - {name: a, type: socks5, server: example.com, port: 1080}\n' + '# comment padding\n'.repeat(200000);
  assert.ok(padded.length > 3 * 1024 * 1024);
  assert.equal(parseSubscription(padded).nodes.length, 1);
});

test('import report accounts for every entry without leaking credentials', () => {
  const { report, nodes } = parseSubscription([line('a', 'A'), line('a', 'again'), 'trojan://secret-pass@example.com:443?mystery=secret-value#Bad', 'hysteria2://secret-pass@example.com:443#Other'].join('\n'));
  assert.deepEqual([report.total, report.imported, report.duplicates, report.skipped.length], [4, 1, 1, 2]);
  assert.equal(report.total, nodes.length + report.duplicates + report.skipped.length);
  assert.deepEqual(report.skipped.map(s => [s.index, s.name]), [[3, 'Bad'], [4, 'Other']]);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test('limits are inclusive and state how much was over', () => {
  const many = n => Array.from({ length: n }, (_, i) => line(`h${i}`, `N${i}`)).join('\n');
  assert.throws(() => parseSubscription(many(2003)), /2003 条.*多出 3 条.*未导入任何线路/);
  const head = line('a', 'A') + '\n#';
  const exact = head + 'x'.repeat(MAX_BYTES - head.length);
  assert.equal(parseSubscription(exact).nodes.length, 1);
  assert.throws(() => parseSubscription(exact + 'x'), /4 MiB 上限；未导入任何线路/);
});

test('config binds only loopback and routes direct/block domains explicitly', () => {
  const node = normalizeNode({ type: 'socks5', server: '127.0.0.1', port: 1080 });
  const config = createConfig({ nodes: [node], selectedNodeId: node.id, port: 17890, rules: [{ domain: '*.example.com', action: 'direct' }, { domain: 'blocked.example', action: 'block' }] });
  assert.equal(config.inbounds[0].listen, '127.0.0.1');
  assert.equal(config.inbounds[0].listen_port, 17890);
  assert.equal(config.route.default_domain_resolver, 'local-dns');
  assert.deepEqual(config.route.rules[0], { domain_suffix: ['example.com'], action: 'route', outbound: 'direct' });
  assert.equal(config.route.rules[1].action, 'reject');
  assert.equal(config.route.final, 'proxy');
  assert.throws(() => createConfig({ nodes: [node], selectedNodeId: 'missing' }), /选择/);
  assert.throws(() => createConfig({ nodes: [node], selectedNodeId: node.id, rules: [{ domain: 'example.com', action: 'shell' }] }));
});

test('rules are normalized and the most specific domain is matched first', () => {
  assert.equal(normalizeRule({ domain: ' *.Example.COM ', action: 'direct' }).domain, 'example.com');
  for (const bad of [{ domain: '1.2.3.4', action: 'direct' }, { domain: 'https://x.com', action: 'direct' }, { domain: 'x.com', action: 'other' }, { domain: '', action: 'block' }]) assert.throws(() => normalizeRule(bad));
  const node = normalizeNode({ type: 'socks5', server: '127.0.0.1', port: 1080 });
  const { route } = createConfig({ nodes: [node], selectedNodeId: node.id, rules: [{ domain: 'example.com', action: 'block' }, { domain: 'api.example.com', action: 'proxy' }, { domain: 'off.com', action: 'direct', enabled: false }] });
  assert.deepEqual(route.rules.map(r => r.domain_suffix[0]), ['api.example.com', 'example.com']);
  assert.equal(route.final, 'proxy');
  const rules = [{ domain: 'example.com', action: 'direct' }, { domain: 'api.example.com', action: 'proxy' }, { domain: 'off.com', action: 'block', enabled: false }];
  assert.deepEqual(['example.com', 'x.example.com', 'v1.api.example.com', 'notexample.com', 'off.com'].map(h => actionFor(rules, h)), ['direct', 'direct', 'proxy', 'proxy', 'proxy']);
});

test('TCP test measures a real local socket and labels its limited scope', async () => {
  const server = net.createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const result = await testNode({ type: 'http', server: '127.0.0.1', port });
    assert.equal(result.ok, true);
    assert.equal(typeof result.latencyMs, 'number');
    assert.match(result.detail, /尚未验证/);
  } finally { await new Promise(resolve => server.close(resolve)); }
  const unreachable = await testNode({ type: 'http', server: '127.0.0.1', port });
  assert.equal(unreachable.ok, false);
});

test('all supported protocol configurations pass the distributed sing-box schema', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-core-check-'));
  try {
    const cases = [
      { type: 'http', server: 'example.com', port: 443, tls: true },
      { type: 'socks5', server: '127.0.0.1', port: 1080, username: 'test', password: 'test' },
      { type: 'shadowsocks', server: 'example.com', port: 8388, method: 'aes-128-gcm', password: 'test' },
      { type: 'trojan', server: 'example.com', port: 443, password: 'test' },
      { type: 'vmess', server: 'example.com', port: 443, uuid: UUID, tls: true, wsPath: '/ws', wsHost: 'example.com' },
      { type: 'vless', server: 'example.com', port: 443, uuid: UUID, tls: true }
    ];
    for (const input of cases) {
      const n = normalizeNode(input);
      const config = createConfig({ nodes: [n], selectedNodeId: n.id, rules: [{ domain: 'example.net', action: 'block' }] });
      const file = path.join(dir, `${n.type}.json`);
      fs.writeFileSync(file, JSON.stringify(config));
      const check = spawnSync(engine, ['check', '-c', file], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      assert.equal(check.status, 0, `${n.type}: ${check.stderr || check.error}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
