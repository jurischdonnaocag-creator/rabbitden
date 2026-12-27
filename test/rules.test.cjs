'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRule, ruleNotes, exportRules, importRules, parseSubscription } = require('../src/core.cjs');
const { MAX_RULES } = require('../src/limits.cjs');
const file = rules => JSON.stringify({ version: 1, rules });

test('rules survive an export and import round trip', () => {
  const rules = [normalizeRule({ domain: 'a.com', action: 'direct' }), normalizeRule({ domain: 'b.com', action: 'block', enabled: false })];
  const shape = list => list.map(({ domain, action, enabled }) => ({ domain, action, enabled }));
  assert.deepEqual(shape(importRules(exportRules(rules)).rules), shape(rules));
});
test('import reports each invalid or conflicting rule and keeps existing ones', () => {
  const existing = [normalizeRule({ domain: 'a.com', action: 'direct' })];
  const result = importRules(file([{ domain: 'A.com', action: 'block' }, { domain: 'b.com', action: 'fly' }, null, { domain: 'c.com', action: 'proxy' }, { domain: 'd.com', action: 'proxy', enabled: 'no' }]), existing);
  assert.deepEqual([result.total, result.added, result.skipped.map(s => s.index)], [5, 1, [1, 2, 3, 5]]);
  assert.equal(result.rules[0], existing[0]);
  assert.match(result.skipped[0].reason, /已有规则/);
});
test('damaged, foreign and oversized rule files import nothing', () => {
  assert.throws(() => importRules(file([{ domain: 'a.com', action: 'proxy' }]).slice(0, -5)), /未导入任何规则/);
  assert.throws(() => importRules('{"rules":[]}'), /不是本软件/);
  assert.throws(() => importRules(file(Array.from({ length: MAX_RULES + 2 }, (_, i) => ({ domain: `h${i}.com`, action: 'proxy' })))), /多出 2 条/);
});
test('overlapping rules are explained', () => {
  const [p, same, other, off] = [['a.com', 'direct'], ['x.a.com', 'direct'], ['y.a.com', 'block'], ['z.a.com', 'direct', false]].map(([domain, action, enabled]) => normalizeRule({ domain, action, enabled }));
  const notes = ruleNotes([p, same, other, off]);
  assert.match(notes[same.id], /重复/); assert.match(notes[other.id], /优先于 a\.com/);
  assert.deepEqual([notes[p.id], notes[off.id]], [undefined, undefined]);
});
test('empty, broken and truncated subscriptions are explained instead of crashing', () => {
  for (const [text, message] of [['  \n', /为空/], ['{"outbounds":[{"type":"socks"', /不是有效/], ['proxies: []', /没有可用线路/], ['\u0000\u0001\u0002', /./], ['<html>503</html>', /./]]) assert.throws(() => parseSubscription(text), message);
  const cut = 'proxies:\n  - {name: a, type: socks5, server: a.example.com, port: 1080}\n  - name: b\n    type: socks5\n    server: b.exam';
  const { report } = parseSubscription(cut);
  assert.deepEqual([report.total, report.imported, report.skipped[0].index, report.skipped[0].name], [2, 1, 2, 'b']);
});
