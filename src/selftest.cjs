'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
async function runSelfTest({ core, enginePath, safeStorage, output }) {
  const checks = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rabbitden-local-test-'));
  const marker = 'RABBITDEN_LOCAL_' + randomUUID();
  let target, upstream, proc, visits = 0;
  try {
    const { EncryptedStore } = require('./store.cjs');
    const store = new EncryptedStore(dir, safeStorage);
    store.write({ marker, password: 'local-test-credential' });
    if (store.read().marker !== marker || fs.readFileSync(store.file).includes(Buffer.from('local-test-credential'))) throw new Error('加密保存或读取未通过');
    checks.push({ name: 'Windows 凭据加密保存及读取', passed: true });
    target = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(marker); });
    const targetPort = await listen(target);
    upstream = http.createServer((req, res) => {
      visits++;
      let url; try { url = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
      if (url.hostname !== '127.0.0.1' || Number(url.port) !== targetPort) { res.writeHead(403); return res.end(); }
      const forward = http.request(url, { method: req.method, headers: req.headers }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
      forward.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(forward);
    });
    upstream.on('connect', (req, client, head) => {
      visits++;
      if (req.url !== `127.0.0.1:${targetPort}`) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
      const remote = net.connect(targetPort, '127.0.0.1', () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) remote.write(head); remote.pipe(client); client.pipe(remote); });
      remote.on('error', () => client.destroy()); client.on('error', () => remote.destroy());
      client.on('close', () => remote.destroy()); remote.on('close', () => client.destroy());
    });
    const upstreamPort = await listen(upstream);
    const portHolder = net.createServer(); const localPort = await listen(portHolder); await close(portHolder);
    const node = core.normalizeNode({ id: 'self-test', name: '仅本机测试线路', type: 'http', server: '127.0.0.1', port: upstreamPort });
    const config = core.createConfig({ nodes: [node], selectedNodeId: node.id, rules: [], port: localPort });
    const configFile = path.join(dir, 'local-test.json'); fs.writeFileSync(configFile, JSON.stringify(config));
    await run(enginePath, ['check', '-c', configFile], { windowsHide: true, timeout: 10000 });
    checks.push({ name: '真实 sing-box 核心配置检查', passed: true });
    proc = spawn(enginePath, ['run', '-c', configFile], { windowsHide: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = () => { const s = net.connect(localPort, '127.0.0.1'); s.on('connect', () => { s.destroy(); resolve(); }); s.on('error', () => { s.destroy(); if (Date.now() - started > 8000) reject(new Error('核心未启动')); else setTimeout(poll, 100); }); };
      proc.once('error', reject); poll();
    });
    const body = await new Promise((resolve, reject) => {
      const request = http.get({ hostname: '127.0.0.1', port: localPort, path: `http://127.0.0.1:${targetPort}/self-test`, headers: { host: `127.0.0.1:${targetPort}` }, timeout: 10000 }, response => {
        let text = ''; response.on('data', c => text += c); response.on('end', () => response.statusCode === 200 ? resolve(text) : reject(new Error(`本机代理响应 ${response.statusCode}`)));
      });
      request.on('timeout', () => request.destroy(new Error('本机代理测试超时'))); request.on('error', reject);
    });
    if (body !== marker || visits < 1) throw new Error('请求未经过所选上游代理');
    checks.push({ name: '真实核心 → 所选本机上游 → 本机目标完整转发', passed: true, upstreamRequests: visits });
    const { launchEnvironment } = require('./launcher.cjs');
    const profile = { configDir: path.join(dir, 'profile'), workDir: dir };
    const env = launchEnvironment({ https_proxy: 'http://obsolete.invalid', NO_PROXY: '*', OTHER: 'keep' }, { executable: path.join(dir, 'claude.exe'), profile, port: localPort });
    if (env.https_proxy || env.NO_PROXY === '*' || env.CLAUDE_CONFIG_DIR !== profile.configDir || env.OTHER !== 'keep') throw new Error('启动环境隔离未通过');
    checks.push({ name: 'CLI 启动配置目录及代理环境隔离', passed: true });
    const report = { passed: true, at: new Date().toISOString(), checks, limitations: ['未调用真实 Claude 模型或账号；需安装官方 CLI 并自行登录', '未更改系统代理、DNS、IPv6、时区或防火墙', '本机转发测试不证明任意外部付费线路可用'] };
    if (!output || !path.isAbsolute(output)) throw new Error('自检报告需要绝对输出路径');
    fs.writeFileSync(output, JSON.stringify(report, null, 2)); return report;
  } finally {
    if (proc) { await new Promise(resolve => { if (proc.exitCode !== null) return resolve(); const t = setTimeout(resolve, 3000); proc.once('exit', () => { clearTimeout(t); resolve(); }); proc.kill(); }); }
    if (upstream) await close(upstream); if (target) await close(target);
    // Remove only the fixed test-owned credential and runtime files. The directory is kept for diagnostics.
    for (const name of ['profiles.bin', 'local-test.json']) { try { fs.unlinkSync(path.join(dir, name)); } catch {} }
  }
}
module.exports = { runSelfTest };
