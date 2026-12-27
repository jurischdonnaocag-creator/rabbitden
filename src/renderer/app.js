'use strict';

(() => {
  const $ = id => document.getElementById(id);
  // Pages reached through a tab inside another page.
  const pageGroups = {dashboard:'dashboard',profiles:'profiles',nodes:'nodes',subscriptions:'nodes',rules:'nodes',diagnostics:'diagnostics',settings:'settings',about:'settings'};
  const protocolNames = {http:'HTTP',socks:'SOCKS5',socks5:'SOCKS5',shadowsocks:'SHADOWSOCKS',trojan:'TROJAN',vmess:'VMESS',vless:'VLESS'};
  let state = {version:'',settings:{port:17890,theme:'light',claudePath:''},profiles:[],nodes:[],subscriptions:[],rules:[],connection:{status:'disconnected',systemProxy:false},engine:{available:false},cli:{available:false},logs:[],diagnostics:[]};
  let ready = false;
  let settingsDirty = false;
  let editingNode = null;
  let confirmResolver = null;
  let diagnosticsRunning = false;
  const busyKeys = new Set();
  const nodeTests = new Map();
  const api = window.desktop;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function actionButton(text, action, id, variant = 'button small secondary') {
    const button = el('button', variant, text);
    button.type = 'button';
    button.dataset.action = action;
    if (id) button.dataset.id = id;
    return button;
  }
  function hasActiveConnection() {
    return ['connecting','connected'].includes(state.connection?.status);
  }
  function selectedProfile() { return state.profiles.find(profile => profile.id === state.selectedProfileId); }
  function selectedNode() { return state.nodes.find(node => node.id === state.selectedNodeId); }
  function needsProxyRestore() { return state.connection?.status === 'error' && state.connection?.systemProxy === true; }
  function setText(id, value) { $(id).textContent = value === undefined || value === null || value === '' ? '—' : String(value); }
  function errorMessage(error) {
    const message = error?.message || String(error || '发生未知错误');
    return message.replace(/^Error invoking remote method '[^']+': Error:\s*/, '');
  }
  function hideError() { if ($('globalError').matches(':popover-open')) $('globalError').hidePopover(); }
  function showError(error) {
    setText('globalErrorText', errorMessage(error));
    // Reopening puts it above any dialog opened since.
    hideError(); $('globalError').showPopover();
  }
  function toast(message, kind = 'success') {
    const item = el('div', `toast ${kind}`);
    item.append(el('span','toast-symbol',kind === 'error' ? '!' : kind === 'warn' ? 'i' : '✓'),el('span','',message));
    $('toastContainer').append(item);
    while ($('toastContainer').children.length > 3) $('toastContainer').firstElementChild.remove();
    setTimeout(() => item.remove(), kind === 'error' ? 9000 : 6000);
  }
  async function invoke(action, payload) {
    if (!api || typeof api.invoke !== 'function') throw new Error('桌面服务尚未连接，请通过已安装的桌面程序启动。');
    return api.invoke(action, payload);
  }
  async function perform(key, button, label, task) {
    if (busyKeys.has(key)) return;
    busyKeys.add(key);
    const oldLabel = button?.textContent;
    if (button) {
      button.dataset.busy = 'true';
      button.disabled = true;
      if (label) button.textContent = label;
    }
    applyControlStates();
    try { return await task(); }
    catch (error) { showError(error); return undefined; }
    finally {
      busyKeys.delete(key);
      if (button) {
        delete button.dataset.busy;
        if (label && oldLabel !== undefined) button.textContent = oldLabel;
        button.disabled = false;
      }
      applyControlStates();
    }
  }
  function acceptState(next) {
    if (!next || typeof next !== 'object' || !next.settings) throw new Error('桌面服务返回了无效的配置状态。');
    state = {...state, ...next};
    for (const key of ['profiles','nodes','subscriptions','rules','logs','diagnostics']) if (!Array.isArray(state[key])) state[key] = [];
    ready = true;
    render();
  }
  async function change(action, payload) {
    const next = await invoke(action, payload);
    acceptState(next);
    return next;
  }
  function navigate(page) {
    if (!Object.hasOwn(pageGroups,page)) return;
    document.querySelectorAll('.page').forEach(section => { section.hidden = section.id !== `page-${page}`; });
    document.querySelectorAll('.nav-item,.segment').forEach(button => {
      const target = button.dataset.pageLink;
      if (target === (button.classList.contains('segment') ? page : pageGroups[page])) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
    });
    window.scrollTo({top:0,behavior:'instant'});
  }
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
    const title = theme === 'light' ? '切换深色主题' : '切换浅色主题';
    $('themeToggle').title = title;
    $('themeToggle').setAttribute('aria-label', title);
  }
  function applyControlStates() {
    const locked = hasActiveConnection();
    document.querySelectorAll('.edit-lock').forEach(button => { button.disabled = !ready || locked || button.dataset.busy === 'true'; });
    document.querySelectorAll('.connection-edit-lock').forEach(fieldset => { fieldset.disabled = !ready || locked; });
    document.querySelectorAll('.locked-notice').forEach(item => { item.hidden = !locked; });
    document.querySelectorAll('[data-needs-ready]').forEach(button => { button.disabled = !ready || button.dataset.busy === 'true'; });
    $('systemProxy').disabled = !ready || locked || busyKeys.has('connection');
    renderHome();
    $('runDiagnosticsButton').disabled = !ready || diagnosticsRunning;
    $('homeNodeSelect').disabled = !ready || locked || state.nodes.length === 0 || busyKeys.has('node-select');
    $('homeProfileSelect').disabled = !ready || state.profiles.length === 0 || busyKeys.has('profile-select');
    document.querySelectorAll('[data-action="select-profile"]').forEach(button => { button.disabled = !ready || button.dataset.id === state.selectedProfileId || busyKeys.has('profile-select'); });
    document.querySelectorAll('[data-action="test-node"]').forEach(button => {
      const pending=busyKeys.has(`node-test:${button.dataset.id}`);
      button.disabled=!ready||pending;
      button.textContent=pending?'检测中…':'测试';
    });
    for (const id of ['saveProfileButton','saveNodeButton','saveSettingsButton','importSubscriptionButton','saveRuleButton']) {
      const button = $(id);
      if (button.dataset.busy === 'true') button.disabled = true;
    }
  }
  function render() {
    applyTheme(state.settings.theme);
    setText('aboutVersion',state.version ? `版本 ${state.version}` : 'v—');
    renderHomeSelects();
    renderProfiles();
    renderNodes();
    renderSubscriptions();renderRules();
    renderDiagnostics();
    renderLogs();
    renderSettings();
    applyControlStates();
  }
  // The home screen always offers exactly one next step.
  function homeStep() {
    const status = state.connection?.status, node = selectedNode(), profile = selectedProfile();
    if (!ready) return {mood:'hiding',title:'正在读取本机配置',text:'',label:'请稍候',disabled:true};
    if (busyKeys.has('connection') || status === 'connecting') {
      const closing = status === 'connected' || needsProxyRestore();
      return {mood:closing?'awake':'peeking',busy:true,title:closing?'正在断开':'正在连接',text:closing?'正在恢复原来的设置。':`正在接通「${node?.name || '所选线路'}」。`,label:closing?'断开中…':'连接中…',disabled:true};
    }
    if (needsProxyRestore()) return {mood:'worried',title:'系统代理还没恢复',text:'上次断开没有完成，再试一次就好。',label:'恢复系统代理',action:'toggle-connection'};
    if (!state.engine?.available) return {mood:'worried',title:'代理核心不可用',text:'运行一次检测，看看缺了什么。',label:'去检测',page:'diagnostics'};
    if (status === 'connected') {
      if (!profile) return {mood:'awake',title:'已连接，还差一个配置',text:state.profiles.length?'在下面选一个配置，就能启动。':'选一个项目目录，就能启动。',label:state.profiles.length?'选择配置':'新建配置',...(state.profiles.length?{page:'profiles'}:{action:'add-profile'})};
      if (!state.cli?.available) return {mood:'awake',title:'已连接，还没找到 Claude Code',text:'请先安装官方 Claude Code，或告诉我它在哪里。',label:'选择程序位置',page:'settings'};
      const launching = busyKeys.has('launch');
      return {mood:'awake',title:'可以开工了',text:`用「${profile.name}」打开 Claude Code。`,label:launching?'正在打开…':'启动 Claude Code',action:'launch-cli',disabled:launching};
    }
    if (!state.nodes.length) return {mood:'hiding',title:'先接一条线路',text:'粘贴你的订阅，剩下的交给兔子洞。',label:'导入订阅',page:'subscriptions',addNode:true};
    if (!node) return {mood:'hiding',title:'选一条线路',text:'在下面选好，就可以连接。',label:'查看线路',page:'nodes'};
    if (status === 'error') return {mood:'worried',title:'没连上',text:state.connection.error || '请换一条线路，或先测试它。',label:'重新连接',action:'toggle-connection'};
    return {mood:'peeking',title:'准备好了',text:`点一下，经「${node.name}」连接。`,label:'连接',action:'toggle-connection'};
  }
  function renderHome() {
    const step = homeStep(), connection = state.connection || {}, node = selectedNode(), profile = selectedProfile();
    const connected = connection.status === 'connected' && !busyKeys.has('connection');
    const home = $('page-dashboard'), button = $('primaryAction');
    home.dataset.mood = step.mood; home.dataset.busy = String(!!step.busy);
    // Unchanged text is left alone so that it is not announced again.
    for (const [id,text] of [['homeTitle',step.title],['homeDescription',step.text]]) if ($(id).textContent !== text) $(id).textContent = text;
    button.textContent = step.label; button.disabled = !!step.disabled;
    delete button.dataset.action; delete button.dataset.pageLink;
    if (step.page) button.dataset.pageLink = step.page; else if (step.action) button.dataset.action = step.action;
    $('addNodeLink').hidden = !step.addNode;
    $('disconnectButton').hidden = !connected;
    $('loginCliButton').hidden = step.action !== 'launch-cli'; $('loginCliButton').disabled = !!step.disabled;
    setText('homeNodeDetail',node ? `${protocolNames[node.type] || node.type} · 管理` : '管理线路');
    setText('homeWorkDir',profile?.workDir || '管理配置'); $('homeWorkDir').title = profile?.workDir || '';
    if (hasActiveConnection()) $('systemProxy').checked = !!connection.systemProxy;
    setText('systemProxyText',$('systemProxy').checked ? '开启' : '关闭');
    setText('homeProxyAddress',`127.0.0.1:${state.settings.port || 17890}`);
    setText('statusEngine',!ready ? '—' : state.engine?.available ? '核心就绪' : '核心不可用');
    setText('statusCli',!ready ? '—' : state.cli?.available ? 'Claude Code 已找到' : 'Claude Code 未找到');
  }
  function fillSelect(id, items, selected, none) {
    const options = items.map(item => { const option = el('option','',item.name); option.value = item.id; return option; });
    if (!items.some(item => item.id === selected)) { const option = el('option','',items.length ? '请选择' : none); option.value = ''; options.unshift(option); }
    $(id).replaceChildren(...options); $(id).value = selected && items.some(item => item.id === selected) ? selected : '';
  }
  function renderHomeSelects() {
    fillSelect('homeNodeSelect',state.nodes,state.selectedNodeId,'还没有线路');
    fillSelect('homeProfileSelect',state.profiles,state.selectedProfileId,'还没有配置');
  }
  function emptyState(title, description, buttonText, action) {
    const box = el('div','empty-state');
    box.append(el('h3','',title),el('p','',description));
    if (buttonText) box.append(actionButton(buttonText,action,'','button secondary'));
    return box;
  }
  function summaryLine(label, value) {
    const row = el('div');row.append(el('span','',label),el('code','',value || '—')); return row;
  }
  function renderProfiles() {
    const list = $('profilesList'); list.replaceChildren();
    if (!state.profiles.length) { list.append(emptyState('挖第一个洞','为一个项目选好目录，它会得到自己独立的 Claude Code 数据目录。','新建配置','add-profile')); return; }
    for (const profile of state.profiles) {
      const active = profile.id === state.selectedProfileId;
      const row = el('div',`row profile-row ${active?'selected':''}`);
      const select = actionButton('','select-profile',profile.id,'selector');select.setAttribute('aria-label',`使用配置 ${profile.name}`);select.setAttribute('aria-pressed',String(active));
      const info = el('div','row-main');info.append(el('b','',profile.name));
      const dir = el('code','',profile.workDir);dir.title = `项目目录：${profile.workDir}\n独立配置目录：${profile.configDir}`;info.append(dir);
      const actions = el('div','button-row');
      actions.append(actionButton('打开目录','open-profile',profile.id),actionButton('编辑','edit-profile',profile.id),actionButton('重置','reset-profile',profile.id,'button small ghost'),actionButton('删除','delete-profile',profile.id,'button small ghost'));
      row.append(select,info,actions);list.append(row);
    }
  }
  function renderNodes() {
    const list = $('nodesList'); list.replaceChildren();
    setText('nodeListCount',state.nodes.length);
    if (!state.nodes.length) { list.append(emptyState('还没有线路','从订阅导入，或手动添加一条你有权使用的线路。','添加线路','add-node')); return; }
    for (const node of state.nodes) {
      const row = el('div',`row node-row ${node.id===state.selectedNodeId?'selected':''}`);
      const selector = actionButton('','select-node',node.id,'selector edit-lock');selector.title=`使用线路 ${node.name}`;selector.setAttribute('aria-label',selector.title);selector.setAttribute('aria-pressed',node.id===state.selectedNodeId?'true':'false');
      const name = el('div','row-main');name.append(el('b','',node.name),el('code','',`${protocolNames[node.type] || node.type} · ${node.server || '—'}:${node.port || '—'}`));
      const actions = el('div','button-row');
      const testButton = actionButton('测试','test-node',node.id); testButton.disabled=busyKeys.has(`node-test:${node.id}`); if(testButton.disabled)testButton.textContent='检测中…';
      actions.append(testButton,actionButton('编辑','edit-node',node.id,'button small secondary edit-lock'),actionButton('删除','delete-node',node.id,'button small ghost edit-lock'));
      actions.lastElementChild.setAttribute('aria-label',`删除线路 ${node.name}`);
      row.append(selector,name,actions);
      const test=nodeTests.get(node.id);
      if(test) row.append(el('div',`latency-text ${test.ok?'pass':'fail'}`,`${test.ok?'经代理请求成功':'线路不可用'}${Number.isFinite(test.latencyMs)?` · ${test.latencyMs} ms`:''} · ${test.detail || ''}`));
      list.append(row);
    }
  }
  function safeHost(url) {
    if (!url) return '从配置内容导入';
    try { return new URL(url).hostname; } catch { return '已保存订阅链接'; }
  }
  function dateTime(value, full=false) {
    if (!value) return '—';
    let date = new Date(value);
    if (!Number.isFinite(date.getTime())) return String(value).slice(0,full?30:12);
    return full ? date.toLocaleString('zh-CN',{hour12:false}) : date.toLocaleTimeString('zh-CN',{hour12:false});
  }
  function renderSubscriptions() {
    const list=$('subscriptionsList');list.replaceChildren();setText('subscriptionCount',state.subscriptions.length);
    if(!state.subscriptions.length){list.append(emptyState('还没有保存的订阅','导入后会显示在这里。'));return;}
    for(const subscription of state.subscriptions){
      const card=el('div','row stacked');
      const header=el('div','row-head');header.append(el('h3','',subscription.name),el('span','badge subtle',`${subscription.nodeCount ?? state.nodes.filter(node=>node.subscriptionId===subscription.id).length} 条线路`));
      const meta=el('div','subscription-meta');meta.append(el('code','',safeHost(subscription.url)),el('span','',`上次更新：${dateTime(subscription.updatedAt,true)}`));
      if(subscription.skippedCount||subscription.duplicates){
        const details=el('details','small-text');
        details.append(el('summary','',`共 ${subscription.total} 条，跳过重复 ${subscription.duplicates||0} 条，无法导入 ${subscription.skippedCount||0} 条`));
        for(const item of subscription.skipped||[])details.append(el('div','muted',`第 ${item.index} 条${item.name?`「${item.name}」`:''}：${item.reason}`));
        if(subscription.skippedCount>(subscription.skipped||[]).length)details.append(el('div','muted',`其余 ${subscription.skippedCount-subscription.skipped.length} 条未列出`));
        meta.append(details);
      }
      const footer=el('div','row-foot');
      const actions=el('div','button-row');
      if(subscription.url)actions.append(actionButton('立即更新','refresh-subscription',subscription.id,'button small secondary edit-lock'));
      actions.append(actionButton('移除','delete-subscription',subscription.id,'button small ghost edit-lock'));
      footer.append(el('span','small-text muted',subscription.url?'可从链接刷新':'本地内容导入'),actions);card.append(header,meta,footer);list.append(card);
    }
  }
  const ruleActions={proxy:'走代理',direct:'直连',block:'阻止'};
  function renderRules() {
    const list=$('rulesList');list.replaceChildren();setText('ruleCount',state.rules.length);
    if(!state.rules.length){list.append(emptyState('没有分流规则','默认所有流量都走所选线路。'));return;}
    for(const rule of state.rules){
      const item=el('div','row stacked');
      const header=el('div','row-head');header.append(el('h3','',rule.domain),el('span',`badge ${rule.enabled?'ready':'subtle'}`,`${ruleActions[rule.action]}${rule.enabled?'':' · 已停用'}`));
      const actions=el('div','button-row');actions.append(actionButton('编辑','edit-rule',rule.id,'button small secondary edit-lock'),actionButton(rule.enabled?'停用':'启用','toggle-rule',rule.id,'button small secondary edit-lock'),actionButton('删除','delete-rule',rule.id,'button small ghost edit-lock'));
      const footer=el('div','row-foot');footer.append(el('span','small-text muted',state.ruleNotes?.[rule.id]||'包含该域名的所有子域名'),actions);
      item.append(header,footer);list.append(item);
    }
  }
  function renderDiagnostics() {
    const list=$('diagnosticsList');list.replaceChildren();
    if(diagnosticsRunning){list.append(emptyState('正在检查实际环境','请稍候，检测结果会在完成后显示。'));setText('diagnosticsSummary','检测中…');return;}
    if(!state.diagnostics.length){list.append(emptyState('还没有检测结果','检查本机组件、连接和系统环境，每一项都给出证据。'));setText('diagnosticsSummary','尚未检测');return;}
    const states={pass:['✓','通过','pass'],fail:['×','未通过','fail'],incomplete:['?','证据不完整','warn'],info:['i','仅供参考','info']};
    const counts={pass:0,fail:0,incomplete:0,info:0};let blocking=0;
    for(const item of state.diagnostics){
      const key=Object.hasOwn(states,item.state)?item.state:'incomplete';counts[key]++;
      if(item.critical&&key!=='pass')blocking++;
      const [symbol,label,tone]=states[key];
      const row=el('div',`row diagnostic-row ${tone}`);
      row.append(el('span','diagnostic-symbol',symbol));
      const info=el('div','row-main');
      info.append(el('h3','',`${item.name || item.id || '检测项目'} · ${label}${item.critical?' · 关键项':''}`),el('p','',`证据：${item.evidence || '无'}`));
      if(item.remedy&&key!=='pass')info.append(el('p','',`处理：${item.remedy}`));
      row.append(info);
      if(Number.isFinite(item.latencyMs))row.append(el('span','diagnostic-time',`${item.latencyMs} ms`));
      list.append(row);
    }
    setText('diagnosticsSummary',`${counts.pass} 项通过 · ${counts.fail} 项未通过 · ${counts.incomplete} 项证据不完整${blocking?` · ${blocking} 个关键项待处理`:''}`);
  }
  function makeLog(entry) {
    const level=['warn','error'].includes(entry.level)?entry.level:'info';
    const row=el('div',`log-row ${level}`);const time=el('time','',dateTime(entry.time,true));
    row.append(time,el('span','status-dot'),el('span','log-message',entry.message || ''));return row;
  }
  function renderLogs() {
    const all=$('allLogs');all.replaceChildren();
    const logs=[...state.logs].reverse();
    if(!logs.length){all.append(emptyState('暂无日志','连接和启动的记录会显示在这里。'));return;}
    const filtered=logs.filter(entry=>$('logFilter').value==='all'||entry.level===$('logFilter').value);
    if(!filtered.length)all.append(emptyState('没有对应级别的日志','换一个筛选条件查看其他记录。'));
    for(const entry of filtered)all.append(makeLog(entry));
  }
  function renderSettings() {
    if(!settingsDirty){$('settingsPort').value=state.settings.port || 17890;$('settingsTheme').value=state.settings.theme || 'light';$('settingsClaudePath').value=state.settings.claudePath || '';}
    setText('cliPathHint',state.cli?.available ? `当前检测到：${state.cli.path}` : '尚未找到官方 CLI。请先安装官方 Claude Code，或选择现有可执行文件。');
  }
  function openProfileDialog(id) {
    const profile=state.profiles.find(item=>item.id===id);
    $('profileForm').reset();$('profileId').value=profile?.id || '';setText('profileDialogTitle',profile?'编辑配置':'新建配置');
    $('profileName').value=profile?.name || '';$('profileWorkDir').value=profile?.workDir || '';
    $('profileConfigRow').hidden=!profile?.configDir;setText('profileConfigDir',profile?.configDir);
    $('profileDialog').showModal();
  }
  function updateNodeFields() {
    const type=$('nodeType').value;
    $('nodeUsernameRow').hidden=!['http','socks5'].includes(type);
    $('nodePasswordRow').hidden=['vmess','vless'].includes(type);
    $('nodeUuidRow').hidden=!['vmess','vless'].includes(type);
    $('nodeUuid').required=['vmess','vless'].includes(type);
    $('nodeMethodRow').hidden=type!=='shadowsocks';$('nodeMethod').required=type==='shadowsocks';
    $('nodeSniRow').hidden=!$('nodeTls').checked;
    $('nodeTransportDetails').hidden=!['trojan','vmess','vless'].includes(type);
    $('nodePassword').required=!editingNode && ['trojan','shadowsocks'].includes(type);
  }
  async function openNodeDialog(id) {
    if(hasActiveConnection())throw new Error('请先断开连接，再编辑线路。');
    const node=id ? await invoke('node:get',{id}) : null;
    if(id && !node)throw new Error('未找到这条线路，请刷新后重试。');
    editingNode=node;
    $('nodeForm').reset();$('nodeId').value=node?.id || '';setText('nodeDialogTitle',node?'编辑线路':'添加线路');
    $('nodeName').value=node?.name || '';$('nodeType').value=node?.type==='socks'?'socks5':node?.type || 'http';
    $('nodeServer').value=node?.server || '';$('nodePort').value=node?.port || '';$('nodeUsername').value=node?.username || '';
    $('nodePassword').value='';$('nodePassword').placeholder=node?'留空保留已保存的密码':'线路密码';
    setText('nodePasswordHint',node?'留空将继续使用已有密码。':'填写线路服务商提供的密码。');
    $('nodeUuid').value=node?.uuid || '';$('nodeMethod').value=node?.method || 'aes-128-gcm';
    $('nodeTls').checked=!!node?.tls;$('nodeServerName').value=node?.serverName || '';
    $('nodeWsPath').value=node?.wsPath || (node?.transport?.type==='ws'?node.transport.path:'') || '';
    $('nodeWsHost').value=node?.wsHost || (node?.transport?.type==='ws'?node.transport.headers?.Host:'') || '';
    $('nodeTransportDetails').open=!!($('nodeWsPath').value||$('nodeWsHost').value);
    updateNodeFields();$('nodeDialog').showModal();
  }
  function askConfirmation(title, message, acceptText='确认删除') {
    if(confirmResolver)confirmResolver(false);
    setText('confirmTitle',title);setText('confirmMessage',message);setText('confirmAccept',acceptText);
    $('confirmDialog').showModal();
    return new Promise(resolve=>{confirmResolver=resolve;});
  }
  function finishConfirmation(accepted) {
    const resolve=confirmResolver;confirmResolver=null;$('confirmDialog').close();if(resolve)resolve(accepted);
  }
  async function exportReport(button) {
    await perform('report-export',button,'导出中…',async()=>{
      const result=await invoke('report:export');
      if(!result?.canceled)toast(`报告已导出：${result?.filePath || '已保存'}`);
    });
  }
  function toggleConnection(){return perform('connection',null,null,async()=>{
    hideError();
    if(state.connection.status==='connected'||needsProxyRestore()){
      await change('connection:disconnect');toast('代理连接已断开。');
    }else{
      const useSystemProxy=$('systemProxy').checked;
      try{await change('connection:connect',{systemProxy:useSystemProxy});}
      catch(error){
        // The home screen already explains this failure.
        if(state.connection.status==='error'&&state.connection.error===errorMessage(error)&&!$('page-dashboard').hidden)return;
        throw error;
      }
      if(state.connection.status==='connected')toast(useSystemProxy?'代理已连接，Windows 系统代理已启用。':'代理已连接，可启动本机 Claude Code。');
      else if(state.connection.status==='error')throw new Error(state.connection.error || '连接未成功，请查看运行日志。');
    }
  });}
  async function runAction(action,button) {
    const id=button?.dataset.id;
    if(!ready && !['official-help','singbox-help'].includes(action))throw new Error('本机配置尚未读取完成，请稍后重试。');
    switch(action){
      case 'official-help':return invoke('external:open',{url:'https://code.claude.com/docs/en/overview'});
      case 'singbox-help':return invoke('external:open',{url:'https://github.com/SagerNet/sing-box'});
      case 'add-profile':return openProfileDialog();
      case 'edit-profile':return openProfileDialog(id);
      case 'open-profile':return perform('profile-open',button,null,()=>invoke('profile:open',{id}));
      case 'select-profile':return perform('profile-select',button,null,async()=>{await change('profile:select',{id});toast('已切换工作配置');});
      case 'reset-profile':{
        const profile=state.profiles.find(item=>item.id===id);
        if(await askConfirmation('重置配置数据',`确认重置「${profile?.name || '此配置'}」？将永久删除它的登录状态、会话历史和缓存，无法恢复。设置、CLAUDE.md、命令、技能和 MCP 配置会先导出；项目文件和其他配置不受影响。请先关闭它的 Claude 终端。`,'导出并重置'))return perform('profile-reset',button,'重置中…',async()=>{const result=await invoke('profile:reset',{id});toast(`已重置，设置已导出到：${result.exportDir}`);});return;
      }
      case 'delete-profile':{
        const profile=state.profiles.find(item=>item.id===id);
        if(await askConfirmation('移除工作配置',`确认移除「${profile?.name || '此配置'}」？只移除配置记录，项目文件与官方 Claude 配置目录均保留。`))return perform('profile-delete',button,null,async()=>{await change('profile:delete',{id});toast('已移除配置');});return;
      }
      case 'pick-workspace':return perform('pick-path',button,'选择中…',async()=>{const result=await invoke('path:pick',{kind:'workspace'});if(!result?.canceled && result?.path)$('profileWorkDir').value=result.path;});
      case 'pick-claude':return perform('pick-path',button,'选择中…',async()=>{const result=await invoke('path:pick',{kind:'claude'});if(!result?.canceled && result?.path){$('settingsClaudePath').value=result.path;settingsDirty=true;}});
      case 'add-node':return openNodeDialog();
      case 'edit-node':return perform('node-open',button,null,()=>openNodeDialog(id));
      case 'select-node':return perform('node-select',button,null,async()=>{await change('node:select',{id});toast('已选择线路');});
      case 'delete-node':{
        const node=state.nodes.find(item=>item.id===id);
        if(await askConfirmation('删除线路',`确认删除「${node?.name || '此线路'}」？此操作只移除保存在本机的线路记录。`))return perform('node-delete',button,null,async()=>{await change('node:delete',{id});nodeTests.delete(id);toast('已删除线路');});return;
      }
      case 'test-node':return perform(`node-test:${id}`,button,'检测中…',async()=>{const result=await invoke('node:test',{id});nodeTests.set(id,result);renderNodes();applyControlStates();toast(`${result.ok?'经代理请求成功':'线路不可用'}${Number.isFinite(result.latencyMs)?` · ${result.latencyMs} ms`:''}。${result.ok?'':result.detail||''}`,result.ok?'success':'warn');});
      case 'refresh-subscription':return perform('subscription-refresh',button,'更新中…',async()=>{const before=state.selectedNodeId;for(const node of state.nodes)if(node.subscriptionId===id)nodeTests.delete(node.id);await change('subscription:refresh',{id});const lost=before&&!state.selectedNodeId;toast(lost?'订阅已更新；原来选中的线路已不存在，请重新选择':'订阅已更新',lost?'warn':'success');});
      case 'toggle-rule':return perform('rule-save',button,null,()=>change('rule:save',{id,enabled:!state.rules.find(rule=>rule.id===id)?.enabled}));
      case 'edit-rule':{const rule=state.rules.find(item=>item.id===id);if(!rule)return;$('ruleId').value=rule.id;$('ruleDomain').value=rule.domain;$('ruleAction').value=rule.action;$('saveRuleButton').textContent='保存修改';$('ruleDomain').focus();return;}
      case 'import-rules':return perform('rule-import',button,'导入中…',async()=>{const result=await invoke('rule:import');if(result.canceled)return;toast(`已导入 ${result.added} 条${result.skipped.length?`，跳过 ${result.skipped.length} 条：第${result.skipped[0].index}条 ${result.skipped[0].reason}${result.skipped.length>1?' 等，详见日志':''}`:''}`,result.skipped.length?'warn':'success');});
      case 'export-rules':return perform('rule-export',button,null,async()=>{const result=await invoke('rule:export');if(!result.canceled)toast(`规则已导出：${result.filePath}`);});
      case 'delete-rule':return perform('rule-delete',button,null,async()=>{await change('rule:delete',{id});toast('已删除规则');});
      case 'delete-subscription':{
        const subscription=state.subscriptions.find(item=>item.id===id);
        if(await askConfirmation('移除订阅',`确认移除「${subscription?.name || '此订阅'}」及其导入的线路？`))return perform('subscription-delete',button,null,async()=>{await change('subscription:delete',{id});toast('已移除订阅');});return;
      }
      case 'toggle-connection':return toggleConnection();
      case 'launch-cli':
      case 'login-cli':return perform('launch',null,null,async()=>{
        const result=await invoke('claude:launch',{profileId:state.selectedProfileId,login:action==='login-cli'});
        if(!result?.ok)throw new Error(result?.message || 'Claude Code 未能启动，请查看运行日志。');
        toast(result.message || (action==='login-cli'?'已打开官方登录终端，请在终端内完成登录。':'已启动本机 Claude Code 终端。'));
      });
      case 'run-diagnostics':return perform('diagnostics',button,'正在检测…',async()=>{
        diagnosticsRunning=true;renderDiagnostics();
        try{const results=await invoke('diagnostics:run');if(!Array.isArray(results))throw new Error('环境检测未返回有效结果。');state.diagnostics=results;toast('环境检测已完成，请查看各项实际结果。');}
        finally{diagnosticsRunning=false;renderDiagnostics();}
      });
      case 'open-data':return perform('open-data',button,null,()=>invoke('data:open'));
      case 'export-report':return exportReport(button);
      case 'clear-logs':{
        if(await askConfirmation('清空运行日志','确认清空本机运行日志？此操作不能撤销。','清空日志'))return perform('logs-clear',button,null,async()=>{await change('logs:clear');toast('运行日志已清空');});return;
      }
      default:throw new Error('该操作尚未接入桌面服务。');
    }
  }

  document.addEventListener('click',event=>{
    const pageLink=event.target.closest('[data-page-link]');
    if(pageLink){event.preventDefault();navigate(pageLink.dataset.pageLink);return;}
    const closeButton=event.target.closest('[data-close-dialog]');
    if(closeButton){if(closeButton.dataset.closeDialog==='confirmDialog')finishConfirmation(false);else $(closeButton.dataset.closeDialog).close();return;}
    const action=event.target.closest('[data-action]');
    if(action && !action.disabled){event.preventDefault();Promise.resolve(runAction(action.dataset.action,action)).catch(showError);}
  });
  $('dismissError').addEventListener('click',hideError);
  $('systemProxy').addEventListener('change',renderHome);
  $('confirmCancel').addEventListener('click',()=>finishConfirmation(false));
  $('confirmAccept').addEventListener('click',()=>finishConfirmation(true));
  $('confirmDialog').addEventListener('cancel',event=>{event.preventDefault();finishConfirmation(false);});
  document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',event=>{if(event.target===dialog){const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom){if(dialog.id==='confirmDialog')finishConfirmation(false);else dialog.close();}}}));
  $('logFilter').addEventListener('change',renderLogs);
  $('nodeType').addEventListener('change',()=>{if($('nodeType').value==='trojan')$('nodeTls').checked=true;else if(['socks5','shadowsocks'].includes($('nodeType').value))$('nodeTls').checked=false;updateNodeFields();});
  $('nodeTls').addEventListener('change',updateNodeFields);
  $('homeProfileSelect').addEventListener('change',()=>{
    const id=$('homeProfileSelect').value;if(!id)return;
    perform('profile-select',null,null,async()=>{await change('profile:select',{id});}).finally(renderHomeSelects);
  });
  $('homeNodeSelect').addEventListener('change',()=>{
    const id=$('homeNodeSelect').value;if(!id)return;
    perform('node-select',null,null,async()=>{await change('node:select',{id});}).finally(renderHomeSelects);
  });
  $('themeToggle').addEventListener('click',()=>perform('theme',$('themeToggle'),null,async()=>{
    const theme=state.settings.theme==='light'?'dark':'light';
    await change('settings:save',{...state.settings,theme});
    if(settingsDirty)$('settingsTheme').value=theme;
  }));
  $('profileForm').addEventListener('submit',event=>{
    event.preventDefault();
    perform('profile-save',$('saveProfileButton'),'保存中…',async()=>{
      const name=$('profileName').value.trim();const workDir=$('profileWorkDir').value.trim();
      if(!name||!workDir)throw new Error('请填写配置名称并选择本机项目目录。');
      const payload={name,workDir};if($('profileId').value)payload.id=$('profileId').value;
      await change('profile:save',payload);$('profileDialog').close();toast('工作配置已保存');
    });
  });
  $('nodeForm').addEventListener('submit',event=>{
    event.preventDefault();
    perform('node-save',$('saveNodeButton'),'保存中…',async()=>{
      if(hasActiveConnection())throw new Error('请先断开连接，再保存线路。');
      const type=$('nodeType').value;
      const port=Number($('nodePort').value);
      if(!Number.isInteger(port)||port<1||port>65535)throw new Error('线路端口必须是 1 到 65535 之间的整数。');
      const server=$('nodeServer').value.trim();
      if(!server||/\s|:\/\//.test(server))throw new Error('服务器地址请只填写域名或 IP，不包含协议头、路径或空格。');
      const payload={...(editingNode||{}),name:$('nodeName').value.trim(),type,server,port,username:$('nodeUsername').value.trim(),password:$('nodePassword').value,uuid:$('nodeUuid').value.trim(),method:$('nodeMethod').value.trim(),tls:$('nodeTls').checked,serverName:$('nodeServerName').value.trim(),wsPath:$('nodeWsPath').value.trim(),wsHost:$('nodeWsHost').value.trim()};
      if($('nodeId').value)payload.id=$('nodeId').value;
      if(!payload.name)throw new Error('请填写线路名称。');
      if(['vmess','vless'].includes(type)&&!payload.uuid)throw new Error('当前协议需要 UUID。');
      if(!['http','socks5'].includes(type))delete payload.username;
      if(!['vmess','vless'].includes(type))delete payload.uuid;
      if(type!=='shadowsocks')delete payload.method;
      if(!payload.tls)payload.serverName='';
      if(!['trojan','vmess','vless'].includes(type)){payload.wsPath='';payload.wsHost='';payload.transport=null;}
      else if(payload.wsPath||payload.wsHost){
        const oldTransport=editingNode?.transport?.type==='ws'?editingNode.transport:{};
        const headers={...(oldTransport.headers||{})};
        if(payload.wsHost)headers.Host=payload.wsHost;else delete headers.Host;
        payload.transport={...oldTransport,type:'ws',path:payload.wsPath||'/',headers};
      }else if(editingNode?.transport?.type==='ws')payload.transport=null;
      await change('node:save',payload);$('nodeDialog').close();editingNode=null;toast('线路已保存');
    });
  });
  $('subscriptionForm').addEventListener('submit',event=>{
    event.preventDefault();
    perform('subscription-import',$('importSubscriptionButton'),'正在导入…',async()=>{
      if(hasActiveConnection())throw new Error('请先断开连接，再导入订阅。');
      const name=$('subscriptionName').value.trim(),url=$('subscriptionUrl').value.trim(),text=$('subscriptionText').value.trim();
      if(!name)throw new Error('请为订阅填写名称。');
      if(!url&&!text)throw new Error('请填写订阅链接，或粘贴配置内容。');
      if(url){let parsed;try{parsed=new URL(url);}catch{throw new Error('订阅链接格式无效。');}if(parsed.protocol!=='https:')throw new Error('订阅链接必须以 https:// 开头。');}
      const next=await change('subscription:import',{name,url:url||undefined,text});
      const added=next.subscriptions.at(-1);
      $('subscriptionForm').reset();toast(`已导入 ${added.nodeCount} 条${added.skippedCount?`，${added.skippedCount} 条无法导入，原因见订阅列表`:'，可前往「线路」选择线路'}。`,added.skippedCount?'warn':'success');
    });
  });
  $('ruleForm').addEventListener('reset',()=>{$('ruleId').value='';$('saveRuleButton').textContent='添加规则';});
  $('ruleForm').addEventListener('submit',event=>{
    event.preventDefault();
    perform('rule-save',$('saveRuleButton'),'保存中…',async()=>{
      await change('rule:save',{id:$('ruleId').value||undefined,domain:$('ruleDomain').value,action:$('ruleAction').value});
      $('ruleForm').reset();$('ruleId').value='';toast('规则已保存，下次连接时生效');
    }).then(()=>{$('saveRuleButton').textContent=$('ruleId').value?'保存修改':'添加规则';});
  });
  $('settingsForm').addEventListener('input',()=>{settingsDirty=true;});
  $('settingsForm').addEventListener('change',()=>{settingsDirty=true;});
  $('settingsForm').addEventListener('submit',event=>{
    event.preventDefault();
    perform('settings-save',$('saveSettingsButton'),'保存中…',async()=>{
      const port=Number($('settingsPort').value);
      if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('本地代理端口必须是 1024 到 65535 之间的整数。');
      if(hasActiveConnection()&&port!==Number(state.settings.port))throw new Error('请先断开连接，再修改代理端口。');
      await change('settings:save',{port,theme:$('settingsTheme').value,claudePath:$('settingsClaudePath').value.trim()});
      settingsDirty=false;renderSettings();toast('本机设置已保存');
    });
  });
  if(api?.onEvent){
    api.onEvent(event=>{
      try{
        if(event?.type==='state' && event.state)acceptState(event.state);
        else if(event?.type==='log' && event.entry){state.logs.push(event.entry);state.logs=state.logs.slice(-500);renderLogs();}
      }catch(error){showError(error);}
    });
  }
  navigate('dashboard');
  applyControlStates();
  invoke('state:get').then(acceptState).catch(error=>{
    showError(error);
    setText('homeTitle','没能读取本机配置');setText('homeDescription','请重新打开软件。');
  });
})();
