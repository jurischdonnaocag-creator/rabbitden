'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const profiles = require('../src/profiles.cjs');
const { launchEnvironment } = require('../src/launcher.cjs');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'profiles-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'claude-profiles'), exportRoot = path.join(base, 'profile-exports');
  const make = name => {
    const id = randomUUID(), workDir = path.join(base, `work-${name}`);
    fs.mkdirSync(workDir);
    return { id, name, workDir, configDir: profiles.profileDir(root, id) };
  };
  return { base, root, exportRoot, a: make('a'), b: make('b') };
}

test('each profile owns a distinct config directory directly below the profile root', t => {
  const { root, a, b } = fixture(t);
  assert.notEqual(a.configDir, b.configDir);
  assert.equal(path.dirname(a.configDir), path.resolve(root));
  for (const id of ['', '..', '../x', 'a/b', 'C:\\x', null]) assert.throws(() => profiles.profileDir(root, id), /ID/);
});

test('a profile record pointing at another profile directory is rejected', t => {
  const { root, a, b } = fixture(t);
  assert.doesNotThrow(() => profiles.assertIsolated(root, a));
  assert.throws(() => profiles.assertIsolated(root, { ...a, configDir: b.configDir }), /配置目录/);
});

test('a project directory cannot live inside profile storage, even through a link', t => {
  const { base, root, a, b } = fixture(t);
  fs.mkdirSync(b.configDir, { recursive: true });
  assert.throws(() => profiles.assertIsolated(root, { ...a, workDir: b.configDir }), /项目目录/);
  assert.throws(() => profiles.assertIsolated(root, { ...a, workDir: path.join(root, 'new', 'child') }), /项目目录/);
  const link = path.join(base, 'link');
  fs.symlinkSync(b.configDir, link, 'junction');
  assert.throws(() => profiles.assertIsolated(root, { ...a, workDir: path.join(link, 'child') }), /项目目录/);
});

test('a config directory replaced by a link is rejected', t => {
  const { root, a, b } = fixture(t);
  fs.mkdirSync(b.configDir, { recursive: true });
  fs.symlinkSync(b.configDir, a.configDir, 'junction');
  assert.throws(() => profiles.assertIsolated(root, a), /链接/);
});

function populate(profile, marker) {
  const put = (file, text) => { const p = path.join(profile.configDir, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  put('settings.json', JSON.stringify({ theme: marker }));
  put('CLAUDE.md', `# ${marker}`);
  put('commands/hello.md', marker);
  put('.credentials.json', `login-${marker}`);
  put('.claude.json', JSON.stringify({ oauthAccount: `account-${marker}`, mcpServers: { local: { command: marker } } }));
  put('projects/p/session.jsonl', `history-${marker}`);
}
function snapshot(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => { const p = path.join(e.parentPath, e.name); return [path.relative(dir, p), fs.readFileSync(p, 'utf8')]; }).sort();
}

test('reset exports configuration, deletes the data, and leaves other profiles and projects intact', async t => {
  const { root, exportRoot, a, b } = fixture(t);
  populate(a, 'A'); populate(b, 'B');
  fs.writeFileSync(path.join(a.workDir, 'code.txt'), 'project');
  const before = snapshot(b.configDir);
  const result = await profiles.resetProfile({ root, exportRoot, profile: a });
  assert.equal(fs.existsSync(a.configDir), false);
  assert.deepEqual(fs.readdirSync(root), [b.id]);
  assert.deepEqual(snapshot(b.configDir), before);
  assert.equal(fs.readFileSync(path.join(a.workDir, 'code.txt'), 'utf8'), 'project');
  const exported = Object.fromEntries(snapshot(result.exportDir));
  assert.deepEqual(Object.keys(exported).sort(), ['CLAUDE.md', path.join('commands', 'hello.md'), 'mcp-servers.json', 'profile.json', 'settings.json'].sort());
  assert.equal(JSON.parse(exported['profile.json']).name, 'a');
  assert.deepEqual(JSON.parse(exported['mcp-servers.json']), { local: { command: 'A' } });
  assert.ok(!JSON.stringify(exported).match(/login-A|account-A|history-A/));
});

test('a failed export deletes nothing', async t => {
  const { base, root, a } = fixture(t);
  populate(a, 'A');
  const before = snapshot(a.configDir), blocked = path.join(base, 'blocked');
  fs.writeFileSync(blocked, 'not a directory');
  await assert.rejects(profiles.resetProfile({ root, exportRoot: blocked, profile: a }));
  assert.deepEqual(snapshot(a.configDir), before);
});

test('reset refuses a mismatched directory and handles a profile that was never launched', async t => {
  const { root, exportRoot, a, b } = fixture(t);
  populate(b, 'B');
  await assert.rejects(profiles.resetProfile({ root, exportRoot, profile: { ...a, configDir: b.configDir } }), /配置目录/);
  assert.ok(fs.existsSync(b.configDir));
  const result = await profiles.resetProfile({ root, exportRoot, profile: a });
  assert.ok(fs.existsSync(path.join(result.exportDir, 'profile.json')));
});

test('two profiles launched together, or after switching, never inherit each other\'s login or directory', t => {
  const { base, a, b } = fixture(t);
  const executable = path.join(base, 'claude.exe');
  const first = launchEnvironment({ PATH: 'p' }, { executable, profile: a, port: 17890 });
  // Worst case: the second launch starts from the first one's environment.
  const second = launchEnvironment({ ...first, CLAUDE_CODE_OAUTH_TOKEN: 'a-token', ANTHROPIC_API_KEY: 'a-key' }, { executable, profile: b, port: 17890 });
  assert.equal(first.CLAUDE_CONFIG_DIR, a.configDir);
  assert.equal(second.CLAUDE_CONFIG_DIR, b.configDir);
  assert.ok(!JSON.stringify(second).includes(a.id));
  assert.equal(second.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(second.ANTHROPIC_API_KEY, undefined);
});
