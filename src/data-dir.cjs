'use strict';
const fs = require('node:fs');
const path = require('node:path');
const NAME = 'RabbitDen';
// Names used before 1.3.0.
const LEGACY = ['Claude 环境工作台', 'claude-environment-workbench'];
// An existing directory is used where it is, never moved: it also holds the key that
// decrypts the store, and saved profiles refer to it by absolute path.
function dataDir(appData) {
  const used = name => { try { return fs.statSync(path.join(appData, name, 'profiles.bin')).mtimeMs; } catch { return 0; } };
  if (used(NAME)) return path.join(appData, NAME);
  const [latest] = LEGACY.map(name => ({ name, at: used(name) })).filter(x => x.at).sort((a, b) => b.at - a.at);
  return path.join(appData, latest?.name || NAME);
}
module.exports = { dataDir, NAME, LEGACY };
