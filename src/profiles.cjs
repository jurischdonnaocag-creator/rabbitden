'use strict';
const fs = require('node:fs');
const path = require('node:path');

const same = (a, b) => path.relative(a, b) === '';
function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}
const lstat = p => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
// Resolves links in the existing part of a path whose tail may not exist yet.
function realpath(p) {
  p = path.resolve(p);
  if (lstat(p)) return fs.realpathSync.native(p);
  const parent = path.dirname(p);
  return parent === p ? p : path.join(realpath(parent), path.basename(p));
}

function profileDir(root, id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error('配置 ID 格式错误');
  return path.join(path.resolve(root), id);
}
function assertIsolated(root, profile) {
  const expected = profileDir(root, profile.id);
  if (!path.isAbsolute(profile.configDir || '') || !same(expected, profile.configDir)) throw new Error('配置目录与此配置不匹配，已拒绝使用');
  const stat = lstat(expected);
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new Error('配置目录是链接或不是目录，已拒绝使用');
  if (inside(path.resolve(root), path.resolve(profile.workDir)) || inside(realpath(root), realpath(profile.workDir))) throw new Error('项目目录不能位于 Claude 配置数据目录内');
}

// Allowlist: login state, history and caches are never exported.
const EXPORTED = ['settings.json', 'settings.local.json', 'keybindings.json', 'CLAUDE.md', 'agents', 'commands', 'skills', 'rules', 'output-styles'];
async function assertCopied(from, to) {
  const [a, b] = [await fs.promises.stat(from), await fs.promises.stat(to)];
  if (a.isDirectory()) { for (const name of await fs.promises.readdir(from)) await assertCopied(path.join(from, name), path.join(to, name)); }
  else if (a.size !== b.size) throw new Error('导出校验失败，未删除任何数据');
}
async function exportProfile(exportRoot, profile) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const exportDir = path.join(path.resolve(exportRoot), `${profile.id}-${stamp}`);
  await fs.promises.mkdir(exportRoot, { recursive: true });
  await fs.promises.mkdir(exportDir);
  const warnings = [];
  for (const name of EXPORTED) {
    const from = path.join(profile.configDir, name), to = path.join(exportDir, name);
    if (!lstat(from)) continue;
    await fs.promises.cp(from, to, { recursive: true, dereference: true, errorOnExist: true, force: false });
    await assertCopied(from, to);
  }
  const state = path.join(profile.configDir, '.claude.json');
  if (lstat(state)) {
    let servers;
    try { servers = JSON.parse(await fs.promises.readFile(state, 'utf8')).mcpServers; }
    catch { warnings.push('.claude.json 无法解析，其中的 MCP 配置未导出'); }
    if (servers && Object.keys(servers).length) await fs.promises.writeFile(path.join(exportDir, 'mcp-servers.json'), JSON.stringify(servers, null, 2), { mode: 0o600 });
  }
  const { id, name, workDir, createdAt } = profile;
  await fs.promises.writeFile(path.join(exportDir, 'profile.json'), JSON.stringify({ id, name, workDir, createdAt, exportedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  return { exportDir, warnings };
}
async function resetProfile({ root, exportRoot, profile }) {
  assertIsolated(root, profile);
  const exported = await exportProfile(exportRoot, profile);
  if (lstat(profile.configDir)) {
    // Renaming first is all-or-nothing: on Windows it fails while any file inside is open.
    const doomed = path.join(path.resolve(root), `.reset-${profile.id}-${Date.now()}`);
    try { await fs.promises.rename(profile.configDir, doomed); }
    catch (e) { throw new Error(`配置数据正在使用或无法移动（${e.code}），未删除；请关闭该配置的 Claude 后重试`); }
    try { await fs.promises.rm(doomed, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* checked below */ }
    if (lstat(doomed)) throw new Error(`部分数据未能删除，请手动删除：${doomed}`);
  }
  if (lstat(profile.configDir)) throw new Error('重置后配置目录仍然存在，请关闭该配置的 Claude 后重试');
  return exported;
}
module.exports = { profileDir, assertIsolated, resetProfile };
