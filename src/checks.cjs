'use strict';
// A check carries what was observed. "incomplete" means the evidence could not be
// collected: it is neither a pass nor proof of a problem, and never opens a gate.
const STATES = new Set(['pass', 'fail', 'incomplete', 'info']);
function check(id, name, state, { critical = false, evidence, remedy = '', latencyMs } = {}) {
  if (!STATES.has(state)) throw new Error(`未知检查状态：${state}`);
  // A result without evidence, including a pass, proves nothing.
  if (!evidence) { state = 'incomplete'; evidence = '没有取得检查证据'; }
  return { id, name, state, critical, evidence, remedy, checkedAt: new Date().toISOString(), ...(Number.isFinite(latencyMs) ? { latencyMs } : {}) };
}
async function collect(id, name, options, probe, timeoutMs = 8000) {
  let timer;
  try {
    const result = await Promise.race([Promise.resolve().then(probe), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('检查超时')), timeoutMs); })]);
    return check(id, name, result.state, { ...options, ...result });
  } catch (e) {
    return check(id, name, 'incomplete', { ...options, evidence: `检查未完成：${String(e?.message || e).slice(0, 200)}` });
  } finally { clearTimeout(timer); }
}
function gate(checks) {
  const blocking = checks.filter(c => c.critical && c.state !== 'pass');
  return { allowed: blocking.length === 0, blocking };
}
function assertGate(checks, action) {
  const { allowed, blocking } = gate(checks);
  if (allowed) return;
  throw new Error(`${action}已阻断：` + blocking.map(c => `${c.name}${c.state === 'incomplete' ? '证据不完整' : '未通过'}（${c.evidence}）${c.remedy ? `，${c.remedy}` : ''}`).join('；'));
}
module.exports = { check, collect, gate, assertGate };
