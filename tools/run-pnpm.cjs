'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const cli = [path.join(__dirname, 'pnpm', 'package', 'bin', 'pnpm.cjs')].find(file => fs.existsSync(file));
if (!cli) { console.error('Run tools/setup.ps1 to prepare pnpm 11.25.0.'); process.exit(1); }
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
if (result.error) { console.error(result.error.message); process.exit(1); }
process.exit(result.status ?? 1);
