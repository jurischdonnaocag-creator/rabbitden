'use strict';
// package.json is the only place a version is written by hand; everything else must agree.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.join(__dirname, '..'), dist = path.join(root, 'dist');
const { version } = require('../package.json');
const problems = [], expect = (ok, message) => { if (!ok) problems.push(message); };
const top = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').match(/^## \[?(\d+\.\d+\.\d+)/m)?.[1];
expect(top === version, `CHANGELOG 最新版本是 ${top}，package.json 是 ${version}`);
expect(fs.existsSync(path.join(root, 'docs', 'releases', `v${version}.md`)), `缺少发布说明 docs/releases/v${version}.md`);
if (process.env.GITHUB_REF_TYPE === 'tag') expect(process.env.GITHUB_REF_NAME === `v${version}`, `标签 ${process.env.GITHUB_REF_NAME} 与版本 v${version} 不一致`);

function machine(file) {
  const b = fs.readFileSync(file);
  return b.toString('latin1', 0, 2) === 'MZ' ? b.readUInt16LE(b.readUInt32LE(0x3c) + 4) : 0;
}
function asar(file) {
  const b = fs.readFileSync(file), header = JSON.parse(b.toString('utf8', 16, 16 + b.readUInt32LE(12))), base = 8 + b.readUInt32LE(4);
  return name => { const e = name.split('/').reduce((n, part) => n?.files?.[part], header); return e && b.subarray(base + Number(e.offset), base + Number(e.offset) + e.size); };
}
function checkPacked(resources) {
  const packed = asar(path.join(resources, 'app.asar'));
  expect(JSON.parse(packed('package.json')).version === version, '包内版本号不一致');
  for (const entry of fs.readdirSync(path.join(root, 'src'), { recursive: true, withFileTypes: true }).filter(e => e.isFile())) {
    const file = path.join(entry.parentPath, entry.name), name = path.relative(root, file).split(path.sep).join('/');
    expect(packed(name)?.equals(fs.readFileSync(file)), `包内 ${name} 与源码不一致`);
  }
  for (const name of ['LICENSE-sing-box.txt', 'COPYING-GPL-3.0.txt', 'sing-box-1.14.10-source.tar.gz']) expect(fs.existsSync(path.join(resources, 'bin', name)), `缺少 sing-box 许可证或源码：${name}`);
}
function writeSums(file, names) {
  for (const name of names) expect(fs.existsSync(path.join(dist, name)), `缺少 ${name}`);
  if (!problems.length) fs.writeFileSync(path.join(dist, file), names.map(n => `${createHash('sha256').update(fs.readFileSync(path.join(dist, n))).digest('hex')}  ${n}\n`).join(''));
}
const macIndex = process.argv.indexOf('--artifacts-mac');
if (macIndex >= 0) {
  const arch = process.argv[macIndex + 1], contents = path.join(dist, arch === 'arm64' ? 'mac-arm64' : 'mac', 'RabbitDen.app', 'Contents');
  const cpu = { arm64: 0x0100000c, x64: 0x01000007 }[arch], core = path.join(contents, 'Resources', 'bin', 'sing-box');
  for (const file of [path.join(contents, 'MacOS', 'RabbitDen'), core]) {
    const b = fs.readFileSync(file);
    expect(b.readUInt32LE(0) === 0xfeedfacf && b.readUInt32LE(4) === cpu, `${path.basename(file)} 不是 ${arch} 程序`);
  }
  expect(fs.readFileSync(core).equals(fs.readFileSync(path.join(root, 'bin', `mac-${arch}`, 'sing-box'))), '包内 sing-box 与官方文件不一致');
  expect(!fs.existsSync(path.join(contents, 'Resources', 'bin', 'sing-box.exe')), 'macOS 包里混入了 Windows 核心');
  checkPacked(path.join(contents, 'Resources'));
  writeSums(`SHA256SUMS-mac-${arch}.txt`, [`RabbitDen-${version}-mac-${arch}.dmg`]);
}
if (process.argv.includes('--artifacts')) {
  // The NSIS stub itself is always 32-bit, so the architecture is read from its payload.
  const unpacked = path.join(dist, 'win-unpacked');
  for (const exe of ['RabbitDen.exe', 'resources/bin/sing-box.exe']) expect(machine(path.join(unpacked, exe)) === 0x8664, `${exe} 不是 x64 程序`);
  expect(!fs.readdirSync(path.join(unpacked, 'resources', 'bin')).some(n => n.startsWith('mac-')), 'Windows 包里混入了 macOS 核心');
  checkPacked(path.join(unpacked, 'resources'));
  writeSums('SHA256SUMS.txt', [`RabbitDen-Setup-${version}-x64.exe`, `RabbitDen-Portable-${version}-x64.zip`]);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`release check: v${version} OK`);
