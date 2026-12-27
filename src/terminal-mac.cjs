'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { alive } = require('./platform-mac.cjs');
const quote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
// Terminal starts a login shell that reads the user's profile files, so inherited
// logins and proxies are cleared inside the script, not only in our own environment.
function terminalScript({ executable, env, remove, workDir, session, login }) {
  const names = [...new Set(remove.flatMap(n => [n.toLowerCase(), n.toUpperCase()]))];
  return ['#!/bin/bash', 'rm -f -- "$0"', `unset ${names.join(' ')}`,
    ...Object.entries(env).map(([name, value]) => `export ${name}=${quote(value)}`),
    `cd -- ${quote(workDir)} || exit 1`,
    `session=${quote(session)}`, `trap 'rm -f -- "$session"' EXIT`, 'echo $$ > "$session"',
    `${quote(executable)}${login ? ' auth login' : ''}`, ''].join('\n');
}
// Terminal owns the process, so its script reports its pid through a session file.
function watchSession(session, onExit, { interval = 2000, startup = 300000 } = {}) {
  const started = Date.now(); let pid = 0;
  const timer = setInterval(() => {
    let text = ''; try { text = fs.readFileSync(session, 'utf8').trim(); } catch {}
    if (/^\d+$/.test(text)) pid = Number(text);
    if (pid ? (text && alive(pid)) : Date.now() - started < startup) return;
    clearInterval(timer); fs.rmSync(session, { force: true }); onExit();
  }, interval);
  timer.unref();
}
function openTerminal({ executable, env, remove, workDir, login, directory, onExit }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const id = randomUUID(), file = path.join(directory, `${id}.command`), session = path.join(directory, `${id}.pid`);
  fs.writeFileSync(file, terminalScript({ executable, env, remove, workDir, session, login }), { mode: 0o700 });
  return new Promise((resolve, reject) => execFile('/usr/bin/open', ['-a', 'Terminal', file], { timeout: 20000 }, error => {
    if (error) { fs.rmSync(file, { force: true }); return reject(new Error('无法打开 macOS“终端”')); }
    watchSession(session, onExit); resolve();
  }));
}
module.exports = { terminalScript, watchSession, openTerminal };
