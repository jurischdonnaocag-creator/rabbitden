'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scanText, FORBIDDEN } = require('../tools/scan-secrets.cjs');
// Assembled at run time so that this file does not trip the scanner itself.
const join = (...parts) => parts.join('');
test('the scanner finds each kind of private data and masks it', () => {
  const samples = [join('trojan:', '//hunter2pass@node.', 'realhost.io:443'), join('https://', 'panel.realhost.io/api?token', '=abcdef123456'), join('someone', '@', 'realmail.io'), join('C:', '\\Users\\', 'someone\\x'), join('8.8.', '4.4'), join('ghp_', 'a'.repeat(36)), join('-----BEGIN ', 'PRIVATE KEY-----')];
  for (const text of samples) { const found = scanText(text, 'x'); assert.ok(found.length, text); assert.ok(!JSON.stringify(found).includes(text)); }
});
test('documentation addresses and local values are accepted', () => {
  assert.deepEqual(scanText('socks5://u:p@h1.example.com:1080 https://sub.example/x?token=1 127.0.0.1 203.0.113.9 192.168.1.1 sing-box 1.14.10', 'x'), []);
});
test('private and generated files are refused by name', () => {
  for (const name of ['.env', 'a/.env.local', 'reference/x.go', 'dist/a.zip', 'bin/sing-box.exe', 'bin/mac-arm64/sing-box', 'x/.credentials.json']) assert.match(name, FORBIDDEN);
  for (const name of ['src/main.cjs', 'docs/images/nodes.png', 'tools/build.ps1']) assert.doesNotMatch(name, FORBIDDEN);
});
