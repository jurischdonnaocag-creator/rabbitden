'use strict';
// Runs the real main process code with a stubbed electron module.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'main-test-'));
let handler, page, pick = '', body = '';
const webContents = { send() {}, setWindowOpenHandler() {}, on() {} };
const ready = new Promise(resolve => {
  class BrowserWindow { constructor() { this.webContents = webContents; } isDestroyed() { return false; } once() {} show() {} async loadFile(file) { page = pathToFileURL(file).toString(); resolve(); } }
  const app = { isPackaged: false, setPath() {}, setName() {}, getPath: () => data, getVersion: () => require('../package.json').version, requestSingleInstanceLock: () => true, on() {}, whenReady: () => Promise.resolve(), quit() {}, exit(code) { throw new Error(`exit ${code}`); } };
  const dialog = { showOpenDialog: async () => ({ filePaths: [pick] }), showSaveDialog: async () => ({ filePath: pick }), showErrorBox: (_t, m) => { throw new Error(m); } };
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const electron = { app, BrowserWindow, dialog, safeStorage, shell: {}, ipcMain: { handle: (_c, h) => { handler = h; } } };
  const load = Module._load;
  Module._load = (request, ...rest) => request === 'electron' ? electron : load(request, ...rest);
});
global.fetch = async () => new Response(body);
fs.mkdirSync(path.join(data, 'runtime')); fs.writeFileSync(path.join(data, 'runtime', 'sing-box.json'), 'left by a crash');
process.argv.push('--test-data-dir', data);
require('../src/main.cjs');
test.after(() => fs.rmSync(data, { recursive: true, force: true }));
const call = async (name, payload) => { await ready; return handler({ sender: webContents, senderFrame: { url: page } }, name, payload); };
const line = i => `socks5://u:SECRET@h${i}.example.com:1080#N${i}`;

test('startup removes what a crash left behind', async () => { await ready; assert.equal(fs.existsSync(path.join(data, 'runtime')), false); });
test('calls from another page are refused', async () => {
  await ready;
  await assert.rejects(handler({ sender: webContents, senderFrame: { url: 'https://evil.example/' } }, 'state:get'), /窗口来源/);
});
test('subscription import, refresh and failure keep a consistent state', async () => {
  body = Array.from({ length: 350 }, (_, i) => line(i)).join('\n') + '\nhysteria2://x@h.example:1#Old';
  let state = await call('subscription:import', { name: 's', url: 'https://sub.example/SECRET' });
  const [{ id, skippedCount, nodeCount }] = state.subscriptions, chosen = state.nodes[340].id;
  assert.deepEqual([nodeCount, skippedCount], [350, 1]);
  await call('node:select', { id: chosen });
  assert.equal((await call('subscription:refresh', { id })).selectedNodeId, chosen);
  body = 'broken';
  await assert.rejects(call('subscription:refresh', { id }));
  assert.equal((await call('state:get')).nodes.length, 350);
  body = line(0);
  state = await call('subscription:refresh', { id });
  assert.equal(state.selectedNodeId, null);
  assert.doesNotMatch(JSON.stringify(state.logs), /SECRET|sub\.example/);
});
test('connecting and launching are blocked with reasons', async () => {
  await assert.rejects(call('connection:connect', {}), /连接已阻断：.*所选线路/);
  await call('profile:save', { name: 'A', workDir: path.join(data, 'work-a') });
  await assert.rejects(call('claude:launch', {}), /启动已阻断：本地代理连接/);
});
test('resetting one profile leaves the other profile and every record intact', async () => {
  const { profiles } = await call('profile:save', { name: 'B', workDir: path.join(data, 'work-b') });
  for (const p of profiles) { fs.mkdirSync(p.configDir, { recursive: true }); fs.writeFileSync(path.join(p.configDir, '.credentials.json'), p.name); }
  await call('profile:reset', { id: profiles[0].id });
  assert.equal(fs.existsSync(profiles[0].configDir), false);
  assert.equal(fs.readFileSync(path.join(profiles[1].configDir, '.credentials.json'), 'utf8'), 'B');
  assert.deepEqual((await call('state:get')).profiles, profiles);
});
test('rules can be edited, exported and imported; conflicts are refused', async () => {
  let { rules } = await call('rule:save', { domain: 'a.com', action: 'direct' });
  await assert.rejects(call('rule:save', { domain: '*.a.com', action: 'block' }), /已有规则/);
  ({ rules } = await call('rule:save', { id: rules[0].id, domain: 'b.com', action: 'block' }));
  assert.deepEqual(rules.map(r => [r.domain, r.action]), [['b.com', 'block']]);
  pick = path.join(data, 'rules.json');
  await call('rule:export');
  const again = await call('rule:import');
  assert.deepEqual([again.total, again.added, again.skipped.length], [1, 0, 1]);
  await call('rule:delete', { id: rules[0].id });
  assert.equal((await call('rule:import')).added, 1);
});
test('the exported report is redacted', async () => {
  pick = path.join(data, 'report.json');
  await call('report:export');
  assert.doesNotMatch(fs.readFileSync(pick, 'utf8'), /SECRET|sub\.example|h0\.example|work-a/);
});
