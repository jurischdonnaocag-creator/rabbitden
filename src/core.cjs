'use strict';

// Independent implementation. Protocols are handled by the unmodified sing-box
// executable; this module only validates user configuration and builds JSON.
const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns').promises;
const os = require('node:os');
const https = require('node:https');
const { randomUUID } = require('node:crypto');
const { domainToASCII } = require('node:url');
const YAML = require('yaml');
const { check, collect } = require('./checks.cjs');

const SUPPORTED = new Set(['http', 'socks5', 'shadowsocks', 'trojan', 'vmess', 'vless']);
const SS_METHODS = new Set(['aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { MAX_BYTES, MAX_NODES, MAX_RULES } = require('./limits.cjs');

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}必须是对象`);
  return value;
}
function str(value, label, max = 2048, required = false) {
  if (value === undefined || value === null) {
    if (required) throw new Error(`缺少${label}`);
    return '';
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${label}格式错误`);
  const s = String(value);
  if (s.length > max || /[\u0000-\u001f\u007f]/.test(s)) throw new Error(`${label}包含非法字符或过长`);
  if (required && !s) throw new Error(`缺少${label}`);
  return s;
}
function portNumber(value, label = '端口') {
  if (typeof value === 'string' && !/^\d+$/.test(value)) throw new Error(`${label}必须为1–65535的整数`);
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${label}必须为1–65535的整数`);
  return n;
}
function hostname(value, label = '服务器地址') {
  let s = str(value, label, 255, true).trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (net.isIP(s)) return s;
  if (/[\s/:@?#\\]/.test(s)) throw new Error(`${label}应为域名或IP地址，不包含协议或路径`);
  s = domainToASCII(s).toLowerCase().replace(/\.$/, '');
  if (!s || s.length > 253 || s.split('.').some(p => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))) throw new Error(`${label}格式错误`);
  return s;
}
function own(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
function unsupported(obj, allowed, label) {
  const keys = Object.keys(obj).filter(k => !allowed.includes(k));
  if (keys.length) throw new Error(`${label}暂不支持字段：${keys.slice(0, 5).join('、')}`);
}
function headers(value) {
  const out = {};
  for (const [key, v] of Object.entries(object(value || {}, '请求头'))) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(key)) throw new Error('请求头名称格式错误');
    out[key] = str(v, '请求头', 2048);
  }
  return out;
}
function normalizeTransport(value, node) {
  if (!value && !node.wsPath && !node.wsHost) return undefined;
  if (!value) value = { type: 'ws', path: node.wsPath || '/', headers: node.wsHost ? { Host: node.wsHost } : {} };
  if (typeof value === 'string') value = { type: value, path: node.wsPath, headers: node.wsHost ? { Host: node.wsHost } : {} };
  object(value, '传输配置');
  const type = String(value.type || '').toLowerCase();
  if (type === 'tcp' || type === 'none') return undefined;
  if (!['ws', 'grpc', 'http', 'httpupgrade', 'quic'].includes(type)) throw new Error(`不支持的传输协议：${str(type, '传输协议', 32)}`);
  const out = { type };
  if (type === 'grpc') {
    unsupported(value, ['type', 'service_name', 'serviceName'], 'gRPC传输');
    out.service_name = str(value.service_name || value.serviceName || '', 'gRPC服务名', 512);
  } else if (type === 'quic') {
    unsupported(value, ['type'], 'QUIC传输');
  } else {
    unsupported(value, ['type', 'path', 'headers', 'host', 'method', 'max_early_data', 'early_data_header_name'], '传输配置');
    out.path = str(value.path || node.wsPath || '/', '传输路径', 2048);
    if (!out.path.startsWith('/')) throw new Error('传输路径必须以 / 开头');
    if (value.headers) out.headers = headers(value.headers);
    if (type === 'http') {
      if (value.host) out.host = (Array.isArray(value.host) ? value.host : [value.host]).map(x => hostname(x, 'HTTP主机名'));
      if (value.method) out.method = str(value.method, 'HTTP方法', 16);
    } else if (type === 'httpupgrade' && value.host) out.host = hostname(value.host, 'HTTP主机名');
    if (type === 'ws' && value.max_early_data !== undefined) {
      const n = Number(value.max_early_data);
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('WebSocket early data值超出范围');
      out.max_early_data = n;
      if (value.early_data_header_name) out.early_data_header_name = str(value.early_data_header_name, 'early data请求头', 100);
    }
  }
  return out;
}

function normalizeNode(input) {
  object(input, '线路');
  let type = str(input.type || '', '协议', 32, true).toLowerCase();
  const forceTLS = type === 'https';
  type = ({ socks: 'socks5', ss: 'shadowsocks', https: 'http' })[type] || type;
  if (!SUPPORTED.has(type)) throw new Error(`暂不支持的线路协议：${type}`);
  if (input.plugin || input['plugin-opts']) throw new Error('暂不支持Shadowsocks插件，请使用原生节点');
  if (input['skip-cert-verify'] === true || input.insecure === true) throw new Error('不接受关闭TLS证书校验的线路');
  const tlsObj = input.tls && typeof input.tls === 'object' ? input.tls : {};
  if (tlsObj.insecure === true) throw new Error('不接受关闭TLS证书校验的线路');
  unsupported(tlsObj, ['enabled', 'server_name', 'insecure', 'alpn', 'utls', 'reality', 'min_version', 'max_version'], 'TLS配置');
  if (own(tlsObj, 'min_version') || own(tlsObj, 'max_version')) throw new Error('暂不支持自定义TLS版本范围');
  const out = {
    id: input.id ? str(input.id, '线路ID', 80) : randomUUID(),
    name: str(input.name || input.tag || `${type} · ${input.server || ''}`, '线路名称', 200, true),
    type,
    server: hostname(input.server),
    port: portNumber(input.port ?? input.server_port),
    tls: forceTLS || (typeof input.tls === 'boolean' ? input.tls : !!tlsObj.enabled) || type === 'trojan'
  };
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(out.id)) throw new Error('线路ID格式错误');
  const credentialFields = ['http', 'socks5'].includes(type) ? ['username', 'password'] : ['trojan', 'shadowsocks'].includes(type) ? ['password'] : [];
  for (const key of credentialFields) if (input[key] !== undefined && input[key] !== '') out[key] = str(input[key], key === 'password' ? '密码' : '用户名', 4096);
  if (['trojan', 'shadowsocks'].includes(type) && !out.password) throw new Error('该协议需要密码');
  if (['vmess', 'vless'].includes(type)) {
    out.uuid = str(input.uuid, 'UUID', 64, true);
    if (!UUID.test(out.uuid)) throw new Error('UUID格式错误');
  }
  if (type === 'shadowsocks') {
    out.method = str(input.method || input.cipher, '加密方式', 100, true);
    if (!SS_METHODS.has(out.method)) throw new Error('不支持该Shadowsocks加密方式；请使用AEAD节点');
  }
  if (type === 'vmess') {
    out.security = str(input.security || 'auto', 'VMess加密方式', 32);
    if (!['auto', 'aes-128-gcm', 'chacha20-poly1305'].includes(out.security)) throw new Error('VMess仅支持auto或AEAD加密方式');
    out.alterId = Number(input.alterId ?? input.alter_id ?? 0);
    if (out.alterId !== 0) throw new Error('不支持旧版VMess alterId，请使用AEAD节点');
  }
  if (input.flow) {
    if (type !== 'vless' || input.flow !== 'xtls-rprx-vision') throw new Error('不支持该flow设置');
    out.flow = input.flow;
  }
  const serverName = input.serverName || tlsObj.server_name;
  if (serverName) out.serverName = hostname(serverName, 'TLS服务器名');
  const alpn = input.alpn || tlsObj.alpn;
  if (alpn) out.alpn = (Array.isArray(alpn) ? alpn : str(alpn, 'ALPN').split(',')).map(x => str(x, 'ALPN', 64, true));
  const reality = input.reality || tlsObj.reality;
  if (reality && reality.enabled !== false) {
    object(reality, 'Reality配置');
    unsupported(reality, ['enabled', 'public_key', 'short_id'], 'Reality配置');
    const key = str(reality.public_key, 'Reality公钥', 64, true);
    const short = str(reality.short_id || '', 'Reality short ID', 16);
    if (!/^[A-Za-z0-9_-]{43}$/.test(key) || !/^(?:[a-fA-F0-9]{2}){0,8}$/.test(short)) throw new Error('Reality配置格式错误');
    out.reality = { public_key: key, short_id: short };
    out.tls = true;
  }
  const utls = tlsObj.utls;
  if (utls) {
    object(utls, 'uTLS配置');
    unsupported(utls, ['enabled', 'fingerprint'], 'uTLS配置');
  }
  const fingerprint = input.fingerprint || (utls && utls.enabled !== false ? utls.fingerprint : null);
  if (fingerprint) {
    if (!['chrome', 'firefox', 'edge', 'safari', 'ios', 'android', 'random', 'randomized'].includes(fingerprint)) throw new Error('不支持该TLS fingerprint');
    out.fingerprint = fingerprint;
  }
  const transport = normalizeTransport(input.transport, input);
  if (transport) {
    if (!['vmess', 'vless', 'trojan'].includes(type)) throw new Error('该协议不支持额外传输层');
    out.transport = transport;
    if (transport.type === 'ws') {
      out.wsPath = transport.path;
      if (transport.headers?.Host) out.wsHost = transport.headers.Host;
    }
  }
  if (out.tls && ['socks5', 'shadowsocks'].includes(type)) throw new Error('该协议不接受独立TLS设置');
  return out;
}

function decode64(value) {
  const s = String(value).replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!s || !/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 === 1) throw new Error('Base64内容格式错误');
  const b = Buffer.from(s, 'base64');
  if (b.length > MAX_BYTES) throw new Error('订阅内容过大');
  return new TextDecoder('utf-8', { fatal: true }).decode(b);
}
function dec(value) {
  try { return decodeURIComponent(value); } catch { throw new Error('分享链接编码错误'); }
}
function shareURL(line) {
  if (line.startsWith('vmess://')) {
    const raw = object(JSON.parse(decode64(line.slice(8).split('#')[0])), 'VMess分享');
    if (raw.type && !['none', ''].includes(raw.type)) throw new Error('不支持VMess TCP伪装配置');
    const transport = raw.net && raw.net !== 'tcp' ? {
      type: raw.net === 'h2' ? 'http' : raw.net,
      ...(raw.net === 'grpc' ? { service_name: raw.path || '' } : { path: raw.path || '/', ...(raw.host ? { headers: { Host: raw.host } } : {}) })
    } : undefined;
    return normalizeNode({ type: 'vmess', name: raw.ps, server: raw.add, port: raw.port, uuid: raw.id, alterId: raw.aid || 0, security: raw.scy || 'auto', tls: raw.tls === 'tls', serverName: raw.sni || (raw.tls === 'tls' ? raw.host : undefined), alpn: raw.alpn || undefined, transport });
  }
  if (line.startsWith('ss://')) {
    let body = line.slice(5);
    const hash = body.indexOf('#');
    const name = hash >= 0 ? dec(body.slice(hash + 1)) : undefined;
    body = hash >= 0 ? body.slice(0, hash) : body;
    if (/[?&]plugin=/.test(body)) throw new Error('暂不支持Shadowsocks插件');
    body = body.split('?')[0].replace(/\/$/, '');
    if (!body.includes('@')) body = decode64(body);
    const at = body.lastIndexOf('@');
    if (at < 0) throw new Error('Shadowsocks链接缺少服务器');
    let auth = body.slice(0, at);
    if (!auth.includes(':')) auth = decode64(auth);
    else auth = dec(auth);
    const colon = auth.indexOf(':');
    if (colon < 0) throw new Error('Shadowsocks链接缺少密码');
    const endpoint = new URL(`http://${body.slice(at + 1)}`);
    return normalizeNode({ type: 'shadowsocks', name, method: auth.slice(0, colon), password: auth.slice(colon + 1), server: endpoint.hostname, port: endpoint.port });
  }
  let url;
  try { url = new URL(line); } catch { throw new Error('分享链接格式错误'); }
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (!['http', 'https', 'socks', 'socks5', 'trojan', 'vless'].includes(scheme)) throw new Error('不支持该分享链接协议');
  const q = url.searchParams;
  const allowed = ['security', 'sni', 'servername', 'peer', 'type', 'path', 'host', 'serviceName', 'flow', 'encryption', 'fp', 'pbk', 'sid', 'alpn', 'allowInsecure'];
  if ([...q.keys()].some(k => !allowed.includes(k))) throw new Error('分享链接包含暂不支持的参数');
  if (q.get('allowInsecure') === '1' || q.get('allowInsecure') === 'true') throw new Error('不接受关闭TLS证书校验的线路');
  if (q.get('encryption') && q.get('encryption') !== 'none') throw new Error('不支持该VLESS加密参数');
  const security = q.get('security') || '';
  if (!['', 'none', 'tls', 'reality'].includes(security)) throw new Error('不支持该TLS模式');
  let transport;
  const transportType = q.get('type');
  if (transportType && transportType !== 'tcp') {
    transport = { type: transportType };
    if (transportType === 'grpc') transport.service_name = q.get('serviceName') || '';
    else {
      transport.path = q.get('path') || '/';
      if (q.get('host')) {
        if (transportType === 'ws') transport.headers = { Host: q.get('host') };
        else transport.host = q.get('host');
      }
    }
  }
  const result = { type: scheme, name: dec(url.hash.slice(1)) || undefined, server: url.hostname, port: url.port || (scheme === 'https' || scheme === 'trojan' || security === 'tls' || security === 'reality' ? 443 : scheme.startsWith('socks') ? 1080 : scheme === 'http' ? 80 : 443), tls: scheme === 'https' || scheme === 'trojan' || security === 'tls' || security === 'reality', serverName: q.get('sni') || q.get('servername') || q.get('peer') || undefined, alpn: q.get('alpn') || undefined, transport, flow: q.get('flow') || undefined, fingerprint: q.get('fp') || undefined };
  if (['http', 'https', 'socks', 'socks5'].includes(scheme)) {
    result.username = dec(url.username);
    result.password = dec(url.password);
  } else if (scheme === 'trojan') result.password = dec(url.username);
  else result.uuid = dec(url.username);
  if (security === 'reality') result.reality = { public_key: q.get('pbk'), short_id: q.get('sid') || '' };
  return normalizeNode(result);
}

function fromClash(raw) {
  object(raw, 'Clash线路');
  const allowed = ['name', 'type', 'server', 'port', 'username', 'password', 'cipher', 'uuid', 'alterId', 'tls', 'servername', 'sni', 'skip-cert-verify', 'alpn', 'network', 'ws-opts', 'grpc-opts', 'http-opts', 'h2-opts', 'udp', 'flow', 'client-fingerprint', 'reality-opts', 'plugin', 'plugin-opts', 'ip-version'];
  unsupported(raw, allowed, 'Clash线路');
  if (raw['ip-version'] && raw['ip-version'] !== 'dual') throw new Error('暂不支持线路指定ip-version');
  let transport;
  if (raw.network && raw.network !== 'tcp') {
    const network = raw.network === 'h2' ? 'http' : raw.network;
    const opts = raw[`${raw.network}-opts`] || {};
    if (network === 'ws') {
      unsupported(opts, ['path', 'headers', 'max-early-data', 'early-data-header-name'], 'Clash WebSocket配置');
      transport = { type: 'ws', path: opts.path || '/', headers: opts.headers || {} };
      if (opts['max-early-data'] !== undefined) transport.max_early_data = opts['max-early-data'];
      if (opts['early-data-header-name']) transport.early_data_header_name = opts['early-data-header-name'];
    } else if (network === 'grpc') {
      unsupported(opts, ['grpc-service-name'], 'Clash gRPC配置');
      transport = { type: 'grpc', service_name: opts['grpc-service-name'] || '' };
    } else if (network === 'http') {
      unsupported(opts, ['path', 'host', 'headers', 'method'], 'Clash HTTP配置');
      transport = { type: 'http', path: Array.isArray(opts.path) ? opts.path[0] : opts.path || '/', host: opts.host, headers: opts.headers || {}, method: opts.method };
    } else throw new Error('暂不支持该Clash传输协议');
  }
  const reality = raw['reality-opts'];
  return normalizeNode({ ...raw, method: raw.cipher, serverName: raw.servername || raw.sni, security: raw.type === 'vmess' ? raw.cipher || 'auto' : undefined, transport, fingerprint: raw['client-fingerprint'], reality: reality ? { public_key: reality['public-key'], short_id: reality['short-id'] || '' } : undefined });
}
function fromSingbox(raw) {
  object(raw, 'sing-box线路');
  unsupported(raw, ['type', 'tag', 'server', 'server_port', 'username', 'password', 'method', 'uuid', 'security', 'alter_id', 'flow', 'tls', 'transport', 'version', 'connect_timeout', 'domain_resolver'], 'sing-box线路');
  if (raw.type === 'socks' && raw.version && String(raw.version) !== '5') throw new Error('仅支持SOCKS5线路');
  if (raw.connect_timeout || raw.domain_resolver) throw new Error('暂不支持节点自定义拨号超时或DNS解析器');
  return normalizeNode(raw);
}

const tooLarge = bytes => `订阅内容${bytes ? `约 ${(bytes / 1048576).toFixed(2)} MiB，` : ''}超过 ${MAX_BYTES / 1048576} MiB 上限；未导入任何线路`;
function checkCount(total) {
  if (total > MAX_NODES) throw new Error(`订阅共有 ${total} 条线路，超过单次 ${MAX_NODES} 条上限（多出 ${total - MAX_NODES} 条）；未导入任何线路，请拆分后重试`);
}
// Labels for an unusable entry. Never include field values: they may be credentials.
function describe(input) {
  let name = '';
  try { name = typeof input === 'string' ? decodeURIComponent(input.split('#')[1] || '') : String(input?.name || input?.tag || ''); } catch { /* unreadable name */ }
  return name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);
}
function parseSubscription(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('订阅内容为空');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_BYTES) throw new Error(tooLarge(bytes));
  text = text.replace(/^\uFEFF/, '').trim();
  if (!text.includes('://') && /^[A-Za-z0-9+/_=\-\s]+$/.test(text)) {
    try {
      const decoded = decode64(text).trim();
      if (decoded.includes('://') || /^[{\[]/.test(decoded) || decoded.startsWith('proxies:')) text = decoded;
    } catch { /* The YAML parser below reports non-subscription data. */ }
  }
  const nodes = [], warnings = [], skipped = [];
  let total = 0, duplicates = 0;
  const fingerprints = new Set();
  function add(input, mapper, index) {
    try {
      const node = mapper(input);
      const identity = JSON.stringify({ ...node, id: undefined, name: undefined });
      if (fingerprints.has(identity)) { duplicates++; warnings.push(`第${index + 1}条线路重复，已跳过`); return; }
      fingerprints.add(identity);
      // Imported IDs never get to collide with or replace an existing record.
      node.id = randomUUID();
      nodes.push(node);
    } catch (err) {
      skipped.push({ index: index + 1, name: describe(input), reason: err.message });
      warnings.push(`第${index + 1}条线路未导入：${err.message}`);
    }
  }
  if (/^(?:ss|vmess|vless|trojan|socks5?|https?):\/\//i.test(text)) {
    const lines = text.split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'));
    checkCount(total = lines.length);
    lines.forEach((line, i) => add(line, shareURL, i));
  } else {
    let doc;
    try { doc = YAML.parse(text, { maxAliasCount: 10, uniqueKeys: true }); } catch { throw new Error('订阅不是有效的JSON、YAML或分享链接'); }
    let source, mapper;
    if (Array.isArray(doc)) { source = doc; mapper = normalizeNode; }
    else if (doc && Array.isArray(doc.proxies)) { source = doc.proxies; mapper = fromClash; }
    else if (doc && Array.isArray(doc.outbounds)) {
      const groupTypes = new Set(['direct', 'block', 'dns', 'selector', 'urltest']);
      source = doc.outbounds.filter(x => !groupTypes.has(x?.type));
      mapper = fromSingbox;
      if (source.length !== doc.outbounds.length) warnings.push('仅导入实际节点；原配置的分组、监听、DNS和路由不会导入');
    } else if (doc && Array.isArray(doc.nodes)) { source = doc.nodes; mapper = normalizeNode; }
    else if (doc && doc.type && doc.server) { source = [doc]; mapper = own(doc, 'server_port') ? fromSingbox : normalizeNode; }
    else throw new Error('未找到线路列表；支持Clash proxies、sing-box outbounds或分享链接');
    checkCount(total = source.length);
    source.forEach((node, i) => add(node, mapper, i));
  }
  if (!nodes.length) throw new Error(warnings.length ? `没有可用线路。${warnings.slice(0, 3).join('；')}` : '订阅中没有可用线路');
  return { nodes, warnings, report: { total, imported: nodes.length, duplicates, skipped } };
}

// Replaces one subscription's nodes. Unchanged nodes keep their ID; otherwise a name that
// is unique on both sides identifies the same node after its server or credentials change.
function mergeSubscription({ nodes, selectedNodeId = null, subscriptionId, incoming }) {
  const identity = n => JSON.stringify({ ...n, id: undefined, name: undefined, subscriptionId: undefined });
  const count = list => list.reduce((m, n) => m.set(n.name, (m.get(n.name) || 0) + 1), new Map());
  const previous = nodes.filter(n => n.subscriptionId === subscriptionId);
  const others = nodes.filter(n => n.subscriptionId !== subscriptionId);
  const byIdentity = new Map(previous.map(n => [identity(n), n.id]));
  const byName = new Map(previous.map(n => [n.name, n.id]));
  const oldNames = count(previous), newNames = count(incoming);
  const used = new Set();
  // Exact matches claim their IDs first, so a renamed node cannot lose its ID to a name match.
  const ids = incoming.map(n => {
    const id = byIdentity.get(identity(n));
    if (!id || used.has(id)) return null;
    used.add(id);
    return id;
  });
  const imported = incoming.map((n, i) => {
    let id = ids[i];
    if (!id && oldNames.get(n.name) === 1 && newNames.get(n.name) === 1 && !used.has(byName.get(n.name))) {
      id = byName.get(n.name);
      used.add(id);
    }
    return { ...n, id: id || randomUUID(), subscriptionId };
  });
  const merged = [...others, ...imported];
  const selectionLost = Boolean(selectedNodeId) && !merged.some(n => n.id === selectedNodeId);
  // Never switch to a different exit silently; only a first import picks a default.
  const selected = selectionLost ? null : selectedNodeId || (nodes.length ? null : merged[0]?.id) || null;
  return { nodes: merged, imported, selectedNodeId: selected, selectionLost };
}

function toOutbound(input) {
  const node = normalizeNode(input);
  const out = { type: node.type === 'socks5' ? 'socks' : node.type, tag: 'proxy', server: node.server, server_port: node.port };
  for (const key of ['username', 'password', 'uuid', 'method', 'security', 'flow']) if (node[key] !== undefined) out[key] = node[key];
  if (node.type === 'socks5') out.version = '5';
  if (node.type === 'vmess') out.alter_id = node.alterId;
  if (node.tls) {
    out.tls = { enabled: true };
    if (node.serverName) out.tls.server_name = node.serverName;
    if (node.alpn) out.tls.alpn = node.alpn;
    if (node.reality) out.tls.reality = { enabled: true, ...node.reality };
    if (node.fingerprint) out.tls.utls = { enabled: true, fingerprint: node.fingerprint };
  }
  if (node.transport) out.transport = node.transport;
  return out;
}

function normalizeRule(rule) {
  object(rule, '分流规则');
  const domain = hostname(String(rule.domain || '').trim().replace(/^\*?\./, ''), '分流域名');
  if (net.isIP(domain)) throw new Error('分流规则应使用域名');
  if (!['proxy', 'direct', 'block'].includes(rule.action)) throw new Error('分流动作只支持proxy、direct或block');
  return { id: rule.id ? str(rule.id, '规则ID', 80) : randomUUID(), domain, action: rule.action, enabled: rule.enabled !== false };
}

// Notes on how rules interact. Nothing here is an error: the most specific rule wins.
function ruleNotes(rules) {
  const active = rules.filter(r => r.enabled), notes = {};
  for (const rule of active) {
    const parent = active.filter(r => rule.domain.endsWith('.' + r.domain)).sort((x, y) => y.domain.length - x.domain.length)[0];
    if (parent) notes[rule.id] = parent.action === rule.action ? `与 ${parent.domain} 的规则重复，可以删除` : `优先于 ${parent.domain} 的规则`;
  }
  return notes;
}
function exportRules(rules) {
  return JSON.stringify({ version: 1, rules: rules.map(({ domain, action, enabled }) => ({ domain, action, enabled })) }, null, 2);
}
// Adds to the existing rules; an existing domain is kept and reported, never overwritten.
function importRules(text, existing = []) {
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error(`规则文件超过 ${MAX_BYTES / 1048576} MiB 上限；未导入任何规则`);
  let doc;
  try { doc = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('规则文件不是有效的 JSON，可能已损坏或不完整；未导入任何规则'); }
  if (doc?.version !== 1 || !Array.isArray(doc.rules)) throw new Error('不是本软件导出的规则文件；未导入任何规则');
  const added = [], skipped = [], domains = new Set(existing.map(r => r.domain));
  doc.rules.forEach((raw, i) => {
    try {
      const { domain, action, enabled } = object(raw, '分流规则');
      if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('enabled 必须是 true 或 false');
      const rule = normalizeRule({ domain, action, enabled });
      if (domains.has(rule.domain)) throw new Error(`${rule.domain} 已有规则，保留原规则`);
      domains.add(rule.domain); added.push(rule);
    } catch (e) { skipped.push({ index: i + 1, reason: e.message }); }
  });
  if (existing.length + added.length > MAX_RULES) throw new Error(`导入后共有 ${existing.length + added.length} 条规则，超过 ${MAX_RULES} 条上限（多出 ${existing.length + added.length - MAX_RULES} 条）；未导入任何规则`);
  return { rules: [...existing, ...added], total: doc.rules.length, added: added.length, skipped };
}
// The action the generated configuration applies to a host.
function actionFor(rules, host) {
  const match = rules.map(normalizeRule).filter(r => r.enabled && (host === r.domain || host.endsWith('.' + r.domain)))
    .sort((x, y) => y.domain.length - x.domain.length)[0];
  return match ? match.action : 'proxy';
}
function createConfig({ nodes, selectedNodeId, rules = [], port = 17890 }) {
  if (!Array.isArray(nodes)) throw new Error('线路列表格式错误');
  const node = nodes.find(x => x.id === selectedNodeId);
  if (!node) throw new Error('请先选择一条线路');
  if (!Array.isArray(rules) || rules.length > MAX_RULES) throw new Error(`分流规则最多 ${MAX_RULES} 条`);
  // sing-box uses the first match, so a subdomain rule must precede its parent's.
  const depth = rule => rule.domain.split('.').length;
  const routeRules = rules.map(normalizeRule).filter(rule => rule.enabled).sort((x, y) => depth(y) - depth(x))
    .map(({ domain, action }) => action === 'block' ? { domain_suffix: [domain], action: 'reject' } : { domain_suffix: [domain], action: 'route', outbound: action });
  return {
    log: { level: 'warn', timestamp: true },
    dns: { servers: [{ type: 'local', tag: 'local-dns' }], final: 'local-dns' },
    inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: portNumber(port, '本地端口') }],
    outbounds: [toOutbound(node), { type: 'direct', tag: 'direct' }],
    route: { rules: routeRules, final: 'proxy', default_domain_resolver: 'local-dns' }
  };
}

function tcpReachable(host, port, timeout = 4000) {
  return new Promise(resolve => {
    const start = Date.now();
    const socket = net.createConnection({ host, port });
    let finished = false;
    function finish(ok, detail) {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolve({ ok, latencyMs: ok ? Date.now() - start : null, detail });
    }
    socket.setTimeout(timeout, () => finish(false, 'TCP连接超时'));
    socket.once('connect', () => finish(true, 'TCP端口可达；尚未验证代理认证、出口或目标网站'));
    socket.once('error', e => finish(false, `TCP连接失败（${e.code || 'UNKNOWN'}）`));
  });
}
async function testNode(node) {
  const n = normalizeNode(node);
  return tcpReachable(n.server, n.port);
}
function httpsCheck() {
  return new Promise(resolve => {
    const start = Date.now();
    let finished = false;
    let timer;
    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    }
    const request = https.get('https://example.com/', { timeout: 5000, agent: false }, response => {
      response.resume();
      finish({ ok: response.statusCode >= 200 && response.statusCode < 400, latencyMs: Date.now() - start, code: response.statusCode });
    });
    timer = setTimeout(() => { finish({ ok: false, error: 'TIMEOUT' }); request.destroy(); }, 5000);
    request.setTimeout(5000, () => request.destroy(new Error('超时')));
    request.once('error', error => finish({ ok: false, error: error.code || 'TIMEOUT' }));
  });
}
function engineCheck(engine) {
  return engine?.available
    ? check('engine', '代理核心', 'pass', { critical: true, evidence: `核心已实际运行并返回版本：${engine.version || '未知版本'}` })
    : check('engine', '代理核心', 'fail', { critical: true, evidence: '随附的 sing-box 核心不存在或无法运行', remedy: '请重新安装完整版本' });
}
async function portCheck(port, connected) {
  return collect('port', '本地监听端口', { critical: true }, async () => {
    port = portNumber(port, '本地端口');
    if (connected) {
      const own = await tcpReachable('127.0.0.1', port);
      return own.ok ? { state: 'pass', evidence: `127.0.0.1:${port} 正由本软件的核心监听并接受连接` } : { state: 'fail', evidence: `127.0.0.1:${port} 没有响应`, remedy: '请断开后重新连接' };
    }
    const error = await new Promise(resolve => {
      const server = net.createServer();
      server.once('error', e => resolve(e.code || 'UNKNOWN'));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve('')));
    });
    if (!error) return { state: 'pass', evidence: `127.0.0.1:${port} 可以监听` };
    return { state: 'fail', evidence: error === 'EADDRINUSE' ? `127.0.0.1:${port} 已被其他程序占用` : `无法监听 127.0.0.1:${port}（${error}）`, remedy: '请在设置中修改端口' };
  });
}
async function diagnostics({ port = 17890, engine, connected = false, lookup = dns.lookup, request = httpsCheck } = {}) {
  const system = check('system', '系统环境', (process.platform === 'win32' && process.arch === 'x64') || (process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch)) ? 'pass' : 'fail', { evidence: `${os.type()} ${os.release()} · ${process.arch}`, remedy: '本软件面向 64 位 Windows 和 macOS' });
  const network = await Promise.all([
    portCheck(port, connected),
    collect('dns', '系统 DNS', {}, async () => {
      const start = Date.now();
      try { await lookup('example.com'); } catch (e) { return { state: 'fail', evidence: `example.com 解析失败（${e.code || 'UNKNOWN'}）`, remedy: '请检查本机网络' }; }
      return { state: 'pass', evidence: 'example.com 解析成功', latencyMs: Date.now() - start };
    }),
    collect('https', '直连 HTTPS', {}, async () => {
      const r = await request();
      return r.ok ? { state: 'pass', evidence: `example.com 返回 HTTP ${r.code}；此项为直连，不代表代理可用`, latencyMs: r.latencyMs } : { state: 'fail', evidence: `example.com 直连未通过（${r.error || r.code}）；此项不经过代理` };
    })
  ]);
  return [system, engineCheck(engine), ...network];
}

module.exports = { tooLarge, normalizeNode, parseSubscription, mergeSubscription, normalizeRule, ruleNotes, exportRules, importRules, actionFor, createConfig, engineCheck, portCheck, diagnostics, testNode };
