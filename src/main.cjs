'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);
const core = require('./core.cjs');
const { EncryptedStore } = require('./store.cjs');
const { redact, report } = require('./redact.cjs');
const { recover } = require('./recovery.cjs');
const { dataDir } = require('./data-dir.cjs');
const { MAX_BYTES, MAX_RULES } = require('./limits.cjs');
const { createSystemProxy, systemFacts, stopOrphans } = require('./platform.cjs');
const { EXPECTED, isClaudeFile, discoverClaude, launchClaude } = require('./launcher.cjs');
const profileData = require('./profiles.cjs');
const { testNodeThroughCore, requestThroughProxy } = require('./proxy-test.cjs');
const { check, collect, assertGate } = require('./checks.cjs');
const { fetchSubscription } = require('./subscription.cjs');
const selfTestIndex = process.argv.indexOf('--self-test');
const testingIndex = process.argv.indexOf('--test-data-dir');
if (selfTestIndex >= 0) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'rabbitden-selftest-')));
else if (testingIndex >= 0 && path.isAbsolute(process.argv[testingIndex + 1] || '')) app.setPath('userData', process.argv[testingIndex + 1]);
else {
  const directory = dataDir(app.getPath('appData'));
  fs.mkdirSync(directory, { recursive: true });
  app.setPath('userData', directory);
}
app.setName('兔子洞 RabbitDen');
let window, store, db, systemProxy, child, runtimeFile, exiting = false;
let connection = { status: 'disconnected', systemProxy: false };
let engine = { available: false, version: '' };
let diagnostics = [], logs = [];
let actionQueue = Promise.resolve();
const openTerminals = new Map();
const mac = process.platform === 'darwin';
const binDir = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, '..', 'bin', mac ? `mac-${process.arch}` : '');
const enginePath = path.join(binDir, mac ? 'sing-box' : 'sing-box.exe');
const rendererPath = path.join(__dirname, 'renderer', 'index.html');
const rendererURL = pathToFileURL(rendererPath).toString();
const defaults = () => ({ schema: 1, settings: { port: 17890, theme: 'light', claudePath: '' }, profiles: [], selectedProfileId: null, nodes: [], selectedNodeId: null, subscriptions: [], rules: [], proxyBackup: null });
const persist = () => store.write(db);
const safeMessage = e => redact(e?.message || e || '操作失败').slice(0, 500);
function publicState() {
  return JSON.parse(JSON.stringify({
    version: app.getVersion(), platform: process.platform, settings: db.settings,
    profiles: db.profiles, selectedProfileId: db.selectedProfileId,
    nodes: db.nodes.map(n => { const { password, uuid, reality, ...visible } = n; return visible; }),
    selectedNodeId: db.selectedNodeId, subscriptions: db.subscriptions, rules: db.rules, ruleNotes: core.ruleNotes(db.rules),
    connection: { ...connection }, engine, cli: discoverClaude(db.settings.claudePath), diagnostics, logs
  }));
}
function emitState() { if (window && !window.isDestroyed()) window.webContents.send('desktop:event', { type: 'state', state: publicState() }); }
function log(level, message) {
  logs.push({ time: new Date().toISOString(), level, message: redact(message) });
  if (logs.length > 200) logs.shift();
  emitState();
}
function idleRequired() { if (connection.status === 'connected' || connection.status === 'connecting' || child) throw new Error('请先断开代理，再修改线路或连接设置'); }
function getNode(id) { const n = db.nodes.find(n => n.id === id); if (!n) throw new Error('线路不存在'); return n; }
function getProfile(id) { const p = db.profiles.find(p => p.id === (id || db.selectedProfileId)); if (!p) throw new Error('请先创建并选择 Claude 配置'); return p; }
const profileRoot = () => path.join(app.getPath('userData'), 'claude-profiles');
function normalizeProfile(input = {}) {
  const prior = input.id ? getProfile(input.id) : null;
  const name = String(input.name || '').trim();
  if (!name || name.length > 80) throw new Error('配置名称应为 1～80 个字符');
  const id = prior?.id || randomUUID();
  const workDir = input.workDir ? String(input.workDir).trim() : path.join(app.getPath('documents'), 'ClaudeWorkspace', id.slice(0, 8));
  if (!path.isAbsolute(workDir) || workDir.includes('\0')) throw new Error('项目目录必须是绝对路径');
  if (fs.existsSync(workDir) && !fs.statSync(workDir).isDirectory()) throw new Error('项目路径不是目录');
  const profile = { id, name, workDir: path.resolve(workDir), configDir: profileData.profileDir(profileRoot(), id), createdAt: prior?.createdAt || new Date().toISOString() };
  profileData.assertIsolated(profileRoot(), profile);
  return profile;
}
const cliCheck = () => {
  const cli = discoverClaude(db.settings.claudePath);
  return check('claude', '本机官方 Claude Code', cli.available ? 'pass' : 'fail', { critical: true, evidence: cli.available ? cli.path : `未找到${EXPECTED}`, remedy: '请在设置中打开官方安装文档，安装后选择程序' });
};
const profileCheck = p => collect('profile', '配置数据隔离', { critical: true, remedy: '请编辑该配置或重新创建' }, () => {
  try { profileData.assertIsolated(profileRoot(), p); } catch (e) { return { state: 'fail', evidence: e.message }; }
  return { state: 'pass', evidence: `「${p.name}」使用独立目录 ${p.configDir}` };
});
const nodeCheck = () => {
  const node = db.nodes.find(n => n.id === db.selectedNodeId);
  return check('node', '所选线路', node ? 'pass' : 'fail', { critical: true, evidence: node ? `已选择「${node.name}」` : '没有选中的线路', remedy: '请在“线路”中选择一条' });
};
const connectionCheck = () => check('connection', '本地代理连接', connection.status === 'connected' ? 'pass' : 'fail', { critical: true, evidence: `当前状态：${connection.status}`, remedy: '请先连接本地代理' });
async function stopEngine() {
  const current = child; child = null;
  if (current && current.exitCode === null) {
    await new Promise(resolve => { const timer = setTimeout(resolve, 4000); current.once('exit', () => { clearTimeout(timer); resolve(); }); current.kill(); });
  }
  if (runtimeFile) { try { fs.unlinkSync(runtimeFile); } catch {} runtimeFile = null; }
}
async function disconnect() {
  let restoreError;
  try {
    const result = await systemProxy.restore();
    if (result.reason === 'changed_by_other_app') log('warn', '系统代理已由其他程序改变，已保留其当前设置');
    if (result.restored) log('info', '已恢复连接前的系统代理设置');
  } catch (e) { restoreError = e; log('error', '系统代理恢复失败；请再次点击断开重试'); }
  await stopEngine();
  connection = { status: restoreError ? 'error' : 'disconnected', systemProxy: Boolean(db.proxyBackup), ...(restoreError ? { error: safeMessage(restoreError) } : {}) };
  log('info', '本地代理已停止；已打开的 Claude 终端仍保留原配置，需结束旧会话后重新启动');
  if (restoreError) throw restoreError;
  return publicState();
}
async function connect(options = {}) {
  idleRequired();
  if (exiting) throw new Error('程序正在退出');
  assertGate([core.engineCheck(engine), nodeCheck(), await core.portCheck(db.settings.port, false)], '连接');
  connection = { status: 'connecting', systemProxy: false }; emitState();
  try {
    const config = core.createConfig({ nodes: db.nodes, selectedNodeId: db.selectedNodeId, rules: db.rules, port: db.settings.port });
    const runDir = path.join(app.getPath('userData'), 'runtime');
    fs.mkdirSync(runDir, { recursive: true });
    runtimeFile = path.join(runDir, 'sing-box.json');
    fs.writeFileSync(runtimeFile, JSON.stringify(config), { mode: 0o600 });
    try { await execute(enginePath, ['check', '-c', runtimeFile], { windowsHide: true, timeout: 15000 }); }
    catch { throw new Error('代理核心拒绝了配置，请核对协议、TLS 和传输设置'); }
    const proc = spawn(enginePath, ['run', '-c', runtimeFile], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    child = proc;
    let processError = '';
    proc.stderr.on('data', bytes => { processError = safeMessage(bytes.toString().replace(/\x1b\[[0-9;]*m/g, '')); });
    proc.on('error', () => {});
    proc.once('exit', () => {
      if (child !== proc) return;
      child = null;
      connection = { status: 'error', systemProxy: Boolean(db.proxyBackup), error: '代理核心退出，请重新连接或查看线路配置' };
      log('error', connection.error);
      actionQueue = actionQueue.catch(() => {}).then(async () => {
        await disconnect().catch(() => {});
        connection = { status: 'error', systemProxy: Boolean(db.proxyBackup), error: '代理核心已退出，请重新连接' }; emitState();
      });
    });
    await new Promise((resolve, reject) => {
      const start = Date.now();
      const poll = () => {
        if (proc.exitCode !== null || child !== proc) return reject(new Error('核心启动失败：请核对线路协议和配置'));
        const socket = net.connect({ host: '127.0.0.1', port: db.settings.port });
        socket.once('connect', () => { socket.destroy(); resolve(); });
        socket.once('error', () => { socket.destroy(); if (Date.now() - start > 10000) reject(new Error('代理核心启动超时')); else setTimeout(poll, 150); });
      };
      proc.once('error', reject); poll();
    });
    if (exiting || child !== proc) throw new Error('连接已取消');
    if (options.systemProxy === true) await systemProxy.enable(db.settings.port);
    if (exiting || child !== proc) throw new Error('连接已取消');
    connection = { status: 'connected', systemProxy: options.systemProxy === true };
    log('info', `本地代理已就绪，127.0.0.1:${db.settings.port}；上游可用性需通过目标请求验证`);
    return publicState();
  } catch (e) {
    await disconnect().catch(() => {});
    connection = { status: 'error', systemProxy: Boolean(db.proxyBackup), error: safeMessage(e) };
    emitState(); throw new Error(safeMessage(e));
  }
}
async function importSubscription(input = {}, existing) {
  idleRequired();
  const name = String(input.name || existing?.name || '导入订阅').trim().slice(0, 80);
  const url = String(input.url || existing?.url || '').trim();
  const text = String(input.text || '').trim() || (url ? await fetchSubscription(url) : '');
  if (!text) throw new Error('请输入订阅内容或 HTTPS 订阅链接');
  const parsed = core.parseSubscription(text);
  if (!parsed.nodes?.length) throw new Error('没有识别到支持的线路，请检查订阅格式');
  const id = existing?.id || randomUUID();
  const merged = core.mergeSubscription({ nodes: db.nodes, selectedNodeId: db.selectedNodeId, subscriptionId: id, incoming: parsed.nodes });
  db.nodes = merged.nodes; db.selectedNodeId = merged.selectedNodeId;
  db.subscriptions = db.subscriptions.filter(s => s.id !== id);
  db.subscriptions.push({ id, name, url, updatedAt: new Date().toISOString(), nodeCount: merged.imported.length,
    total: parsed.report.total, duplicates: parsed.report.duplicates, skippedCount: parsed.report.skipped.length, skipped: parsed.report.skipped.slice(0, 50) });
  const { total, duplicates, skipped } = parsed.report;
  persist(); log(skipped.length ? 'warn' : 'info', `订阅共 ${total} 条：导入 ${merged.imported.length} 条，跳过重复 ${duplicates} 条，无法导入 ${skipped.length} 条${skipped.length ? `（${skipped.slice(0, 3).map(s => `第${s.index}条：${s.reason}`).join('；')}）` : ''}`);
  if (merged.selectionLost) log('warn', '原来选中的线路已不在订阅中，请重新选择线路后再连接');
  return publicState();
}
const externalHosts = new Set(['code.claude.com', 'claude.com', 'claude.ai', 'docs.anthropic.com', 'github.com', 'sing-box.sagernet.org']);
async function action(name, payload = {}) {
  switch (name) {
    case 'state:get': return publicState();
    case 'node:get': return getNode(payload.id);
    case 'node:save': {
      idleRequired(); const prior = payload.id ? getNode(payload.id) : null;
      const input = { ...prior, ...payload, id: prior?.id || randomUUID() };
      for (const field of ['password', 'uuid']) if (prior && !payload[field]) input[field] = prior[field];
      const node = core.normalizeNode(input);
      if (prior?.subscriptionId) node.subscriptionId = prior.subscriptionId;
      db.nodes = db.nodes.filter(n => n.id !== node.id); db.nodes.push(node);
      db.selectedNodeId ||= node.id; persist(); log('info', '线路已保存'); return publicState();
    }
    case 'node:delete': idleRequired(); db.nodes = db.nodes.filter(n => n.id !== payload.id); if (db.selectedNodeId === payload.id) db.selectedNodeId = db.nodes[0]?.id || null; persist(); return publicState();
    case 'node:select': idleRequired(); getNode(payload.id); db.selectedNodeId = payload.id; persist(); return publicState();
    case 'node:test': {
      if (!engine.available) throw new Error('代理核心缺失，无法测试线路');
      const node = getNode(payload.id);
      const [result, tcp] = await Promise.all([testNodeThroughCore({ enginePath, node, dir: path.join(app.getPath('userData'), 'runtime') }), core.testNode(node)]);
      return result.ok ? result : { ...result, detail: `${result.detail}；服务器端口${tcp.ok ? '可达' : '不可达'}` };
    }
    case 'subscription:import': return importSubscription(payload);
    case 'subscription:refresh': { const s = db.subscriptions.find(s => s.id === payload.id); if (!s?.url) throw new Error('此订阅没有远程链接，请重新粘贴导入'); return importSubscription({}, s); }
    case 'subscription:delete': idleRequired(); db.subscriptions = db.subscriptions.filter(s => s.id !== payload.id); db.nodes = db.nodes.filter(n => n.subscriptionId !== payload.id); if (!db.nodes.some(n => n.id === db.selectedNodeId)) db.selectedNodeId = db.nodes[0]?.id || null; persist(); return publicState();
    case 'rule:save': {
      idleRequired();
      const prior = payload.id ? db.rules.find(r => r.id === payload.id) : null;
      if (payload.id && !prior) throw new Error('规则不存在');
      const rule = core.normalizeRule({ ...prior, ...payload, id: prior?.id });
      if (db.rules.some(r => r.id !== rule.id && r.domain === rule.domain)) throw new Error(`${rule.domain} 已有规则，请先修改或删除原规则`);
      if (!prior && db.rules.length >= MAX_RULES) throw new Error(`分流规则最多 ${MAX_RULES} 条`);
      db.rules = prior ? db.rules.map(r => r.id === rule.id ? rule : r) : [...db.rules, rule];
      persist(); return publicState();
    }
    case 'rule:import': {
      idleRequired();
      const picked = await dialog.showOpenDialog(window, { title: '导入分流规则', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
      if (fs.statSync(picked.filePaths[0]).size > MAX_BYTES) throw new Error(`规则文件超过 ${MAX_BYTES / 1048576} MiB 上限；未导入任何规则`);
      const { rules, ...result } = core.importRules(fs.readFileSync(picked.filePaths[0], 'utf8'), db.rules);
      db.rules = rules; persist();
      log(result.skipped.length ? 'warn' : 'info', `规则文件共 ${result.total} 条：导入 ${result.added} 条，跳过 ${result.skipped.length} 条${result.skipped.length ? `（${result.skipped.slice(0, 5).map(s => `第${s.index}条：${s.reason}`).join('；')}）` : ''}`);
      return result;
    }
    case 'rule:export': {
      const target = await dialog.showSaveDialog(window, { title: '导出分流规则', defaultPath: 'rules.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (!target.canceled && target.filePath) fs.writeFileSync(target.filePath, core.exportRules(db.rules));
      return { filePath: target.filePath || '', canceled: target.canceled };
    }
    case 'rule:delete': idleRequired(); db.rules = db.rules.filter(r => r.id !== payload.id); persist(); return publicState();
    case 'profile:save': { const p = normalizeProfile(payload); db.profiles = db.profiles.filter(x => x.id !== p.id); db.profiles.push(p); db.selectedProfileId ||= p.id; persist(); return publicState(); }
    case 'profile:select': getProfile(payload.id); db.selectedProfileId = payload.id; persist(); return publicState();
    case 'profile:delete': db.profiles = db.profiles.filter(p => p.id !== payload.id); if (db.selectedProfileId === payload.id) db.selectedProfileId = db.profiles[0]?.id || null; persist(); log('info', '配置记录已移除，项目与官方 Claude 数据目录均保留'); return publicState();
    case 'profile:reset': {
      if (!payload.id) throw new Error('请指定要重置的配置');
      const p = getProfile(payload.id);
      if (openTerminals.get(p.id) > 0) throw new Error('请先关闭此配置打开的 Claude 终端，再重置');
      const result = await profileData.resetProfile({ root: profileRoot(), exportRoot: path.join(app.getPath('userData'), 'profile-exports'), profile: p });
      for (const warning of result.warnings) log('warn', warning);
      log('info', `配置「${p.name}」已重置；设置已导出到 ${result.exportDir}`);
      return result;
    }
    case 'profile:open': { const p = getProfile(payload.id); fs.mkdirSync(p.workDir, { recursive: true }); const error = await shell.openPath(p.workDir); if (error) throw new Error(error); return true; }
    case 'path:pick': {
      const result = payload.kind === 'claude'
        ? await dialog.showOpenDialog(window, { title: '选择官方 Claude Code 原生程序', properties: ['openFile'], ...(mac ? { defaultPath: path.join(os.homedir(), '.local', 'bin') } : { filters: [{ name: 'Claude Code', extensions: ['exe'] }] }) })
        : await dialog.showOpenDialog(window, { title: '选择项目目录', properties: ['openDirectory', 'createDirectory'] });
      return { path: result.filePaths[0] || '', canceled: result.canceled };
    }
    case 'claude:launch': {
      const profile = getProfile(payload.profileId);
      const connected = connectionCheck();
      assertGate(connected.state === 'pass' ? [connected, await core.portCheck(db.settings.port, true), cliCheck(), await profileCheck(profile)] : [connected], '启动');
      const cli = discoverClaude(db.settings.claudePath);
      const result = await launchClaude({ executable: cli.path, profile, port: db.settings.port, login: payload.login === true, terminalDir: path.join(app.getPath('userData'), 'terminals'),
        onExit: () => openTerminals.set(profile.id, Math.max(0, (openTerminals.get(profile.id) || 0) - 1)) });
      openTerminals.set(profile.id, (openTerminals.get(profile.id) || 0) + 1);
      log('info', payload.login ? '已打开官方交互登录终端' : '已打开本机 Claude Code 独立配置终端'); return result;
    }
    case 'connection:connect': return connect(payload);
    case 'connection:disconnect': return disconnect();
    case 'settings:save': {
      if (payload.port !== undefined && payload.port !== db.settings.port) idleRequired();
      const port = payload.port === undefined ? db.settings.port : Number(payload.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口应为 1024～65535 的整数');
      const claudePath = payload.claudePath === undefined ? db.settings.claudePath : String(payload.claudePath).trim();
      if (claudePath && !isClaudeFile(claudePath)) throw new Error(`Claude 程序路径无效，请选择${EXPECTED}`);
      db.settings = { port, theme: payload.theme === 'light' ? 'light' : payload.theme === 'dark' ? 'dark' : db.settings.theme, claudePath };
      persist(); return publicState();
    }
    case 'diagnostics:run': {
      const connected = connection.status === 'connected';
      const profile = db.profiles.find(p => p.id === db.selectedProfileId);
      const [base, facts, isolation, proxied] = await Promise.all([
        core.diagnostics({ port: db.settings.port, engine, connected }),
        systemFacts().then(list => list.map(f => check(f.id, f.name, 'info', { evidence: f.detail })), () => [check('facts', '系统信息', 'incomplete', { evidence: '系统查询未完成', remedy: '可稍后重试' })]),
        profile ? profileCheck(profile) : check('profile', '配置数据隔离', 'fail', { critical: true, evidence: '还没有选中的 Claude 配置', remedy: '请先创建并选择一个配置' }),
        connected && core.actionFor(db.rules, 'example.com') !== 'proxy' ? check('proxied', '经代理请求', 'incomplete', { critical: true, evidence: '分流规则让 example.com 不走代理，无法用它验证线路', remedy: '请停用该规则后重新连接，或在“线路”中单独测试' })
          : connected ? collect('proxied', '经代理请求', { critical: true, remedy: '请测试或更换线路' }, async () => { const r = await requestThroughProxy({ port: db.settings.port, target: 'https://example.com/' }); return { state: r.ok ? 'pass' : 'fail', evidence: r.detail, latencyMs: r.latencyMs ?? undefined }; }, 15000)
          : check('proxied', '经代理请求', 'incomplete', { evidence: '尚未连接，没有发出请求', remedy: '连接后可重新检测' })
      ]);
      diagnostics = [...base, nodeCheck(), proxied, cliCheck(), isolation, ...facts];
      emitState(); return diagnostics;
    }
    case 'report:export': {
      const result = await dialog.showSaveDialog(window, { title: '导出本地环境报告', defaultPath: 'RabbitDen-report.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (!result.canceled && result.filePath) {
        fs.writeFileSync(result.filePath, JSON.stringify(report(publicState()), null, 2));
      }
      return { filePath: result.filePath || '', canceled: result.canceled };
    }
    case 'data:open': { const error = await shell.openPath(app.getPath('userData')); if (error) throw new Error(error); return true; }
    case 'logs:clear': logs = []; return publicState();
    case 'external:open': { const u = new URL(payload.url); if (u.protocol !== 'https:' || !externalHosts.has(u.hostname) || u.username || u.password) throw new Error('仅允许打开已知的官方 HTTPS 文档链接'); await shell.openExternal(u.href); return true; }
    default: throw new Error('不支持的操作');
  }
}
async function initialize() {
  store = new EncryptedStore(app.getPath('userData'), safeStorage);
  const loaded = store.read(); db = loaded ? { ...defaults(), ...loaded, settings: { ...defaults().settings, ...loaded.settings } } : defaults();
  systemProxy = createSystemProxy({ load: () => db.proxyBackup, save: value => { db.proxyBackup = value; persist(); } });
  // Test runs use their own data directory and must not touch a real session's core.
  const isolated = selfTestIndex >= 0 || testingIndex >= 0;
  for (const [level, message] of await recover({ runtimeDir: path.join(app.getPath('userData'), 'runtime'), hasProxyBackup: Boolean(db.proxyBackup),
    restoreProxy: () => systemProxy.restore(), stopOrphans: () => isolated ? 0 : stopOrphans(enginePath) })) log(level, message);
  if (fs.existsSync(enginePath)) {
    try { const { stdout } = await execute(enginePath, ['version'], { windowsHide: true, timeout: 10000 }); engine = { available: true, version: stdout.split(/\r?\n/)[0].trim() }; } catch { log('warn', '代理核心无法启动，请重新安装'); }
  }
  if (selfTestIndex >= 0) {
    const { runSelfTest } = require('./selftest.cjs');
    const output = process.argv[selfTestIndex + 1];
    try { await runSelfTest({ core, enginePath, safeStorage, output }); app.exit(0); } catch (e) { if (output) fs.writeFileSync(output, JSON.stringify({ passed: false, error: safeMessage(e) }, null, 2)); app.exit(1); }
    return;
  }
  ipcMain.handle('desktop:invoke', async (event, name, payload) => {
    if (exiting) throw new Error('程序正在退出');
    if (!window || event.sender !== window.webContents || event.senderFrame?.url !== rendererURL) throw new Error('无效的窗口来源');
    const runAction = async () => {
      const snapshot = JSON.stringify(db);
      try { const result = await action(name, payload); emitState(); return result; }
      catch (e) { if (!String(name).startsWith('connection:')) db = JSON.parse(snapshot); throw new Error(safeMessage(e)); }
    };
    const pending = actionQueue.catch(() => {}).then(runAction);
    actionQueue = pending; return pending;
  });
  window = new BrowserWindow({ width: 1260, height: 840, minWidth: 920, minHeight: 650, show: false, backgroundColor: db.settings.theme === 'light' ? '#b7f5db' : '#0b1f28', title: '兔子洞 RabbitDen', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== rendererURL) event.preventDefault(); });
  window.once('ready-to-show', () => window.show());
  await window.loadFile(rendererPath);
  log('info', '本机执行环境已就绪；模型推理使用你在官方 CLI 中配置的远端服务');
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  app.whenReady().then(initialize).catch(error => { dialog.showErrorBox('启动失败', safeMessage(error)); app.exit(1); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (exiting || !systemProxy) return;
    event.preventDefault(); exiting = true;
    actionQueue.catch(() => {}).then(() => disconnect()).catch(() => {}).finally(() => app.exit(0));
  });
}
