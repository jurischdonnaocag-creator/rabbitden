'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redact, report } = require('../src/redact.cjs');

test('addresses, credentials and user names are removed', () => {
  const cases = ['https://sub.example.net/api?token=SECRET', 'vless://SECRET@h.example:443#x', 'password: SECRET', '{"token":"SECRET"}', 'Authorization: Bearer SECRET', 'Basic SECRET==', 'dial 203.0.113.77:443', 'to 2001:db8::77 failed', 'SECRET@mail.example', 'C:\\Users\\SECRET\\x', '/home/SECRET/x', '12345678-1234-1234-1234-123456789abc'];
  for (const text of cases) assert.doesNotMatch(redact(text), /SECRET|203\.0\.113|2001:db8|sub\.example|12345678/, text);
});
test('useful diagnostics stay readable', () => {
  for (const text of ['127.0.0.1:17890 可以监听', '2026-12-26T21:45:40.123Z', 'sing-box version 1.14.10', 'Windows_NT 10.0.26100', '第3条：不支持该分享链接协议', 'localhost ::1']) assert.equal(redact(text), text);
  assert.match(redact('D:\\data\\.reset-12345678-1234-1234-1234-123456789abc-17'), /123456789abc-17$/);
});
test('an exported report carries no names, servers, paths or addresses', () => {
  const output = JSON.stringify(report({ version: '1', settings: { port: 1, theme: 'dark', claudePath: 'C:\\SECRET' }, connection: { status: 'connected' }, engine: { available: true }, cli: { available: true, path: 'C:\\SECRET' },
    profiles: [{ name: 'SECRET', workDir: 'SECRET' }], nodes: [{ id: 'a', name: 'SECRET', server: 'SECRET.example', type: 'http', username: 'SECRET' }], selectedNodeId: 'a',
    subscriptions: [{ name: 'SECRET', url: 'https://SECRET', total: 2, skipped: [{ index: 1, name: 'SECRET', reason: '端口错误' }] }], rules: [{ domain: 'SECRET.example' }], diagnostics: [{ evidence: 'C:\\Users\\SECRET\\p' }], logs: [{ message: 'https://SECRET' }] }));
  assert.doesNotMatch(output, /SECRET/);
  assert.match(output, /端口错误/);
});
