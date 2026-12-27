'use strict';
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const NETWORKSETUP = '/usr/sbin/networksetup';
const BYPASS = ['localhost', '127.0.0.1', '*.local', '169.254/16'];
// networksetup reports some failures on stdout while exiting with 0.
function networksetup(args) {
  return new Promise((resolve, reject) => execFile(NETWORKSETUP, args, { timeout: 20000, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }, (error, stdout, stderr) => {
    const text = `${stdout || ''}${stderr || ''}`;
    if (error || /\*\* Error|requires admin|not a recognized network service/i.test(text)) reject(new Error('macOS 拒绝了系统代理操作；请确认当前用户是管理员，或不勾选“系统代理”再连接'));
    else resolve(stdout);
  }));
}
const field = (text, name) => (text.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'm'))?.[1] || '').trim();
const parseServices = text => text.split('\n').slice(1).map(s => s.trim()).filter(s => s && !s.startsWith('*'));
const parseProxy = text => ({ enabled: field(text, 'Enabled') === 'Yes', server: field(text, 'Server'), port: Number(field(text, 'Port')) || 0, auth: field(text, 'Authenticated Proxy Enabled') === '1' });
const parseAuto = text => { const url = field(text, 'URL'); return { enabled: field(text, 'Enabled') === 'Yes', url: url === '(null)' ? '' : url }; };
const parseBypass = text => /^There aren't any bypass domains/.test(text) ? [] : text.split('\n').map(s => s.trim()).filter(Boolean);
async function readProxy(run = networksetup) {
  const result = {};
  for (const service of parseServices(await run(['-listallnetworkservices']))) {
    const [web, secure, auto, bypass] = await Promise.all(['-getwebproxy', '-getsecurewebproxy', '-getautoproxyurl', '-getproxybypassdomains'].map(name => run([name, service])));
    result[service] = { web: parseProxy(web), secure: parseProxy(secure), auto: parseAuto(auto), bypass: parseBypass(bypass) };
  }
  return result;
}
async function writeProxy(service, key, value, run = networksetup) {
  const state = value.enabled ? 'on' : 'off';
  if (key === 'bypass') return run(['-setproxybypassdomains', service, ...(value.length ? value : ['Empty'])]);
  if (key === 'auto') {
    if (value.url) await run(['-setautoproxyurl', service, value.url]);
    return run(['-setautoproxystate', service, state]);
  }
  const name = key === 'web' ? 'webproxy' : 'securewebproxy';
  // Setting a server also switches it on, so the state always comes last.
  await run([`-set${name}`, service, value.server, String(value.port)]);
  return run([`-set${name}state`, service, state]);
}
const same = isDeepStrictEqual;
const sameServer = (a, b) => a.server === b.server && a.port === b.port;
class MacSystemProxy {
  constructor({ load, save, read = readProxy, write = writeProxy }) { this.load = load; this.save = save; this.read = read; this.write = write; }
  async enable(port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('代理端口无效');
    if (this.load()) throw new Error('存在待恢复的系统代理备份，请先断开连接');
    const before = await this.read(), services = Object.keys(before);
    if (!services.length) throw new Error('没有找到可用的网络服务');
    // Its password lives in the keychain and could not be put back afterwards.
    if (services.some(s => before[s].web.auth || before[s].secure.auth)) throw new Error('当前系统代理使用了账号密码，无法保证完整恢复；请不勾选“系统代理”再连接');
    const ours = { enabled: true, server: '127.0.0.1', port, auth: false }, applied = {};
    for (const s of services) applied[s] = { web: ours, secure: ours, auto: { ...before[s].auto, enabled: false }, bypass: BYPASS };
    this.save({ platform: 'darwin', before, applied });
    // The web proxy marks ownership: written first, restored last.
    for (const s of services) for (const key of ['web', 'secure', 'bypass', 'auto']) {
      if (!same(before[s][key], applied[s][key])) await this.write(s, key, applied[s][key]);
    }
    const now = await this.read();
    if (services.some(s => now[s] && (!same(now[s].web, ours) || !same(now[s].secure, ours)))) throw new Error('系统代理未能生效');
  }
  async restore() {
    const saved = this.load();
    if (!saved) return { restored: false, reason: 'no_backup' };
    const current = await this.read();
    // Lets a retry recognise a web proxy that an interrupted restore had half put back.
    const retry = saved.restoring === true;
    if (!retry) this.save({ ...saved, restoring: true });
    let restored = false, changedElsewhere = false;
    for (const [s, before] of Object.entries(saved.before)) {
      const now = current[s], applied = saved.applied[s];
      if (!now) continue;
      const owned = same(now.web, applied.web) || (retry && sameServer(now.web, before.web));
      if (!owned) { if (!same(now, before)) changedElsewhere = true; continue; }
      for (const key of ['secure', 'bypass', 'auto', 'web']) {
        if (same(now[key], before[key])) continue;
        const half = retry && (key === 'web' || key === 'secure') && sameServer(now[key], before[key]);
        const halfAuto = retry && key === 'auto' && now.auto.url === before.auto.url;
        if (same(now[key], applied[key]) || half || halfAuto) { await this.write(s, key, before[key]); restored = true; }
        else changedElsewhere = true;
      }
    }
    this.save(null);
    return { restored, ...(changedElsewhere ? { reason: 'changed_by_other_app' } : {}) };
  }
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Stops only processes started from this exact executable, never another sing-box.
async function stopOrphans(executable) {
  const paths = new Set([executable]);
  try { paths.add(fs.realpathSync(executable)); } catch {}
  const text = await new Promise((resolve, reject) => execFile('/bin/ps', ['-axww', '-o', 'pid=,comm='], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 20000 }, (e, out) => e ? reject(e) : resolve(out)));
  const pids = text.split('\n').map(line => line.match(/^\s*(\d+)\s+(.*?)\s*$/)).filter(m => m && paths.has(m[2]) && Number(m[1]) !== process.pid).map(m => Number(m[1]));
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const pid of pids.filter(alive)) { try { process.kill(pid, signal); } catch (e) { if (e.code !== 'ESRCH') throw e; } }
    for (let i = 0; i < 30 && pids.some(alive); i++) await new Promise(resolve => setTimeout(resolve, 100));
  }
  return pids.length;
}
module.exports = { MacSystemProxy, stopOrphans, readProxy, writeProxy, parseServices, parseProxy, parseAuto, parseBypass, alive };
