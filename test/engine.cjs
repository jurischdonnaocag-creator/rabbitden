'use strict';
// The bundled core is a Windows program. Elsewhere, RABBITDEN_TEST_CORE may name
// a wrapper that can run it; without one, tests that need the core are skipped.
const fs = require('node:fs');
const path = require('node:path');
const bundled = path.join(__dirname, '..', 'bin', 'sing-box.exe');
const engine = process.env.RABBITDEN_TEST_CORE || (process.platform === 'win32' && fs.existsSync(bundled) ? bundled : '');
module.exports = { engine, skip: engine ? false : 'sing-box cannot run here; set RABBITDEN_TEST_CORE' };
