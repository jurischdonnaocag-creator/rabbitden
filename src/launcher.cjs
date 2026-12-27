'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
function discoverClaude(configured = '') {
  const candidates = [configured,
    path.join(process.env.USERPROFILE || '', '.local', 'bin', 'claude.exe'),
    ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(p => path.join(p, 'claude.exe'))];
  const executable = candidates.find(p => p && path.isAbsolute(p) && /\.exe$/i.test(p) && fs.existsSync(p) && fs.statSync(p).isFile());
  return { available: Boolean(executable), path: executable || '' };
}
function launchEnvironment(base, { executable, profile, port }) {
  if (!path.isAbsolute(executable) || !/\.exe$/i.test(executable)) throw new Error('请选择官方 Claude Code 的原生 .exe 文件');
  if (!profile || !path.isAbsolute(profile.configDir) || !path.isAbsolute(profile.workDir)) throw new Error('账号配置目录不完整');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('代理端口无效');
  const env = { ...base };
  const inheritedAuth = new Set(['anthropic_api_key','anthropic_auth_token','anthropic_base_url','anthropic_custom_headers','anthropic_profile','anthropic_aws_base_url','anthropic_foundry_base_url','claude_code_oauth_token','claude_code_use_bedrock','claude_code_use_vertex','claude_code_use_foundry']);
  // Keep the selected app proxy consistent, including lower-case variables with higher precedence.
  for (const name of Object.keys(env)) {
    if (['http_proxy','https_proxy','all_proxy','no_proxy','claude_config_dir'].includes(name.toLowerCase()) || inheritedAuth.has(name.toLowerCase())) delete env[name];
  }
  env.CLAUDE_CONFIG_DIR = profile.configDir;
  env.HTTPS_PROXY = `http://127.0.0.1:${port}`;
  env.HTTP_PROXY = env.HTTPS_PROXY;
  env.NO_PROXY = 'localhost,127.0.0.1,::1';
  env.RABBITDEN_EXE = executable;
  return env;
}
function launchClaude({ executable, profile, port, login = false, onExit = () => {} }) {
  if (!fs.existsSync(executable)) throw new Error('未找到 Claude Code，请先从官方安装并在设置里选择路径');
  fs.mkdirSync(profile.configDir, { recursive: true });
  fs.mkdirSync(profile.workDir, { recursive: true });
  const env = launchEnvironment(process.env, { executable, profile, port });
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Only fixed code enters PowerShell; the executable path is passed as data in the child environment.
  const script = login ? '& $env:RABBITDEN_EXE auth login' : '& $env:RABBITDEN_EXE';
  const child = spawn(ps, ['-NoLogo', '-NoProfile', '-NoExit', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    cwd: profile.workDir, env, detached: true, windowsHide: false, stdio: 'ignore'
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', onExit);
    child.once('spawn', () => { child.unref(); resolve({ ok: true, pid: child.pid, message: '已打开独立配置的 Claude 终端；登录由官方流程完成' }); });
  });
}
module.exports = { discoverClaude, launchEnvironment, launchClaude };
