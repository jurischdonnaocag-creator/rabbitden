'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchSubscription } = require('../src/subscription.cjs');
const server = routes => { const seen = []; return { seen, fetchImpl: async url => { seen.push(String(url)); return routes[String(url)](); } }; };
const redirect = to => () => new Response(null, { status: 302, headers: { location: to } });

test('download limit is inclusive and never returns a truncated body', async () => {
  const s = server({ 'https://a.example/': () => new Response('x'.repeat(10)) });
  assert.equal(await fetchSubscription('https://a.example/', { ...s, maxBytes: 10 }), 'x'.repeat(10));
  await assert.rejects(fetchSubscription('https://a.example/', { ...s, maxBytes: 9 }), /上限；未导入任何线路/);
});
test('redirects stay on HTTPS and are refused before the insecure hop is requested', async () => {
  const s = server({ 'https://a.example/': redirect('/next'), 'https://a.example/next': redirect('http://b.example/'), 'http://b.example/': () => new Response('bad') });
  await assert.rejects(fetchSubscription('https://a.example/', s), /HTTPS/);
  assert.deepEqual(s.seen, ['https://a.example/', 'https://a.example/next']);
});
test('redirect loops and HTTP errors are explicit', async () => {
  await assert.rejects(fetchSubscription('https://a.example/', server({ 'https://a.example/': redirect('/') })), /跳转次数过多/);
  await assert.rejects(fetchSubscription('https://a.example/', server({ 'https://a.example/': () => new Response('', { status: 503 }) })), /HTTP 503/);
  await assert.rejects(fetchSubscription('http://a.example/', server({})), /HTTPS/);
});
test('an interrupted download and a network error are explicit and hide the address', async () => {
  const broken = () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(4)); }, pull(c) { c.error(new Error('terminated')); } }));
  await assert.rejects(fetchSubscription('https://a.example/', server({ 'https://a.example/': broken })), /不完整；未导入任何线路/);
  const offline = async () => { throw Object.assign(new TypeError('fetch failed https://a.example/token'), { cause: { code: 'ENOTFOUND' } }); };
  await assert.rejects(fetchSubscription('https://a.example/', { fetchImpl: offline }), e => /ENOTFOUND/.test(e.message) && !/token/.test(e.message));
});
