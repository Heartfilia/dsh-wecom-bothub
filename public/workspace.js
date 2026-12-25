const { icon: uiIcon, tool: uiTool } = modelUI;
async function runUI(task, button) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { await task(); }
  catch (e) { toast(e.message, 'err'); }
  finally { if (button) button.disabled = false; }
}

function initWorkspaceNav() {
  const icons = {chat:'MessagesSquare',skills:'Sparkles',approvals:'ShieldCheck',prompts:'FileText',models:'Layers',settings:'Settings'};
  for (const btn of document.querySelectorAll('#hubMenu [data-view]')) {
    btn.insertAdjacentHTML('afterbegin', uiIcon(icons[btn.dataset.view],17));
    if (btn.dataset.view === 'chat') continue;
    const tab = btn.cloneNode(true);
    tab.querySelector('.dot')?.removeAttribute('id');
    $('#workspaceNav').append(tab);
  }
  $('#hubMenu summary').innerHTML = uiIcon('MoreHorizontal',19);
  $('#refreshBtn').innerHTML = uiIcon('RefreshCw');
  $('.back-chat').insertAdjacentHTML('afterbegin', uiIcon('ArrowLeft'));
  $('#manageMenuBtn').innerHTML = uiIcon('LayoutGrid',18);
  $('.convsearch').insertAdjacentHTML('afterbegin',uiIcon('Search',15));
  $('#convFilters').onclick = e => {
    const filter = e.target.closest('button'); if (!filter) return;
    S.convFilter = filter.dataset.kind;
    for (const btn of document.querySelectorAll('#convFilters button')) btn.setAttribute('aria-pressed',btn === filter);
    renderConvList();
  };
}

function uiTabs(items, value) {
  return `<div class="section-tabs">${items.map(([key,label,count]) => `<button data-tab="${esc(key)}" aria-pressed="${key === value}">${esc(label)}${count == null ? '' : `<small>${count}</small>`}</button>`).join('')}</div>`;
}

function uiSearch(id, label, value) {
  return `<label class="model-search">${uiIcon('Search')}<input type="search" id="${id}" placeholder="${label}" aria-label="${label}" value="${esc(value)}"></label>`;
}

function uiSwitch(id, label, checked, disabled = false) {
  return `<button class="switch ${checked ? 'on' : ''}" id="${id}" role="switch" aria-checked="${!!checked}" aria-label="${esc(label)}" ${disabled ? 'disabled' : ''}></button>`;
}

function uiEmpty(icon, text) {
  return `<div class="work-empty">${uiIcon(icon,22)}<span>${esc(text)}</span></div>`;
}

function uiScopes(items, globalId, localId, value, localValue, fallback) {
  const conv = currentConv();
  const current = items.find(i=>i.id===value)?.name || fallback;
  function select(id, selected, empty) {
    return `<div class="model-select"><select id="${id}">${empty ? `<option value="">${esc(empty)}</option>` : ''}${items.map(item=>`<option value="${esc(item.id)}" ${selected===item.id?'selected':''}>${esc(item.name)}</option>`).join('')}</select>${uiIcon('ChevronDown')}</div>`;
  }
  return `<div class="model-scopes"><div><label for="${globalId}">${uiIcon('Globe2')}全局默认</label>${select(globalId,value,fallback)}</div>
    <div><label for="${localId}">${uiIcon('MessageSquare')}当前会话<span>${esc(conv ? convName(conv) : '')}</span>${conv ? `<small>${localValue?'单独指定':'跟随全局'}</small>`:''}</label>
    ${conv ? select(localId,localValue,`跟随全局 · ${current}`) : '<div class="model-empty-conv">未选择会话</div>'}</div></div>`;
}

function bindScopes(globalId, localId, setting, convField, render) {
  const c = currentConv();
  for (const [id,global] of [[globalId,true],[localId,false]]) {
    const select = document.getElementById(id); if (!select) continue;
    select.onchange = () => runUI(async()=>{
      const value = select.value;
      try {
        if (global) {
          await api('POST','/api/settings',{[setting]:value});
          S.state.defaults[convField==='promptId'?'prompt':'permission'] = value;
        } else {
          const res = await api('POST',`/api/conversations/${encodeURIComponent(c.id)}/settings`,{[convField]:value});
          const target = S.state.conversations.find(x=>x.id===c.id);
          if (target) Object.assign(target,res.conversation);
        }
        toast(global ? '全局默认已更新' : value ? '当前会话已更新' : '已恢复跟随全局','ok');
      } finally { render(); }
    },select);
  }
}

let promptFilter = 'all', promptSearch = '';
function renderPrompts() {
  if (S.view !== 'prompts') return;
  const page = $('#promptsPage'), list = S.state.prompts, c = currentConv(), def = S.state.defaults.prompt;
  page.innerHTML = `<header class="models-heading"><h2>提示词</h2><button class="btn primary" id="newPrompt">${uiIcon('Plus')}新建提示词</button></header>
    ${uiScopes(list,'defPrompt','convPrompt',def,c?.promptId,'不使用全局提示词')}
    <div class="models-bar">${uiTabs([['all','全部',list.length],['own','自定义',list.filter(p=>!p.builtin).length],['builtin','内置',list.filter(p=>p.builtin).length]],promptFilter)}${uiSearch('promptSearch','搜索名称、说明或正文',promptSearch)}</div>
    <div id="promptRows"></div>`;
  bindScopes('defPrompt','convPrompt','defaultPrompt','promptId',renderPrompts);
  const refresh = () => {
    const filtered = list.filter(p=>(promptFilter==='all'||!!p.builtin===(promptFilter==='builtin')) && [p.name,p.description,p.content].join(' ').toLowerCase().includes(promptSearch.trim().toLowerCase()));
    $('#promptRows').innerHTML = filtered.map(p=>`<article class="prompt-entry" data-prompt="${esc(p.id)}">
      <span class="model-symbol">${uiIcon(p.builtin?'BookOpen':'FileText',18)}</span><div class="entry-main"><div class="entry-title"><button data-action="edit">${esc(p.name)}</button>${p.builtin?'<span class="tag">内置</span>':''}${def===p.id?'<span class="ms-default">全局默认</span>':''}${c && (c.promptId||def)===p.id?'<span class="ms-current">当前会话</span>':''}</div>
      <div class="entry-desc">${esc(p.description||p.content.replace(/<wecom-public-identity>[\s\S]*?<\/wecom-public-identity>/g,'').trim().slice(0,160)||'未填写说明')}</div></div>
      <small>${p.content.length} 字</small><div class="entry-actions">${uiTool('copy','CopyPlus','复制为新提示词')}${uiTool('edit','Pencil','编辑提示词')}</div></article>`).join('') || uiEmpty('FileText',promptSearch?'没有匹配的提示词':'暂无提示词');
  };
  refresh();
  $('#newPrompt').onclick = () => promptEditor();
  $('#promptSearch').oninput = e => { promptSearch = e.target.value; refresh(); };
  $('.section-tabs',page).onclick = e => { const b=e.target.closest('button'); if(b){promptFilter=b.dataset.tab;renderPrompts();} };
  $('#promptRows').onclick = e => {
    const btn=e.target.closest('[data-action]'); if(!btn) return;
    const p=list.find(item=>item.id===btn.closest('article').dataset.prompt);
    promptEditor(btn.dataset.action==='copy'?{name:p.name+' 副本',content:p.content,description:p.description}:p);
  };
}

function promptEditor(p = {}) {
  const dlg=document.createElement('dialog'); dlg.className='model-editor prompt-editor';
  const bound=p.id && S.state.conversations.filter(c=>c.promptId===p.id).length;
  const shared=p.id && S.state.defaults.prompt===p.id;
  const usage=[shared?'全局默认':'',bound?`${bound} 个会话单独指定`:''].filter(Boolean).join(' · ');
  dlg.setAttribute('aria-labelledby','promptEditorTitle');
  dlg.innerHTML=`<form><header><h2 id="promptEditorTitle">${p.id?'编辑':'新建'}提示词</h2>${uiTool('close','X','关闭')}</header><div class="editor-body">
    ${usage?`<div class="scope-notice">${uiIcon('Globe2')}${esc(usage)}</div>`:''}
    <div class="field"><label for="prName">名称</label><input id="prName" class="input" required value="${esc(p.name)}" placeholder="提示词名称"></div>
    <div class="field"><label for="prDesc">说明 <span>可选</span></label><input id="prDesc" class="input" value="${esc(p.description)}" placeholder="使用场景"></div>
    <div class="field prompt-text"><label class="editor-label" for="prContent">正文<span id="prCount"></span></label><textarea id="prContent" class="input" required placeholder="角色、语气与回复要求">${esc(p.content)}</textarea></div></div>
    <div class="editor-error" role="alert" hidden></div><footer>${p.id&&!p.builtin?uiTool('delete','Trash2','删除提示词'):''}<div class="editor-spacer"></div><button type="button" class="btn ghost" data-action="cancel">取消</button><button class="btn primary" id="prSave">保存</button></footer></form>`;
  document.body.append(dlg);
  const find = sel=>$(sel,dlg), form=find('form'); let dirty=false, busy=false;
  const count=()=>{find('#prCount').textContent=`${find('#prContent').value.length} 字`;};count();
  form.oninput=()=>{dirty=true; count();};
  const close=()=>{if(!busy&&(!dirty||confirm('放弃未保存的提示词修改？')))dlg.close();};
  dlg.oncancel=e=>{e.preventDefault();close();}; dlg.onclose=()=>dlg.remove();
  find('[data-action="cancel"]').onclick=find('[data-action="close"]').onclick=close;
  const save=async remove=>{
    if(busy) return;
    const body={name:find('#prName').value.trim(),description:find('#prDesc').value.trim(),content:find('#prContent').value};
    const error=find('.editor-error');
    try {
      if(remove && usage) throw new Error('当前提示词正在使用，请先更换全局或会话提示词。');
      if(remove && !confirm(`删除提示词「${p.name}」？`))return;
      if(!remove && (!body.name||!body.content.trim()))throw new Error('请填写名称和正文');
      busy=true; find('#prSave').disabled=true;
      const result=await api(remove?'DELETE':p.id?'PUT':'POST',p.id?`/api/prompts/${encodeURIComponent(p.id)}`:'/api/prompts',remove?undefined:body);
      if(remove && !result.ok)throw new Error('未能删除该提示词');
      if(!p.id){promptFilter='all';promptSearch='';}
      dlg.close(); await loadState();toast(remove?'提示词已删除':'提示词已保存','ok');
    } catch(e){if(dlg.open){error.hidden=false;error.textContent=e.message;}else toast(e.message,'err');}
    finally {busy=false;find('#prSave').disabled=false;}
  };
  form.onsubmit=e=>{e.preventDefault();save(false);};
  if(find('[data-action="delete"]'))find('[data-action="delete"]').onclick=()=>save(true);
  dlg.showModal();find('#prName').focus();
}

let settingsTab='connection', logLevel='all', logSearch='', pausedLogs=null;
function renderSettings() {
  if(S.view!=='settings')return;
  const page=$('#settingsPage'), st=S.state;
  page.innerHTML=`<header class="models-heading"><h2>连接与设置</h2><span id="connectionState"></span></header>
    ${uiTabs([['connection','企微连接'],['runtime','运行设置'],['logs','运行日志']],settingsTab)}
    <section class="settings-pane" data-panel="connection">
      <div class="connection-summary"><span class="model-symbol">${uiIcon('Radio',20)}</span><div class="entry-main"><h3>企业微信机器人</h3><div class="hint" id="wcStatus"></div></div><button class="btn" id="wcReconnect">${uiIcon('RefreshCw')}重新连接</button></div>
      <form id="wcForm" class="settings-block" autocomplete="off">
        <div class="field"><label for="wcBot">Bot ID</label><input class="input" id="wcBot" spellcheck="false"></div>
        <div class="field"><label for="wcSecret">Secret</label><input class="input" id="wcSecret" type="password" autocomplete="new-password"></div>
        <div class="form-actions"><button class="btn primary" id="wcSave">${uiIcon('Plug')}保存并连接</button><button class="btn" id="wcScan" type="button">扫码接入</button></div>
      </form>
      <div class="section-line settings-footer"><div><h3>模拟模式</h3><p class="hint">模拟期间不收发真实企微消息。</p></div><button class="btn" id="wcMock"></button></div>
      ${platformCards(st)}
    </section>
    <section class="settings-pane" data-panel="runtime">
      <div class="section-line settings-footer"><div><h3>自动回复总开关</h3><p class="hint">关闭后所有会话转为人工回复。</p></div>${uiSwitch('swGlobal','自动回复总开关',st.autoReply)}</div>
      <form class="settings-block" id="generalForm">
        <div class="field"><label for="botName">企微群聊中的机器人名称</label><input class="input" id="botName" maxlength="64" required value="${esc(st.botName)}"></div>
        <div class="field"><label for="inCwd">DSH Agent 工作目录</label><input class="input" id="inCwd" value="${esc(st.defaults.dshCwd)}" placeholder="默认工作区"></div>
        <div class="field"><label for="inPerm">默认权限档位</label><select class="select" id="inPerm">${st.permissionCatalog.options.filter(o=>['read-only','workspace-write'].includes(o.value)).map(o=>`<option value="${esc(o.value)}" ${o.value===st.defaults.permission?'selected':''}>${esc(o.name)}</option>`).join('')||'<option value="">未连接 DSH</option>'}</select></div>
        <div class="form-actions"><button class="btn primary" id="btnSaveGeneral">${uiIcon('Save')}保存设置</button></div>
      </form>
      <div class="section-line settings-footer"><h3>DSH Agent</h3><span class="hint" id="engineState"></span></div>
    </section>
    <section class="settings-pane" data-panel="logs">
      <div class="log-tools">${uiSearch('logSearch','搜索日志',logSearch)}<select class="select compact-select" id="logLevel" aria-label="日志级别">${Object.entries({all:'全部级别',info:'信息',warn:'警告',error:'错误'}).map(([k,v])=>`<option value="${k}" ${k===logLevel?'selected':''}>${v}</option>`).join('')}</select>
        <button class="btn sm" id="pauseLog"></button></div><div class="logbox" id="logbox" tabindex="0" aria-label="运行日志"></div>
    </section>`;
  function select(key) {
    settingsTab=key;
    page.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.tab===key));
    page.querySelectorAll('[data-panel]').forEach(p=>p.hidden=p.dataset.panel!==key);
    if(key==='logs')renderLogs(true);
  }
  page.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>select(b.dataset.tab));
  select(settingsTab);updateConnectionState();
  $('#wcForm').onsubmit=e=>{
    e.preventDefault();
    const botId=$('#wcBot').value.trim(),secret=$('#wcSecret').value.trim();
    if(!botId&&!secret)return toast('请填写要更新的连接信息','err');
    if(!st.wecom.configured && (!botId||!secret))return toast('首次连接需要 Bot ID 和 Secret','err');
    runUI(async()=>{
      await api('POST','/api/wecom',{...(botId?{botId}:{}),...(secret?{secret}:{})});
      $('#wcForm').reset();toast('已保存，正在连接','ok');
    },$('#wcSave'));
  };
  $('#wcScan').onclick=()=>openWecomScan();
  const reconnect=btn=>runUI(async()=>{await api('POST','/api/wecom/reconnect');toast('正在恢复企微连接','ok');},btn);
  page.querySelectorAll('form[data-platform]').forEach(form => {
    form.onsubmit = e => {
      e.preventDefault();
      const id = form.dataset.platform, body = {};
      form.querySelectorAll('input[data-key]').forEach(input => { if (input.value.trim()) body[input.dataset.key] = input.value.trim(); });
      runUI(async () => {
        const r = await api('POST', `/api/platforms/${id}`, body);
        toast(r.platform?.status === 'connected' ? `${r.platform.name} 已连接` : `${r.platform?.name || id}：${r.platform?.text || '已保存'}`, r.platform?.status === 'error' ? 'err' : 'ok');
        await loadState();
      }, form.querySelector('button[type=submit]'));
    };
  });
  page.querySelectorAll('[data-disconnect]').forEach(btn => {
    btn.onclick = () => runUI(async () => {
      await api('POST', `/api/platforms/${btn.dataset.disconnect}/disconnect`);
      toast('已断开', 'ok');
      await loadState();
    }, btn);
  });

  $('#wcReconnect').onclick=e=>reconnect(e.currentTarget);
  $('#wcMock').onclick=e=>{
    if(st.wecom.mock)return reconnect(e.currentTarget);
    if(st.wecom.status==='connected'&&!confirm('切换到模拟模式会断开当前企微连接，确定切换？'))return;
    runUI(async()=>{
      const {conversation}=await api('POST','/api/wecom/mock');
      await loadState();
      await selectConv(conversation.id);
      toast('已进入模拟会话','ok');
    },e.currentTarget);
  };
  $('#swGlobal').onclick=e=>runUI(async()=>{
    const r=await api('POST','/api/settings',{autoReply:!st.autoReply});
    st.autoReply=r.status.autoReply;renderConvList();updateConnectionState();toast(st.autoReply?'已开启自动回复':'已切换为全局人工回复','ok');
  },e.currentTarget);
  $('#generalForm').onsubmit=e=>{
    e.preventDefault();
    const dshCwd=$('#inCwd').value.trim(),defaultPermission=$('#inPerm').value;
    runUI(async()=>{
      const result=await api('POST','/api/settings',{botName:$('#botName').value,dshCwd,...(defaultPermission?{defaultPermission}:{})});
      st.botName=$('#botName').value=result.status.botName;
      st.defaults.dshCwd=dshCwd;if(defaultPermission)st.defaults.permission=defaultPermission;
      toast('运行设置已保存','ok');
    },$('#btnSaveGeneral'));
  };
  $('#logSearch').oninput=e=>{logSearch=e.target.value;renderLogs(true);};
  $('#logLevel').onchange=e=>{logLevel=e.target.value;renderLogs(true);};
  $('#pauseLog').onclick=()=>{pausedLogs=pausedLogs?null:[...S.logs];renderLogs(!pausedLogs);};
}


// ---------- 多平台授权卡片（企业微信之外） ----------
function platformCards(st) {
  return (st.platforms || []).filter((p) => p.id !== 'wecom').map((p) => {
    const connected = p.status === 'connected';
    const tag = `<span class="tag ${connected ? 'green' : p.status === 'error' ? 'red' : ''}">${esc(p.text || p.status)}</span>`;
    if (!p.available) {
      return `<div class="settings-block platform-card disabled" data-platform="${p.id}">
        <div class="pc-head"><span class="pf" style="--pf:${p.color}"></span><h3>${esc(p.name)}</h3>${tag}</div>
        <p class="hint">${esc(p.note || '暂未支持')}</p></div>`;
    }
    const fields = (p.fields || []).map((f) => `<div class="field"><label for="pf-${p.id}-${f.key}">${esc(f.label)}</label>
      <input class="input" id="pf-${p.id}-${f.key}" data-key="${f.key}" spellcheck="false"${f.secret ? ' type="password" autocomplete="new-password"' : ''} placeholder="${connected ? '已配置，留空保留原值' : ''}"></div>`).join('');
    return `<form class="settings-block platform-card" data-platform="${p.id}" autocomplete="off">
      <div class="pc-head"><span class="pf" style="--pf:${p.color}"></span><h3>${esc(p.name)}</h3>${tag}</div>
      ${fields}
      <div class="form-actions"><button class="btn primary" type="submit">${connected ? '重新连接' : '保存并连接'}</button><button class="btn" type="button" data-disconnect="${p.id}" ${connected ? '' : 'disabled'}>断开</button></div>
    </form>`;
  }).join('');
}

function updateConnectionState() {
  if(S.view!=='settings'||!$('#wcStatus'))return;
  const {wecom:w,autoReply,engine}=S.state, status=$('#connectionState');
  status.className='tag '+(w.mock?'amber':w.status==='connected'?'green':w.status==='error'?'red':'');
  status.textContent=w.mock?'模拟模式':({connected:'企微已连接',connecting:'连接中',error:'连接失败',disconnected:'未连接'})[w.status]||w.text;
  $('#wcStatus').textContent=w.text;
  $('#wcReconnect').disabled=!w.configured||w.status==='connecting';
  for(const field of [$('#wcBot'),$('#wcSecret')])field.placeholder=w.configured?'已配置，留空保留原值':'未配置';
  $('#wcMock').textContent=w.mock?(w.configured?'恢复企微连接':'模拟模式中'):'切换为模拟模式';
  $('#wcMock').disabled=w.mock&&!w.configured;
  $('#swGlobal').classList.toggle('on',autoReply);$('#swGlobal').setAttribute('aria-checked',String(autoReply));
  $('#engineState').textContent=engine.dsh.available?`已连接 · ${engine.dsh.sessions??0} 个会话 · ${engine.dsh.pendingApprovals??0} 项待审批`:'未连接';
}

function renderLogs(force=false) {
  if(S.view!=='settings'||settingsTab!=='logs')return;
  const box=$('#logbox'),follow=force||box.scrollHeight-box.clientHeight-box.scrollTop<32;
  const logs=(pausedLogs||S.logs).filter(l=>(logLevel==='all'||l.level===logLevel)&&String(l.text).toLowerCase().includes(logSearch.trim().toLowerCase()));
  $('#pauseLog').innerHTML=pausedLogs?`${uiIcon('Play',14)}继续`:`${uiIcon('Pause',14)}暂停`;
  box.innerHTML=logs.map(l=>`<div><time>${fmtTime(l.t)}</time><span class="lv ${esc(l.level)}">${esc(l.level)}</span><span>${esc(l.text)}</span></div>`).join('')||uiEmpty('ScrollText','暂无匹配日志');
  if(follow)box.scrollTop=box.scrollHeight;
}

// ---------- 扫码接入企业微信机器人 ----------
// 二维码由服务端向 work.weixin.qq.com 申请，用企业微信 App 扫码后在手机上确认；
// 成功后服务端直接保存 Bot ID / Secret 并连接，前端只负责轮询状态。
let qrPollTimer = null;

function closeWecomScan() {
  clearInterval(qrPollTimer);
  qrPollTimer = null;
  closeModal();
}

function openWecomScan() {
  const overwrite = S.state?.wecom?.configured
    ? '<p class="hint">当前已接入机器人，扫码成功后会替换现有的 Bot ID 与 Secret。</p>'
    : '';
  openModal(`<div class="mh"><h3>扫码接入企业微信机器人</h3><button class="btn sm" id="qrClose" type="button">关闭</button></div>
    <div class="mb qr-body">
      <div class="qr-frame"><img id="qrImg" alt="企业微信扫码授权二维码" width="196" height="196" hidden><p id="qrWait" class="hint">正在生成二维码…</p></div>
      <div class="qr-copy">
        <p>用<b>企业微信 App</b> 扫一扫，在手机上确认创建智能机器人。</p>
        <p class="hint">Bot ID 与 Secret 由企业微信自动下发，成功后自动保存并连接，不需要手动复制。</p>
        ${overwrite}
        <p class="hint" id="qrState" role="status"></p>
        <div class="form-actions"><button class="btn" id="qrRefresh" type="button">刷新二维码</button></div>
      </div>
    </div>`);
  $('#qrClose').onclick = closeWecomScan;
  $('#qrRefresh').onclick = () => { clearInterval(qrPollTimer); qrPollTimer = null; loadWecomScan(); };
  // 点遮罩关闭时同样要停掉轮询（openModal 的内联处理只清空 DOM）
  document.querySelector('.modal-bg')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeWecomScan();
  });
  loadWecomScan();
}

async function loadWecomScan() {
  const img = $('#qrImg'), wait = $('#qrWait'), state = $('#qrState');
  if (!img) return;
  img.hidden = true; wait.hidden = false; wait.textContent = '正在生成二维码…'; state.textContent = '';
  let started;
  try { started = await api('POST', '/api/wecom/qr'); }
  catch (e) {
    if ($('#qrWait')) { wait.textContent = '生成失败'; state.textContent = e.message; }
    return;
  }
  if (!$('#qrImg')) return; // 等待期间面板被关掉
  img.src = started.qr;
  img.hidden = false; wait.hidden = true;
  const minutes = Math.max(1, Math.round((started.expiresAt - Date.now()) / 60_000));
  state.textContent = `二维码 ${minutes} 分钟内有效，等待扫码`;
  clearInterval(qrPollTimer);
  qrPollTimer = setInterval(() => pollWecomScan(started.id), 2500);
}

async function pollWecomScan(id) {
  if (!$('#qrState')) { clearInterval(qrPollTimer); qrPollTimer = null; return; }
  let result;
  try { result = await api('GET', `/api/wecom/qr/${id}`); }
  catch { return; } // 瞬时网络错误不打断轮询
  if (!$('#qrState')) return;
  if (result.status === 'success') {
    clearInterval(qrPollTimer); qrPollTimer = null;
    closeModal();
    toast(result.botId ? `已接入机器人 ${result.botId}` : '已接入企业微信机器人', 'ok');
    await loadState();
    return;
  }
  if (result.status === 'expired' || result.status === 'failed') {
    clearInterval(qrPollTimer); qrPollTimer = null;
    $('#qrImg').hidden = true;
    $('#qrWait').hidden = false;
    $('#qrWait').textContent = result.status === 'expired' ? '二维码已过期' : '授权未通过';
    $('#qrState').textContent = result.message || '请点「刷新二维码」重试';
    return;
  }
  $('#qrState').textContent = result.message || '等待扫码确认…';
}
