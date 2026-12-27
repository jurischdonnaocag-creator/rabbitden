'use strict';
const { MAX_BYTES, MAX_REDIRECTS, DOWNLOAD_TIMEOUT_MS } = require('./limits.cjs');
const { tooLarge } = require('./core.cjs');

function checkURL(value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw new Error('订阅链接格式无效'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('订阅链接及其跳转须为 HTTPS，且不包含 URL 用户名密码');
  return url;
}
// Redirects are followed by hand so that every hop is checked before it is requested.
async function fetchSubscription(value, { fetchImpl = fetch, maxBytes = MAX_BYTES, timeoutMs = DOWNLOAD_TIMEOUT_MS } = {}) {
  let url = checkURL(value);
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; ; hop++) {
    let response;
    try { response = await fetchImpl(url, { signal, redirect: 'manual' }); }
    catch (e) { throw new Error(e?.name === 'TimeoutError' ? '下载订阅超时' : `无法连接订阅服务器（${e?.cause?.code || 'NETWORK'}）`); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      if (hop >= MAX_REDIRECTS) throw new Error('订阅链接跳转次数过多');
      url = checkURL(response.headers.get('location') || '', url);
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`订阅服务器返回 HTTP ${response.status}`); }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of response.body || []) {
        size += chunk.length;
        if (size > maxBytes) break;
        chunks.push(chunk);
      }
    } catch { throw new Error('订阅下载中断，内容不完整；未导入任何线路'); }
    if (size > maxBytes) throw new Error(tooLarge());
    return Buffer.concat(chunks).toString('utf8');
  }
}
module.exports = { fetchSubscription };
