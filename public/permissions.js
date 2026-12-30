let approvalTab = 'inbox', ruleDraft = null, userDrafts = {}, historyFilter = 'all';
const approvalStatus = { 'allowed-once':'已批准', rejected:'已拒绝', cancelled:'已取消', timeout:'已超时', pending:'待处理' };
function approvalOutcome(a) {
  return a.decidedBy === 'timeout' ? 'timeout' : a.status;
}

function updatePermission(convId, current) {
  if (!S.state) return;
  const permissions = S.state.permissions ||= [];
  const entry = permissions.find(p => p.convId === convId);
  if (entry) entry.current = current;
  else permissions.push({ convId, current });
}

function permissionHint(c) {
  if (!S.state.engine.dsh?.available) return 'DSH 未连接';
  const effective = S.state.permissions?.find(p => p.convId === c.id)?.current;
  if (effective === 'tools-disabled') return '未能应用权限，工具已暂停';
  const target = c.permission || S.state.defaults.permission || 'read-only';
  const name = value => S.state.permissionCatalog.options.find(o => o.value === value)?.name || ({'read-only':'只读','workspace-write':'工作区写入'})[value] || value;
  if (!effective) return `下次启用：${name(target)}`;
  return `实际生效：${name(effective)}` + (effective !== target ? `（已设置：${name(target)}）` : '');
}

function renderApprovals() {
  if (S.view !== 'approvals') return;
  const st = S.state, page = $('#approvalsPage'), c = currentConv();
  const permissions = st.permissionCatalog.options.filter(p=>['read-only','workspace-write'].includes(p.value)).map(p=>({id:p.value,name:p.name}));
  const def = st.defaults.permission || 'read-only';
  const totalUsers = (st.platforms || []).reduce((n, p) => n + (p.settings?.authorizationUsers?.length || 0), 0);
  page.innerHTML = `<header class="models-heading"><h2>审批与权限</h2><small class="scope-label">${uiIcon('ShieldCheck')}${st.rules.mode==='ask'?'逐条询问':'只读'} · ${totalUsers} 人授权</small></header>
    ${permissions.length ? uiScopes(permissions,'defaultPerm','convPerm',def,c?.permission,'') : ''}
    ${c && permissions.length ? `<div class="effective-permission">${esc(permissionHint(c))}</div>` : ''}
    ${uiTabs([['inbox','审批记录',st.approvals.pending.length],['users','授权使用者'],['cap','默认能力'],['rules','命令规则']],approvalTab)}
    <div id="approvalContent"></div>`;
  if(permissions.length)bindScopes('defaultPerm','convPerm','defaultPermission','permission',renderApprovals);
  page.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{approvalTab=b.dataset.tab;renderApprovals();});
  if(approvalTab==='inbox')refreshApprovals();
  else if(approvalTab==='users')renderUsers();
  else if(approvalTab==='cap')renderCapabilities();
  else renderRules();
}

function refreshApprovals() {
  if(S.view!=='approvals')return;
  const {pending,recent} = S.state.approvals;
  $('#approvalsPage [data-tab="inbox"] small').textContent=pending.length;
  if(approvalTab!=='inbox')return;
  const row = a => {
    const conv=S.state.conversations.find(c=>c.id===a.convId), waiting=a.status==='pending';
    const status=approvalOutcome(a);
    const symbol=waiting?'Clock3':a.status==='allowed-once'?'CheckCircle2':a.status==='rejected'?'XCircle':'History';
    return `<details class="approval-record" ${waiting?'open':''}><summary>${uiIcon(symbol,17)}<strong>${esc(a.toolName)}</strong>
      <span class="record-conv">${esc(conv?convName(conv):a.convId)}</span><span class="tag" style="color:${platformColor(conv?.platform)}">${esc(platformName(conv?.platform))}</span><span class="tag ${waiting || status==='timeout'?'amber':status==='allowed-once'?'green':status==='rejected'?'red':''}">${esc(approvalStatus[status]||status)}</span><time>${fmtDate(a.decidedAt||a.created)}</time>${uiIcon('ChevronDown',14)}</summary>
      <div class="record-details"><pre>${esc(a.args || '无参数')}</pre>${a.reason?`<p>${esc(a.reason)}</p>`:''}${a.decidedBy && status!=='timeout'?`<p>处理人：${esc(a.decidedBy)}</p>`:''}</div></details>`;
  };
  const history=recent.filter(a=>a.status!=='pending'&&(historyFilter==='all'||approvalOutcome(a)===historyFilter));
  $('#approvalContent').innerHTML=`<div class="section-line"><h3>待审批</h3><span class="hint">仅限各平台的授权使用者审批</span></div>
    ${pending.map(row).join('')||uiEmpty('CheckCircle2','暂无待审批请求')}
    <div class="section-line"><h3>历史记录</h3><select class="select compact-select" aria-label="筛选审批状态" id="historyFilter">${Object.entries({all:'全部状态',...approvalStatus}).filter(([key])=>key!=='pending').map(([key,v])=>`<option value="${key}" ${historyFilter===key?'selected':''}>${v}</option>`).join('')}</select></div>
    ${history.map(row).join('')||uiEmpty('History','暂无对应记录')}`;
  $('#historyFilter').onchange=e=>{historyFilter=e.target.value;refreshApprovals();};
}

function renderUsers() {
  const platforms = S.state.platforms || [];
  $('#approvalContent').innerHTML = platforms.map((p) => {
    const users = userDrafts[p.id] ?? (p.settings?.authorizationUsers || []);
    const disabled = !p.available;
    return `<div class="settings-block pf-users" data-pf-users="${p.id}">
      <div class="pc-head"><span class="pf" style="--pf:${p.color}"></span><h3>${esc(p.name)}</h3>
        <span class="tag">${users.length} 人</span>${disabled ? `<span class="tag">${esc(p.text || '暂未支持')}</span>` : ''}</div>
      <div class="section-line"><div><h3>对话准入</h3><p class="hint">${users.length ? '只有白名单内的人能触发机器人' : '白名单为空：当前默认拒绝所有人'}</p></div>
        <span class="auto-seg" data-admission="${p.id}">
          <button type="button" data-mode="whitelist" class="${p.settings?.publicMode ? '' : 'on'}"${disabled ? ' disabled' : ''}>仅白名单</button>
          <button type="button" data-mode="public" class="${p.settings?.publicMode ? 'on' : ''}"${disabled ? ' disabled' : ''}>所有人</button>
        </span></div>
      <div class="field"><label for="authUsers-${p.id}">${esc(p.name)} 用户 ID</label>
        <textarea class="input" id="authUsers-${p.id}" rows="4" spellcheck="false"${disabled ? ' disabled' : ''} placeholder="每行一个 ID，或以逗号分隔">${esc(users.join('\n'))}</textarea>
        <div class="hint">群聊按实际发言人授权。白名单同时用于「对话准入」和审批；选「所有人」= 显式开启公开模式，白名单外的发送者也能对话。</div></div>
      <div class="form-actions"><button class="btn ghost" data-reset="${p.id}"${disabled ? ' disabled' : ''}>还原</button><button class="btn primary" data-save="${p.id}"${disabled ? ' disabled' : ''}>${uiIcon('Save')}保存${esc(p.name)}名单</button></div>
    </div>`;
  }).join('');

  for (const p of platforms) {
    const input = $(`#authUsers-${p.id}`);
    if (!input) continue;
    input.oninput = () => { userDrafts[p.id] = input.value; };
    const reset = $(`[data-reset="${p.id}"]`);
    if (reset) reset.onclick = () => { delete userDrafts[p.id]; renderUsers(); };
    const seg = $(`[data-admission="${p.id}"]`);
    if (seg) seg.onclick = (e) => {
      const btn = e.target.closest('[data-mode]');
      if (!btn || btn.disabled) return;
      const publicMode = btn.dataset.mode === 'public';
      runUI(async () => {
        await api('POST', `/api/platforms/${p.id}/settings`, { publicMode });
        toast(publicMode ? '已允许所有人对话' : '已改为仅白名单', 'ok');
        await loadState();
        renderApprovals();
      }, btn);
    };
    const save = $(`[data-save="${p.id}"]`);
    if (save) save.onclick = () => runUI(async () => {
      const value = input.value;
      const res = await api('POST', `/api/platforms/${p.id}/settings`, { authorizationUsers: value });
      const entry = (S.state.platforms || []).find((x) => x.id === p.id);
      if (entry) entry.settings = res.settings;
      delete userDrafts[p.id];
      toast(`${p.name}授权名单已保存`, 'ok');
      renderApprovals();
    }, save);
  }
}

function renderRules() {
  const draft = ruleDraft ||= structuredClone(S.state.rules);
  const locked = r=>String(r.id||'').startsWith('builtin_deny_');
  const rows = draft.rules.map((r,i)=>({r,i}));
  const editable = rows.filter(({r})=>!locked(r)), fixed=rows.filter(({r})=>locked(r));
  const choices={ask:'询问',deny:'拒绝',allow:'放行'};
  const container=$('#approvalContent');
  container.innerHTML=`<form id="ruleForm">
    <div class="rule-options"><div class="field"><label>未命中规则时</label><div class="rule-modes">${[['readonly','只读'],['ask','逐条询问']].map(([id,name])=>`<label><input type="radio" name="rule-mode" value="${id}" ${draft.mode===id?'checked':''}>${name}</label>`).join('')}</div></div>
    <div class="field"><label for="ruleTimeout">等待时限（秒）</label><input class="input" id="ruleTimeout" required type="number" min="10" max="3600" value="${esc(draft.timeoutSec)}"></div></div>
    <details class="fixed-rules"><summary>${uiIcon('Lock',15)}内置拒绝规则 · ${fixed.length} 条${uiIcon('ChevronDown',15)}</summary>${fixed.map(({r})=>`<div><strong>${esc(r.tool)}</strong><code>${esc(r.match)}</code></div>`).join('')}</details>
    <div class="section-line"><h3>自定义规则</h3><span class="hint">按顺序匹配，首条命中生效</span></div>
    <div id="ruleRows">${editable.map(({r,i},position)=>`<div class="rule-row" data-index="${i}">
      <input class="input r-tool" aria-label="工具" data-field="tool" value="${esc(r.tool)}" placeholder="工具名或 *" required>
      <input class="input r-match" aria-label="匹配内容" data-field="match" value="${esc(r.match)}" placeholder="匹配内容">
      <select class="select r-dec" aria-label="处理方式" data-field="decision">${Object.entries(choices).map(([key,name])=>`<option value="${key}" ${r.decision===key?'selected':''}>${name}</option>`).join('')}</select>
      <div class="entry-actions">${position?uiTool('up','ArrowUp','上移'):''}${position<editable.length-1?uiTool('down','ArrowDown','下移'):''}${uiTool('delete','Trash2','删除规则')}</div></div>`).join('') || uiEmpty('ListChecks','未添加自定义规则')}</div>
    <div class="form-actions"><button type="button" class="btn" id="addRule">${uiIcon('Plus')}添加规则</button><span class="editor-spacer"></span><button type="button" class="btn ghost" id="resetRules">还原</button><button class="btn primary" id="saveRules">${uiIcon('Save')}保存规则</button></div>
    <div class="hint">表情发送与图库查询在只读模式下仍可使用，技能开关单独生效。内置拒绝项不可放行。</div></form>`;
  $('#ruleForm').oninput=e=>{
    const field=e.target;
    if(field.name==='rule-mode')draft.mode=field.value;
    else if(field.id==='ruleTimeout')draft.timeoutSec=field.value;
    else if(field.dataset.field)draft.rules[field.closest('[data-index]').dataset.index][field.dataset.field]=field.value;
  };
  $('#ruleRows').onclick=e=>{
    const b=e.target.closest('[data-action]'); if(!b)return;
    const i=Number(b.closest('[data-index]').dataset.index);
    if(b.dataset.action==='delete')draft.rules.splice(i,1);
    else {
      const next=editable[editable.findIndex(item=>item.i===i)+(b.dataset.action==='up'?-1:1)];
      if(!next)return;
      [draft.rules[i],draft.rules[next.i]]=[draft.rules[next.i],draft.rules[i]];
    }
    renderRules();
  };
  $('#addRule').onclick=()=>{draft.rules.push({tool:'*',match:'',decision:'ask'});renderRules();$('#ruleRows .rule-row:last-child input').focus();};
  $('#resetRules').onclick=()=>{ruleDraft=null;renderRules();};
  $('#ruleForm').onsubmit=e=>{
    e.preventDefault();
    const form=e.currentTarget;
    runUI(async()=>{
      form.inert=true;
      try {
        const result=await api('POST','/api/rules',draft);
        S.state.rules=S.rules=result.rules; ruleDraft=null; toast('命令规则已保存','ok');renderApprovals();
      } finally {form.inert=false;}
    },$('#saveRules'));
  };
}

// ---------- 能力开关（决定机器人能调用哪一类工具） ----------
function renderCapabilities() {
  const caps = S.state.capabilities || [];
  $('#approvalContent').innerHTML = `<div class="settings-block">
    <div class="cap-head"><h3>默认能力</h3><span class="tag">新会话默认</span></div>
    <p class="hint">新会话默认使用这里的设置。某个群或某个私聊单独设置后，以那个会话为准，可以放宽也可以收紧。比如默认关掉「执行命令」，再给管理员或某个私聊单独打开。「控制电脑」是内置硬限制，始终关闭。</p>
    ${caps.map((c) => `<div class="cap-row">
      <div class="entry-main"><div class="entry-title">${esc(c.name)}${c.locked ? '<span class="tag">内置限制</span>' : ''}</div>
        <div class="hint">${esc(c.hint)}</div></div>
      ${uiSwitch('cap-' + c.id, c.name, c.enabled, c.locked)}
    </div>`).join('')}
  </div>`;
  for (const c of caps) {
    const sw = $('#cap-' + c.id);
    if (!sw || c.locked) continue;
    sw.onclick = () => runUI(async () => {
      await api('POST', '/api/capabilities', { [c.id]: !c.enabled });
      toast(`${c.name}已${c.enabled ? '关闭' : '开启'}`, 'ok');
      await loadState();
      renderApprovals();
    }, sw);
  }
}
