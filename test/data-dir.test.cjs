'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dataDir, NAME, LEGACY } = require('../src/data-dir.cjs');

function appData(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-dir-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, make: (name, at) => { const file = path.join(root, name, 'profiles.bin'); fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, name); if (at) fs.utimesSync(file, at, at); } };
}
test('a new installation uses the new name', t => {
  const { root } = appData(t);
  fs.mkdirSync(path.join(root, LEGACY[0])); // no store inside: nothing to keep
  assert.equal(dataDir(root), path.join(root, NAME));
});
test('data saved under an earlier name stays in use, untouched', t => {
  for (const name of LEGACY) {
    const { root, make } = appData(t);
    make(name);
    assert.equal(dataDir(root), path.join(root, name));
    assert.deepEqual(fs.readdirSync(root), [name]);
  }
});
test('the new directory wins once it has data; otherwise the most recent earlier one', t => {
  const { root, make } = appData(t);
  make(LEGACY[0], 1000); make(LEGACY[1], 2000);
  assert.equal(dataDir(root), path.join(root, LEGACY[1]));
  make(NAME, 500);
  assert.equal(dataDir(root), path.join(root, NAME));
});
test('the uninstaller offers to delete exactly the directories the app may use', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'tools', 'nsis', 'uninstaller.nsh'), 'utf8');
  assert.deepEqual([...script.matchAll(/!insertmacro delete\w+ "([^"]+)"/g)].map(m => m[1]), [NAME, ...LEGACY]);
});
