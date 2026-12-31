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
  page.innerHTML = `<header class="models-heading"><h2>角色</h2><button class="btn primary" id="newPrompt">${uiIcon('Plus')}新建角色</button></header>
    ${uiScopes(list,'defPrompt','convPrompt',def,c?.promptId,'默认（不套用角色）')}
    <div class="models-bar">${uiTabs([['all','全部',list.length],['own','自定义',list.filter(p=>!p.builtin).length],['builtin','内置',list.filter(p=>p.builtin).length]],promptFilter)}${uiSearch('promptSearch','搜索名称、说明或正文',promptSearch)}</div>
    <div id="promptRows"></div>`;
  bindScopes('defPrompt','convPrompt','defaultPrompt','promptId',renderPrompts);
  const refresh = () => {
    const filtered = list.filter(p=>(promptFilter==='all'||!!p.builtin===(promptFilter==='builtin')) && [p.name,p.description,p.content].join(' ').toLowerCase().includes(promptSearch.trim().toLowerCase()));
    $('#promptRows').innerHTML = filtered.map((p,i)=>`<article class="prompt-entry${p.enabled?'':' off'}" data-prompt="${esc(p.id)}">
      <span class="model-symbol">${uiIcon(p.builtin?'BookOpen':'FileText',18)}</span><div class="entry-main"><div class="entry-title"><button data-action="edit">${esc(p.name)}</button>${p.builtin?'<span class="tag">内置</span>':''}${def===p.id?'<span class="ms-default">全局默认</span>':''}${c && (c.promptId||def)===p.id?'<span class="ms-current">当前会话</span>':''}</div>
      <div class="entry-desc">${esc(p.description||p.content.replace(/<wecom-public-identity>[\s\S]*?<\/wecom-public-identity>/g,'').trim().slice(0,160)||'未填写说明')}</div></div>
      <small>${p.content.length} 字</small><div class="entry-actions">${uiTool('copy','CopyPlus','复制为新提示词')}${uiTool('edit','Pencil','编辑提示词')}${uiSwitch('prOn'+i, p.name+'启用', p.enabled)}</div></article>`).join('') || uiEmpty('FileText',promptSearch?'没有匹配的提示词':'暂无提示词');
    // 行内开关：停用后保留配置，但不出现在顶部角色选择里
    $('#promptRows').querySelectorAll('.switch').forEach((sw, idx) => {
      sw.onclick = () => runUI(async () => {
        const target = filtered[idx];
        if (!target) return;
        const next = !target.enabled;
        await api('POST', `/api/prompts/${encodeURIComponent(target.id)}/toggle`, { enabled: next });
        toast(next ? '角色已启用' : '角色已停用，顶部选择里不再显示', 'ok');
        await loadState();
      }, sw);
    });
  };
  refresh();
  $('#newPrompt').onclick = () => promptEditor({ kind: 'role' });
  $('#promptSearch').oninput = e => { promptSearch = e.target.value; refresh(); };
  page.querySelectorAll('.section-tabs').forEach((bar) => { bar.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    promptFilter = b.dataset.tab; renderPrompts();
  }; });
  $('#promptRows').onclick = e => {
    const btn=e.target.closest('[data-action]'); if(!btn) return;
    const p=list.find(item=>item.id===btn.closest('article').dataset.prompt);
    promptEditor(btn.dataset.action==='copy'?{name:p.name+' 副本',content:p.content,description:p.description,kind:'role'}:p);
  };
}

function promptEditor(p = {}) {
  const dlg=document.createElement('dialog'); dlg.className='model-editor prompt-editor';
  const bound=p.id && S.state.conversations.filter(c=>c.promptId===p.id).length;
  const shared=p.id && S.state.defaults.prompt===p.id;
  const usage=[shared?'全局默认':'',bound?`${bound} 个会话单独指定`:''].filter(Boolean).join(' · ');
  dlg.setAttribute('aria-labelledby','promptEditorTitle');
  const noun = '角色';
  dlg.innerHTML=`<form><header><h2 id="promptEditorTitle">${p.id?'编辑':'新建'}${noun}</h2>${uiTool('close','X','关闭')}</header><div class="editor-body">
    ${usage?`<div class="scope-notice">${uiIcon('Globe2')}${esc(usage)}</div>`:''}
    <div class="field"><label for="prName">名称</label><input id="prName" class="input" required value="${esc(p.name)}" placeholder="${noun}名称（对话顶部会显示）"></div>
    <div class="field"><label for="prDesc">说明 <span>可选</span></label><input id="prDesc" class="input" value="${esc(p.description)}" placeholder="使用场景"></div>
    <div class="field prompt-text"><label class="editor-label" for="prContent">角色设定<span id="prCount"></span></label><textarea id="prContent" class="input" required placeholder="这个角色是谁、什么语气、怎么回复">${esc(p.content)}</textarea></div></div>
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
    const body={name:find('#prName').value.trim(),description:find('#prDesc').value.trim(),content:find('#prContent').value,kind:'role'};
    const error=find('.editor-error');
    try {
      if(remove && usage) throw new Error(`当前${noun}正在使用，请先更换全局或会话的${noun}。`);
      if(remove && !confirm(`删除${noun}「${p.name}」？`))return;
      if(!remove && (!body.name||!body.content.trim()))throw new Error('请填写名称和正文');
      busy=true; find('#prSave').disabled=true;
      const result=await api(remove?'DELETE':p.id?'PUT':'POST',p.id?`/api/prompts/${encodeURIComponent(p.id)}`:'/api/prompts',remove?undefined:body);
      if(remove && !result.ok)throw new Error('未能删除该提示词');
      if(!p.id){promptFilter='all';promptSearch='';}
      dlg.close(); await loadState();toast(remove?`${noun}已删除`:`${noun}已保存`,'ok');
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
  const platforms = st.platforms || [];
  const botTabs = platforms.map(p => [`p:${p.id}`, p.name]);
  const runtimeTabs = [['runtime', '运行设置'], ['logs', '运行日志']];
  if (![...botTabs, ...runtimeTabs].some(([key]) => key === settingsTab)) settingsTab = botTabs[0]?.[0] ?? 'runtime';
  page.innerHTML=`<header class="models-heading"><h2>连接与设置</h2><span class="scope-label">v${esc(st.version || '')}</span><span id="connectionState"></span></header>
    <div id="compatNotice" aria-live="polite"></div>
    <div class="settings-nav">
      ${botTabs.length ? `<nav aria-label="机器人设置">${uiTabs(botTabs, settingsTab)}</nav>` : ''}
      <nav aria-label="运行管理">${uiTabs(runtimeTabs, settingsTab)}</nav>
    </div>
    ${platforms.map((p) => platformPane(p)).join('')}
    <section class="settings-pane" data-panel="runtime">
      <div class="settings-block runtime-info"><div class="section-line"><h3>运行环境</h3><span id="compatState" class="tag"></span></div>
        <div class="runtime-versions"><span>DSH 版本 <strong id="hostVersion"></strong></span><span>插件版本 <strong>${esc(st.version || '未知')}</strong></span></div>
      </div>
      <div class="section-line settings-footer"><div><h3>默认自动回复</h3><p class="hint">平台里没有单独设置时，跟随这里。</p></div>${uiSwitch('swGlobal', '默认自动回复', st.autoReply)}</div>
      <form class="settings-block" id="generalForm">
        <div class="field"><label for="botName">默认机器人名称</label><input class="input" id="botName" maxlength="64" required value="${esc(st.botName)}"></div>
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
  page.querySelectorAll('[data-scan]').forEach((btn) => {
    btn.onclick = () => btn.dataset.scan === 'wecom' ? openWecomScan() : openPlatformScan(btn.dataset.scan);
  });
  const addForm = page.querySelector('form[data-wecom-add]');
  if (addForm) addForm.onsubmit = (e) => {
    e.preventDefault();
    const body = {};
    addForm.querySelectorAll('input[data-key]').forEach((input) => { if (input.value.trim()) body[input.dataset.key] = input.value.trim(); });
    if (!body.botId || !body.secret) return toast('需要 Bot ID 与 Secret', 'err');
    runUI(async () => {
      await api('POST', '/api/wecom/accounts', body);
      toast('机器人已保存并连接', 'ok');
      await loadState();
    }, addForm.querySelector('button[type=submit]'));
  };
  page.querySelectorAll('[data-account-reconnect]').forEach((btn) => {
    btn.onclick = () => runUI(async () => {
      await api('POST', `/api/wecom/accounts/${btn.dataset.accountReconnect}/reconnect`);
      toast('正在重连', 'ok');
      await loadState();
    }, btn);
  });
  page.querySelectorAll('[data-account-remove]').forEach((btn) => {
    btn.onclick = () => {
      if (!confirm('删除这个机器人？历史会话会保留，但不再收发消息。')) return;
      runUI(async () => {
        await api('DELETE', `/api/wecom/accounts/${btn.dataset.accountRemove}`);
        toast('已删除', 'ok');
        await loadState();
      }, btn);
    };
  });
  page.querySelectorAll('form[data-pf-settings]').forEach((form) => {
    form.querySelectorAll('[role="switch"]').forEach((sw) => {
      sw.onclick = () => {
        const on = !sw.classList.contains('on');
        sw.classList.toggle('on', on);
        sw.setAttribute('aria-checked', String(on));
      };
    });
    form.onsubmit = (e) => {
      e.preventDefault();
      const id = form.dataset.pfSettings;
      const body = {
        botName: form.querySelector('[data-set="botName"]').value,
        authorizationUsers: form.querySelector('[data-set="authorizationUsers"]').value,
        autoReply: !!form.querySelector(`#pfAuto-${id}`)?.classList.contains('on'),
        publicMode: !!form.querySelector(`#pfPublic-${id}`)?.classList.contains('on'),
      };
      runUI(async () => {
        await api('POST', `/api/platforms/${id}/settings`, body);
        toast('平台设置已保存', 'ok');
        await loadState();
      }, form.querySelector('button[type=submit]'));
    };
  });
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
  if ($('#wcMock')) $('#wcMock').onclick=e=>{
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


// ---------- 每个平台一块：授权 + 行为设置 ----------
function platformPane(p) {
  if (p.id === 'wecom') return wecomPane(p);
  const s = p.settings || {};
  const connected = p.status === 'connected';
  const tag = `<span class="tag ${connected ? 'green' : p.status === 'error' ? 'red' : ''}">${esc(p.text || p.status)}</span>`;
  const credentials = p.available ? `<form class="settings-block" data-platform="${p.id}" autocomplete="off">
      ${(p.fields || []).map((f) => `<div class="field"><label for="pf-${p.id}-${f.key}">${esc(f.label)}</label><input class="input" id="pf-${p.id}-${f.key}" data-key="${f.key}" spellcheck="false"${f.secret ? ' type="password" autocomplete="new-password"' : ''} placeholder="${connected ? '已配置，留空保留原值' : '未配置'}"></div>`).join('')}
      <div class="form-actions">
        <button class="btn primary" type="submit">${uiIcon('Plug')}保存并连接</button>
        ${p.qr ? `<button class="btn" type="button" data-scan="${p.id}">扫码接入</button>` : ''}
        <button class="btn" type="button" data-disconnect="${p.id}" ${connected ? '' : 'disabled'}>断开</button>
      </div>
    </form>`
    : `<p class="hint">${esc(p.note || '暂未支持')}</p>`;
  return `<section class="settings-pane" data-panel="p:${p.id}">
      <div class="connection-summary"><span class="model-symbol"><span class="pf" style="--pf:${p.color}"></span></span><div class="entry-main"><h3>${esc(p.name)}</h3><div class="hint">${esc(p.text || '')}</div></div>${tag}</div>
      ${credentials}
      <form class="settings-block" data-pf-settings="${p.id}">
        <div class="field"><label for="pf-${p.id}-name">机器人名称</label><input class="input" id="pf-${p.id}-name" data-set="botName" maxlength="64" value="${esc(s.botName || '')}" placeholder="群里 @ 机器人时使用的名字"></div>
        <div class="section-line settings-footer"><div><h3>自动回复</h3><p class="hint">关闭后该平台只记录消息，不自动回复。</p></div>${uiSwitch(`pfAuto-${p.id}`, '自动回复', s.autoReply, !p.available)}</div>
        <div class="field"><label for="pf-${p.id}-auth">使用者白名单</label><input class="input" id="pf-${p.id}-auth" data-set="authorizationUsers" value="${esc((s.authorizationUsers || []).join(' '))}" placeholder="用空格或逗号分隔"><div class="hint">默认拒绝：只有白名单内的人能对话；开启公开模式后所有人可对话，白名单仍用于审批及本机硬件查询。</div></div>
        <div class="section-line settings-footer"><div><h3>公开模式</h3><p class="hint">开启后允许白名单外的任何人触发机器人。</p></div>${uiSwitch(`pfPublic-${p.id}`, '公开模式', s.publicMode, !p.available)}</div>
        <div class="form-actions"><button class="btn primary" type="submit">${uiIcon('Save')}保存平台设置</button></div>
      </form>
      ${p.id === 'wecom' ? `<div class="section-line settings-footer"><div><h3>模拟模式</h3><p class="hint">模拟期间不收发真实企微消息。</p></div><button class="btn" id="wcMock"></button></div>` : ''}
    </section>`;
}


function wecomPane(p) {
  const s = p.settings || {};
  const accounts = p.accounts || [];
  const rows = accounts.map((a) => `<div class="account-row" data-account="${esc(a.id)}">
      <span class="pf" style="--pf:${p.color}"></span>
      <div class="account-main"><strong>${esc(a.name)}</strong><span class="hint">${esc(String(a.botId).length <= 14 ? a.botId : `${String(a.botId).slice(0, 6)}…${String(a.botId).slice(-4)}`)}</span></div>
      <span class="tag ${a.status === 'connected' ? 'green' : a.status === 'error' ? 'red' : ''}">${esc(a.statusText || a.status)}</span>
      <button class="btn sm" type="button" data-account-reconnect="${esc(a.id)}">重连</button>
      <button class="btn sm" type="button" data-account-remove="${esc(a.id)}">删除</button>
    </div>`).join('') || '<p class="hint">还没有接入机器人，用下面的表单或扫码添加。</p>';
  return `<section class="settings-pane" data-panel="p:wecom">
      <div class="connection-summary"><span class="model-symbol"><span class="pf" style="--pf:${p.color}"></span></span><div class="entry-main"><h3>企业微信机器人</h3><div class="hint">${esc(p.text || '')}</div></div><span class="tag">${accounts.length} 个</span></div>
      <div class="account-list">${rows}</div>
      <form class="settings-block" data-wecom-add autocomplete="off">
        <div class="field"><label for="wcName">机器人名称（可选）</label><input class="input" id="wcName" data-key="name" maxlength="64" placeholder="例如 客服号 / 通知号"></div>
        <div class="field"><label for="wcBot">Bot ID</label><input class="input" id="wcBot" data-key="botId" spellcheck="false"></div>
        <div class="field"><label for="wcSecret">Secret</label><input class="input" id="wcSecret" data-key="secret" type="password" autocomplete="new-password"></div>
        <div class="form-actions"><button class="btn primary" type="submit">${uiIcon('Plug')}保存并连接</button><button class="btn" type="button" data-scan="wecom">扫码添加</button></div>
      </form>
      <form class="settings-block" data-pf-settings="wecom">
        <div class="field"><label for="pf-wecom-name">机器人名称（群内 @ 用）</label><input class="input" id="pf-wecom-name" data-set="botName" maxlength="64" value="${esc(s.botName || '')}"></div>
        <div class="section-line settings-footer"><div><h3>自动回复</h3><p class="hint">关闭后该平台只记录消息，不自动回复。</p></div>${uiSwitch('pfAuto-wecom', '自动回复', s.autoReply)}</div>
        <div class="field"><label for="pf-wecom-auth">使用者白名单</label><input class="input" id="pf-wecom-auth" data-set="authorizationUsers" value="${esc((s.authorizationUsers || []).join(' '))}" placeholder="用空格或逗号分隔"><div class="hint">默认拒绝：只有白名单内的人能对话；开启公开模式后所有人可对话，白名单仍用于审批及本机硬件查询。</div></div>
        <div class="section-line settings-footer"><div><h3>公开模式</h3><p class="hint">开启后允许白名单外的任何人触发机器人；只建议在受控群聊里临时使用。</p></div>${uiSwitch('pfPublic-wecom', '公开模式', s.publicMode)}</div>
        <div class="form-actions"><button class="btn primary" type="submit">${uiIcon('Save')}保存平台设置</button></div>
      </form>
      <div class="section-line settings-footer"><div><h3>模拟模式</h3><p class="hint">模拟期间不收发真实企微消息。</p></div><button class="btn" id="wcMock"></button></div>
    </section>`;
}

function updateConnectionState() {
  if (S.view !== 'settings') return;
  const { wecom: w, autoReply, engine } = S.state;
  const report = S.state.compat;
  const notice = $('#compatNotice');
  if (notice) {
    const [label, color] = ({ ok: ['接口正常','green'], warning: ['部分功能受限','amber'], error: ['核心功能异常','red'] })[report?.level] || ['未检测',''];
    $('#hostVersion').textContent = report ? report.version || '未知' : w.mock ? '模拟模式' : '独立运行';
    $('#compatState').className = `tag ${color}`;
    $('#compatState').textContent = `兼容性检测 · ${label}`;
    notice.innerHTML = report?.warning ? `<div class="compat-banner ${color}">${uiIcon('AlertCircle',16)}<div>
      <strong>DSH ${esc(label)}</strong>
      ${(report.issues || []).map(i => `<p class="hint">${esc(i.feature)}：${esc(i.key)} 不可用</p>`).join('')}
      <p class="hint">详情请查看「运行日志」。</p></div></div>` : '';
  }
  const status = $('#connectionState');
  if (status) {
    status.className = 'tag ' + (w.mock ? 'amber' : w.status === 'connected' ? 'green' : w.status === 'error' ? 'red' : '');
    status.textContent = w.mock ? '模拟模式' : ({ connected: '企微已连接', connecting: '连接中', error: '连接失败', disconnected: '未连接' })[w.status] || w.text;
  }
  const mock = $('#wcMock');
  if (mock) {
    mock.textContent = w.mock ? (w.configured ? '恢复企微连接' : '模拟模式中') : '切换为模拟模式';
    mock.disabled = w.mock && !w.configured;
  }
  const sw = $('#swGlobal');
  if (sw) { sw.classList.toggle('on', autoReply); sw.setAttribute('aria-checked', String(autoReply)); }
  const engineState = $('#engineState');
  if (engineState) engineState.textContent = engine.dsh.available ? `已连接 · ${engine.dsh.sessions ?? 0} 个会话 · ${engine.dsh.pendingApprovals ?? 0} 项待审批` : '未连接';
}

function renderLogs(force=false) {
  if(S.view!=='settings'||settingsTab!=='logs')return;
  const box=$('#logbox'),follow=force||box.scrollHeight-box.clientHeight-box.scrollTop<32;
  const logs=(pausedLogs||S.logs).filter(l=>(logLevel==='all'||l.level===logLevel)&&String(l.text).toLowerCase().includes(logSearch.trim().toLowerCase()));
  $('#pauseLog').innerHTML=pausedLogs?`${uiIcon('Play',14)}继续`:`${uiIcon('Pause',14)}暂停`;
  box.innerHTML=logs.map(l=>`<div><time>${fmtTime(l.t)}</time><span class="lv ${esc(l.level)}">${esc(l.level)}</span><span>${esc(l.text)}</span></div>`).join('')||uiEmpty('ScrollText','暂无匹配日志');
  if(follow)box.scrollTop=box.scrollHeight;
}

// ---------- 扫码接入（企业微信 / 飞书 / 钉钉共用） ----------
let scanTimer = null, scanPlatform = '';

function closeScan() {
  clearInterval(scanTimer);
  scanTimer = null;
  closeModal();
}

function openWecomScan() { openScan('wecom'); }
function openPlatformScan(platform) { openScan(platform); }

function openScan(platform) {
  scanPlatform = platform;
  const info = (S.state.platforms || []).find((x) => x.id === platform) || {};
  const name = info.name || '机器人';
  const overwrite = info.configured
    ? '<p class="hint">当前已接入，扫码成功后会替换现有凭据。</p>'
    : '';
  openModal(`<div class="mh"><h3>扫码接入${esc(name)}机器人</h3><button class="btn sm" id="qrClose" type="button">关闭</button></div>
    <div class="mb qr-body">
      <div class="qr-frame"><img id="qrImg" alt="${esc(name)}扫码授权二维码" width="196" height="196" hidden><p id="qrWait" class="hint">正在生成二维码…</p></div>
      <div class="qr-copy">
        <p>用${esc(name)} App 扫一扫，在手机上确认创建机器人。</p>
        <p class="hint">凭据由平台自动下发，成功后自动保存并连接，不需要手动复制。</p>
        ${overwrite}
        <p class="hint" id="qrState" role="status"></p>
        <div class="form-actions"><button class="btn" id="qrRefresh" type="button">刷新二维码</button></div>
      </div>
    </div>`);
  $('#qrClose').onclick = closeScan;
  $('#qrRefresh').onclick = () => { clearInterval(scanTimer); scanTimer = null; loadScan(); };
  document.querySelector('.modal-bg')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeScan();
  });
  loadScan();
}

async function loadScan() {
  const img = $('#qrImg'), wait = $('#qrWait'), state = $('#qrState');
  if (!img) return;
  img.hidden = true; wait.hidden = false; wait.textContent = '正在生成二维码…'; state.textContent = '';
  let started;
  try {
    started = await api('POST', scanPlatform === 'wecom' ? '/api/wecom/qr' : `/api/platforms/${scanPlatform}/qr`);
  } catch (e) {
    if ($('#qrWait')) { wait.textContent = '生成失败'; state.textContent = e.message; }
    return;
  }
  if (!$('#qrImg')) return;
  img.src = started.qr;
  img.hidden = false; wait.hidden = true;
  const minutes = Math.max(1, Math.round((started.expiresAt - Date.now()) / 60_000));
  state.textContent = `二维码 ${minutes} 分钟内有效，等待扫码`;
  clearInterval(scanTimer);
  scanTimer = setInterval(() => pollScan(started.id), 2500);
}

async function pollScan(id) {
  if (!$('#qrState')) { clearInterval(scanTimer); scanTimer = null; return; }
  const path = scanPlatform === 'wecom' ? `/api/wecom/qr/${id}` : `/api/platforms/${scanPlatform}/qr/${id}`;
  let result;
  try { result = await api('GET', path); }
  catch { return; }
  if (!$('#qrState')) return;
  if (result.status === 'success') {
    clearInterval(scanTimer); scanTimer = null;
    const info = (S.state.platforms || []).find((x) => x.id === scanPlatform) || {};
    closeModal();
    toast(`已接入 ${result.name || info.name || ''} 机器人`, 'ok');
    await loadState();
    return;
  }
  if (result.status === 'expired' || result.status === 'failed') {
    clearInterval(scanTimer); scanTimer = null;
    $('#qrImg').hidden = true;
    $('#qrWait').hidden = false;
    $('#qrWait').textContent = result.status === 'expired' ? '二维码已过期' : '授权未通过';
    $('#qrState').textContent = result.message || '请点「刷新二维码」重试';
    return;
  }
  $('#qrState').textContent = result.message || '等待扫码确认…';
}
