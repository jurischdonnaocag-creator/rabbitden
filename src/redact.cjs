'use strict';
const HIDDEN = '[已隐藏]';
const IPV4 = '(?:\\d{1,3}\\.){3}\\d{1,3}';
const PATTERNS = [
  [/\b([a-z][a-z0-9+.-]*):\/\/[^\s"'<>，；。）]+/gi, `$1://${HIDDEN}`],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${HIDDEN}`],
  [/(["']?(?:password|passwd|token|api[_-]?key|secret|authorization|cookie|credential|username|uuid)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi, `$1${HIDDEN}`],
  [/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, HIDDEN],
  // Not inside a path: profile directories are named by ID and must stay usable.
  [/(?<![\\/\w.-])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, HIDDEN],
  [/([\\/](?:Users|home)[\\/])[^\\/\s"'<>:]+/gi, '$1[用户]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, HIDDEN],
  // Eight groups or "::", so clock times are not mistaken for addresses.
  [/(?<![\w:])(?!::1(?![\w:]))(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4}::[0-9a-f:.]*)(?![\w:])/gi, HIDDEN],
  [new RegExp(`(?<![\\d.])(?!127\\.|0\\.0\\.0\\.0)${IPV4}(?![\\d.])`, 'g'), HIDDEN]
];
const redact = value => PATTERNS.reduce((text, [pattern, to]) => text.replace(pattern, to), String(value));
function redactDeep(value) {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)]));
  return value;
}
// Names, servers and subscription addresses identify the user, so only their shape is exported.
function report(state) {
  const { claudePath, ...settings } = state.settings;
  return redactDeep({
    generatedAt: new Date().toISOString(), version: state.version, settings, connection: state.connection, engine: state.engine,
    cli: { available: state.cli.available }, profileCount: state.profiles.length,
    nodes: state.nodes.map((n, i) => ({ index: i + 1, type: n.type, tls: n.tls, transport: n.transport?.type || 'tcp', selected: n.id === state.selectedNodeId })),
    subscriptions: state.subscriptions.map(s => ({ remote: Boolean(s.url), updatedAt: s.updatedAt, total: s.total, nodeCount: s.nodeCount, duplicates: s.duplicates, skippedCount: s.skippedCount, skippedReasons: (s.skipped || []).map(x => x.reason) })),
    ruleCount: state.rules.length, diagnostics: state.diagnostics, logs: state.logs
  });
}
module.exports = { redact, redactDeep, report };
