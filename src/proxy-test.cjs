'use strict';
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createConfig } = require('./core.cjs');

// The only address ever dialled here is the loopback proxy, so a failure cannot
// fall back to a direct connection. Environment proxy settings are not consulted.
function requestThroughProxy({ port, target, timeoutMs = 12000 }) {
  const url = new URL(target);
  const secure = url.protocol === 'https:';
  const authority = `${url.hostname}:${url.port || (secure ? 443 : 80)}`;
  return new Promise(resolve => {
    const started = Date.now();
    let stage = 'core', socket, done = false;
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      connect.destroy(); socket?.destroy();
      resolve(result);
    };
    const fail = detail => finish({ ok: false, stage, latencyMs: null, detail });
    const timer = setTimeout(() => fail('请求超时'), timeoutMs);
    const connect = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: authority, headers: { host: authority }, agent: false });
    connect.once('socket', s => s.once('connect', () => { stage = 'proxy'; }));
    connect.once('error', () => fail(stage === 'core' ? '本地代理核心未响应' : '代理中断了连接'));
    connect.once('response', response => { response.resume(); fail(`代理拒绝建立隧道（HTTP ${response.statusCode}）`); });
    connect.once('connect', (response, raw) => {
      socket = raw;
      raw.on('error', () => {});
      if (response.statusCode !== 200) return fail(`代理拒绝建立隧道（HTTP ${response.statusCode}）`);
      const send = stream => {
        const request = http.request({ createConnection: () => stream, method: 'HEAD', path: url.pathname + url.search, headers: { host: url.host, connection: 'close' } });
        request.once('response', reply => {
          reply.resume(); stage = 'target';
          const ok = reply.statusCode >= 200 && reply.statusCode < 400;
          finish({ ok, stage, status: reply.statusCode, latencyMs: ok ? Date.now() - started : null, detail: `${url.hostname} 经代理返回 HTTP ${reply.statusCode}` });
        });
        request.once('error', () => fail('代理未能完成到目标的连接'));
        request.end();
      };
      if (!secure) return send(raw);
      const wrapped = tls.connect({ socket: raw, servername: url.hostname });
      wrapped.once('secureConnect', () => { wrapped.removeAllListeners('error'); wrapped.on('error', () => {}); send(wrapped); });
      wrapped.once('error', e => { if (/CERT|SELF_SIGNED|ALTNAME|VERIFY/.test(e.code || '')) stage = 'tls'; fail(stage === 'tls' ? '目标证书校验失败，连接可能被线路改写' : '代理未能完成到目标的连接'); });
    });
    connect.end();
  });
}

// The core accepts the local connection before dialling upstream; the reason for a
// failed dial is only in its log. Return fixed words, never log text.
function dialReason(text) {
  const log = text.split('\n').filter(line => line.includes('outbound/')).join('\n');
  if (/407|authentication|auth(?:orization)? (?:failed|required)|invalid (?:user|password|uuid)/i.test(log)) return '上游线路拒绝了认证，请核对用户名和密码';
  if (/no such host|lookup .*(?:fail|error)|NXDOMAIN/i.test(log)) return '无法解析线路服务器域名';
  if (/refused/i.test(log)) return '线路服务器拒绝连接';
  if (/network is unreachable|no route to host|unreachable (?:network|host)/i.test(log)) return '无法到达线路服务器';
  if (/x509|tls:|certificate|reality/i.test(log)) return '与线路服务器的 TLS 握手失败';
  if (/timeout|deadline exceeded/i.test(log)) return '连接线路服务器超时';
  return '';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
async function startCore({ enginePath, node, dir, rules = [], readyMs = 10000 }) {
  const port = await freePort();
  const config = createConfig({ nodes: [node], selectedNodeId: node.id, rules, port });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `node-test-${randomUUID()}.json`);
  let log = '', exited = false, child;
  const stop = async () => {
    if (child && !exited) await new Promise(resolve => { const t = setTimeout(resolve, 4000); child.once('exit', () => { clearTimeout(t); resolve(); }); child.kill(); });
    fs.rmSync(file, { force: true });
  };
  try {
    fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
    child = spawn(enginePath, ['run', '-c', file], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.on('error', () => { exited = true; });
    child.once('exit', () => { exited = true; });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { log = (log + b).slice(-16384); });
    for (const started = Date.now(); ;) {
      if (exited) throw new Error('代理核心未能启动，请核对线路的协议、TLS 和传输设置');
      const up = await new Promise(resolve => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); resolve(true); }); s.once('error', () => resolve(false)); });
      if (up) break;
      if (Date.now() - started > readyMs) throw new Error('代理核心启动超时');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { port, stop, log: () => log };
  } catch (e) { await stop(); throw e; }
}
async function testNodeThroughCore({ enginePath, node, dir, target = 'https://example.com/', timeoutMs }) {
  let core;
  // No rules: every request must use the node being tested.
  try { core = await startCore({ enginePath, node, dir }); }
  catch (e) { return { ok: false, stage: 'core', latencyMs: null, detail: e.message }; }
  try {
    const result = await requestThroughProxy({ port: core.port, target, timeoutMs });
    if (!result.ok && result.stage === 'proxy') {
      // The log line can arrive just after the connection closes.
      let reason = '';
      for (let i = 0; i < 20 && !(reason = dialReason(core.log())); i++) await new Promise(resolve => setTimeout(resolve, 50));
      result.detail = reason || result.detail;
    }
    return result;
  } finally { await core.stop(); }
}
module.exports = { requestThroughProxy, startCore, testNodeThroughCore, dialReason };
