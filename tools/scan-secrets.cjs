'use strict';
// Release gate. Scans tracked files and, with --history, every blob, path, message and
// author in HEAD's history. Matched values are masked so the report itself is safe to share.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const git = (args, input) => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: root, input, maxBuffer: 1 << 29 });
const FORBIDDEN = /(^|\/)(\.env[^/]*|profiles\.bin|\.credentials\.json|\.claude\.json|id_rsa[^/]*|id_ed25519[^/]*)$|\.(pem|key|pfx|p12|exe|asar|7z)$|^(bin\/mac-[^/]*|reference|dist|node_modules|install-smoke-[^/]*)\//i;
const reservedIP = ip => /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|255\.)/.test(ip) || ip.split('.').some(n => n > 255);
const reservedHost = host => /(^|\.)(example|invalid|test|localhost)$|(^|\.)example\.(com|net|org)$|^127\.|^\[?::1/i.test(host) || (/^[\d.]+$/.test(host) && reservedIP(host));
// Synthetic values used by the tests; exact strings only.
const FIXTURES = new Set(['1.2.3.4']);
// Reviewed matches that are not private data: upstream's contact address, package specifiers, toolset versions.
const REVIEWED = [['bin/LICENSE-sing-box.txt', 'e-mail address'], ['pnpm-lock.yaml', 'e-mail address'], ['tools/prepare-builder.ps1', 'public IPv4 address']];
const RULES = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['access token', /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,}|eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]+)/g],
  ['proxy share link', /\b(?:ss|vmess|vless|trojan|socks5?|hysteria2?|hy2|tuic):\/\/[^\s"'`<>\\$]{4,}/gi, m => { const host = m.match(/@(\[[^\]]+\]|[^:/?#]+)/)?.[1]; return host ? reservedHost(host) || !/[.:]/.test(host) : !/^(?:ss|vmess):\/\/[\w+/=-]{16,}/i.test(m); }],
  ['subscription URL', /https?:\/\/[^\s"'`<>)\\]*(?:[?&](?:token|key|uuid)=|\/(?:sub|subscribe|link)\/)[^\s"'`<>)\\]+/gi, m => { try { return reservedHost(new URL(m).hostname); } catch { return false; } }],
  ['e-mail address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, m => /@(users\.noreply\.github\.com|anthropic\.com)$/i.test(m) || reservedHost(m.split('@')[1])],
  ['personal path', /(?:[A-Za-z]:[\\/]+Users|\/home|\/Users)[\\/]+(?!SECRET|Public)[A-Za-z0-9._-]+/g],
  ['public IPv4 address', /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, reservedIP]
];
const mask = s => s.length <= 8 ? '*'.repeat(s.length) : `${s.slice(0, 3)}***（${s.length} 字符）`;
function scanText(text, where) {
  const found = [];
  for (const [kind, pattern, ignore] of RULES) for (const m of text.matchAll(pattern)) {
    if (FIXTURES.has(m[0]) || ignore?.(m[0])) continue;
    found.push({ kind, where: `${where}:${text.slice(0, m.index).split('\n').length}`, value: mask(m[0]) });
  }
  return found;
}
function run(history) {
  const findings = [], seen = new Set();
  let blobs = 0, binary = 0;
  const visit = (name, bytes, where) => {
    if (FORBIDDEN.test(name)) findings.push({ kind: 'forbidden file', where, value: '' });
    blobs++;
    if (bytes.subarray(0, 8000).includes(0)) { binary++; return; }
    findings.push(...scanText(bytes.toString('utf8'), where).filter(f => !REVIEWED.some(([file, kind]) => file === name && kind === f.kind)));
  };
  for (const name of git(['ls-files', '-z']).toString().split('\0').filter(Boolean)) visit(name, fs.readFileSync(path.join(root, name)), name);
  let commits = 0;
  if (history) {
    for (const line of git(['rev-list', '--objects', 'HEAD']).toString().split('\n')) {
      const [id, ...rest] = line.split(' '), name = rest.join(' ');
      if (!name || seen.has(id) || git(['cat-file', '-t', id]).toString().trim() !== 'blob') continue;
      seen.add(id); visit(name, git(['cat-file', 'blob', id]), `历史 ${id.slice(0, 8)} ${name}`);
    }
    const log = git(['log', '--format=%H%x00%an <%ae>%x00%cn <%ce>%x00%B%x1e', 'HEAD']).toString().split('\x1e').filter(x => x.trim());
    commits = log.length;
    for (const entry of log) findings.push(...scanText(entry.replace(/\0/g, '\n'), `提交 ${entry.trim().slice(0, 8)}`));
  }
  return { findings, blobs, binary, commits };
}
module.exports = { scanText, FORBIDDEN };
if (require.main === module) {
  const { findings, blobs, binary, commits } = run(process.argv.includes('--history'));
  for (const f of findings) console.log(`[${f.kind}] ${f.where} ${f.value}`);
  console.log(`scan: ${blobs} files/blobs (${binary} binary: name check only), ${commits} commits, ${findings.length} findings`);
  process.exit(findings.length ? 1 : 0);
}
