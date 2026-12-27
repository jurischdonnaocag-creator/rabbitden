'use strict';
// Dependency-free checks: syntax, whitespace, and that every UI action is really wired up.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const problems = [];
const files = ['src', 'src/renderer', 'test', 'tools'].flatMap(dir => fs.readdirSync(path.join(root, dir)).filter(f => /\.c?js$/.test(f)).map(f => `${dir}/${f}`));
for (const file of files) {
  const { status, stderr } = spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' });
  if (status) problems.push(`${file}: ${stderr.trim()}`);
  read(file).split('\n').forEach((line, i) => {
    if (/[ \t]+\r?$/.test(line)) problems.push(`${file}:${i + 1}: trailing whitespace`);
    if (/^\s*debugger\b|\bconsole\.log\(/.test(line) && file.startsWith('src/')) problems.push(`${file}:${i + 1}: debugging code`);
  });
}
const names = (text, pattern) => new Set([...text.matchAll(pattern)].map(m => m[1]));
const difference = (a, b, message) => { for (const x of a) if (!b.has(x)) problems.push(`${message}: ${x}`); };
const app = read('src/renderer/app.js'), html = read('src/renderer/index.html');
const handled = names(read('src/main.cjs'), /case '([a-z]+:[a-z]+)'/g);
const allowed = names(read('src/preload.cjs'), /'([a-z]+:[a-z]+)'/g); allowed.delete('desktop:invoke'); allowed.delete('desktop:event');
difference(allowed, handled, 'preload allows an action main does not handle');
difference(handled, allowed, 'main handles an action preload blocks');
difference(names(app, /(?:invoke|change)\('([a-z]+:[a-z]+)'/g), allowed, 'renderer calls an unknown action');
const buttons = new Set([...names(html, /data-action="([a-z-]+)"/g), ...names(app, /actionButton\([^;]*?'([a-z]+-[a-z-]+)',(?:node|profile|rule|subscription)\.id/g)]);
difference(buttons, names(app, /case '([a-z-]+)'/g), 'button has no handler');
difference(names(app, /\$\('([A-Za-z]+)'\)/g), names(html, /\bid="([A-Za-z]+)"/g), 'renderer uses a missing element');
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`lint: ${files.length} files, ${handled.size} actions, ${buttons.size} buttons OK`);
