'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { openTerminal } = require('./terminal-mac.cjs');
const isMac = process.platform === 'darwin';
const CLAUDE_FILE = isMac ? 'claude' : 'claude.exe';
const EXPECTED = isMac ? '官方 Claude Code 程序（claude）' : '官方 Claude Code 的原生 .exe 文件';
function isClaudeFile(file) {
  if (!file || !path.isAbsolute(file) || (!isMac && !/\.exe$/i.test(file))) return false;
  try { if (!fs.statSync(file).isFile()) return false; if (isMac) fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; }
}
function discoverClaude(configured = '') {
  // Apps opened from Finder get a minimal PATH, so the usual macOS locations are listed.
  const known = isMac ? [path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'] : [path.join(process.env.USERPROFILE || '', '.local', 'bin')];
  const candidates = [configured, ...[...known, ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean)].map(p => path.join(p, CLAUDE_FILE))];
  const executable = candidates.find(isClaudeFile);
  return { available: Boolean(executable), path: executable || '' };
}
const AUTH = ['anthropic_api_key','anthropic_auth_token','anthropic_base_url','anthropic_custom_headers','anthropic_profile','anthropic_aws_base_url','anthropic_foundry_base_url','claude_code_oauth_token','claude_code_use_bedrock','claude_code_use_vertex','claude_code_use_foundry'];
const REPLACED = ['http_proxy','https_proxy','all_proxy','no_proxy','claude_config_dir'];
function launchEnvironment(base, { executable, profile, port }) {
  if (!path.isAbsolute(executable) || (!isMac && !/\.exe$/i.test(executable))) throw new Error(`请选择${EXPECTED}`);
  if (!profile || !path.isAbsolute(profile.configDir) || !path.isAbsolute(profile.workDir)) throw new Error('账号配置目录不完整');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('代理端口无效');
  const env = { ...base };
  const cleared = new Set([...AUTH, ...REPLACED]);
  // Keep the selected app proxy consistent, including lower-case variables with higher precedence.
  for (const name of Object.keys(env)) {
    if (cleared.has(name.toLowerCase())) delete env[name];
  }
  env.CLAUDE_CONFIG_DIR = profile.configDir;
  env.HTTPS_PROXY = `http://127.0.0.1:${port}`;
  env.HTTP_PROXY = env.HTTPS_PROXY;
  env.NO_PROXY = 'localhost,127.0.0.1,::1';
  env.RABBITDEN_EXE = executable;
  return env;
}
function launchClaude({ executable, profile, port, login = false, terminalDir, onExit = () => {} }) {
  if (!fs.existsSync(executable)) throw new Error('未找到 Claude Code，请先从官方安装并在设置里选择路径');
  fs.mkdirSync(profile.configDir, { recursive: true });
  fs.mkdirSync(profile.workDir, { recursive: true });
  const env = launchEnvironment(process.env, { executable, profile, port });
  const message = '已打开独立配置的 Claude 终端；登录由官方流程完成';
  if (isMac) {
    const own = Object.fromEntries(['CLAUDE_CONFIG_DIR','HTTPS_PROXY','HTTP_PROXY','NO_PROXY'].map(name => [name, env[name]]));
    return openTerminal({ executable, env: own, remove: [...AUTH, ...REPLACED], workDir: profile.workDir, login, directory: terminalDir, onExit }).then(() => ({ ok: true, message }));
  }
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Only fixed code enters PowerShell; the executable path is passed as data in the child environment.
  const script = login ? '& $env:RABBITDEN_EXE auth login' : '& $env:RABBITDEN_EXE';
  const child = spawn(ps, ['-NoLogo', '-NoProfile', '-NoExit', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    cwd: profile.workDir, env, detached: true, windowsHide: false, stdio: 'ignore'
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', onExit);
    child.once('spawn', () => { child.unref(); resolve({ ok: true, pid: child.pid, message }); });
  });
}
module.exports = { AUTH, REPLACED, EXPECTED, isClaudeFile, discoverClaude, launchEnvironment, launchClaude };
