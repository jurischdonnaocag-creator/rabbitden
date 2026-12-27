'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { launchEnvironment, discoverClaude } = require('../src/launcher.cjs');
test('profile launch isolates proxy precedence and does not mutate the parent process environment', () => {
  const base = { HTTPS_PROXY: 'http://old', https_proxy: 'http://old-lower', ALL_PROXY: 'socks5://old', NO_PROXY: '*', CLAUDE_CONFIG_DIR: 'old', ANTHROPIC_API_KEY: 'parent-key', CLAUDE_CODE_OAUTH_TOKEN: 'parent-token', ANTHROPIC_BASE_URL: 'https://other.invalid', CLAUDE_CODE_USE_BEDROCK: '1', KEEP: 'present' };
  const profile = { configDir: path.join(os.tmpdir(), 'profile-a'), workDir: os.tmpdir() };
  const result = launchEnvironment(base, { executable: path.join(os.tmpdir(), 'claude.exe'), profile, port: 17890 });
  assert.equal(result.CLAUDE_CONFIG_DIR, profile.configDir);
  assert.equal(result.HTTPS_PROXY, 'http://127.0.0.1:17890');
  assert.equal(result.HTTP_PROXY, result.HTTPS_PROXY);
  assert.equal(result.NO_PROXY, 'localhost,127.0.0.1,::1');
  assert.equal(result.https_proxy, undefined); assert.equal(result.ALL_PROXY, undefined);
  assert.equal(result.ANTHROPIC_API_KEY, undefined); assert.equal(result.CLAUDE_CODE_OAUTH_TOKEN, undefined); assert.equal(result.ANTHROPIC_BASE_URL, undefined); assert.equal(result.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.equal(result.KEEP, 'present'); assert.equal(base.NO_PROXY, '*');
});
test('launcher rejects non-native executable paths and invalid ports before spawning', () => {
  const profile = { configDir: os.tmpdir(), workDir: os.tmpdir() };
  assert.throws(() => launchEnvironment({}, { executable: 'claude.cmd', profile, port: 17890 }));
  assert.throws(() => launchEnvironment({}, { executable: path.join(os.tmpdir(), 'claude.exe'), profile, port: 0 }));
});
test('discovery accepts an explicit existing exe file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-discover-'));
  const exe = path.join(dir, 'claude.exe'); fs.writeFileSync(exe, 'test fixture; never executed', { mode: 0o755 });
  assert.equal(discoverClaude(exe).path, exe); fs.unlinkSync(exe); fs.rmdirSync(dir);
});
