'use strict';
// The bundled core runs on Windows and macOS. Elsewhere, RABBITDEN_TEST_CORE may name
// a wrapper that can run it; without one, tests that need the core are skipped.
const fs = require('node:fs');
const path = require('node:path');
const bundled = path.join(__dirname, '..', 'bin', ...(process.platform === 'darwin' ? [`mac-${process.arch}`, 'sing-box'] : ['sing-box.exe']));
const engine = process.env.RABBITDEN_TEST_CORE || (['win32', 'darwin'].includes(process.platform) && fs.existsSync(bundled) ? bundled : '');
module.exports = { engine, skip: engine ? false : 'sing-box cannot run here; set RABBITDEN_TEST_CORE' };
