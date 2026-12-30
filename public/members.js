function memberName(id) {
  const names = historyWindow.names;
  return names && Object.hasOwn(names, id) ? names[id] : id;
}

async function openMembers(selectedId) {
  const conv = currentConv();
  if (conv?.type !== 'group' || $('#membersPanel')) return;
  const panel = document.createElement('dialog');
  panel.id = 'membersPanel';
  panel.className = 'model-editor';
  panel.setAttribute('aria-labelledby', 'membersTitle');
  panel.innerHTML = `<form><header><h2 id="membersTitle">群成员与记忆</h2>${uiTool('close','X','关闭')}</header>
    <div class="editor-body"><div class="members-group">${uiIcon('Users',18)}<strong>${esc(convName(conv))}</strong><span id="memberCount"></span></div>
    <div id="memberBody" aria-live="polite">正在加载成员…</div></div>
    <div class="editor-error" role="alert" hidden></div><footer hidden></footer></form>`;
  document.body.append(panel);
  const find = selector => $(selector, panel);
  const form = find('form'), body = find('#memberBody'), footer = find('footer'), error = find('.editor-error');
  const apiPath = conversationPath(conv.id, 'members');
  let data, selected, busy = false, query = '';
  const dirty = () => selected && (find('#memberMemory').value !== selected.memory || (find('#memberAlias')?.value || '') !== selected.nickname);
  const mayLeave = () => !busy && (!dirty() || confirm('放弃未保存的修改？'));
  const close = () => { if (mayLeave()) closeDialogAnimated(panel); };
  find('[data-action="close"]').onclick = close;
  panel.onclose = () => panel.remove();
  panel.showModal();
  bindDialogDismiss(panel, close);

  function list() {
    selected = null;
    footer.hidden = error.hidden = true;
    find('#memberCount').textContent = `${data.members.length} 位发言人`;
    body.innerHTML = `<p class="hint">全群共用对话，回复可能参考其他人的发言和工具结果。昵称和个人备注仅在工作台显示，请勿在群共享记忆中填写敏感信息。</p>
      <button class="member-row shared-row" type="button">${uiIcon('BookOpen',19)}<span>群共享记忆</span><small>${data.shared ? '已设置' : '未设置'}</small>${uiIcon('ChevronRight')}</button>
      ${uiSearch('memberSearch','搜索昵称或企微 ID',query)}<div id="memberRows"></div>`;
    find('.shared-row').onclick = () => edit({ userId:'', nickname:'', memory:data.shared });
    const draw = () => {
      const rows = data.members.map((m, i) => {
        if (!`${m.userId} ${m.nickname}`.toLowerCase().includes(query.toLowerCase().trim())) return '';
        const roleTag = m.role === 'owner' ? '<span class="tag gold">拥有者</span>' : m.role === 'admin' ? '<span class="tag">管理员</span>' : '';
        return `<button type="button" class="member-row" data-index="${i}"><span class="member-avatar">${esc(initial(m.nickname || m.userId))}</span>
          <span><strong>${esc(m.nickname || m.userId)}</strong><small>${m.nickname ? esc(m.userId) + ' · ' : ''}${fmtDate(m.lastSeen)}</small></span>
          ${roleTag}${m.memory ? '<small>有备注</small>' : ''}${uiIcon('ChevronRight')}</button>`;
      }).join('');
      find('#memberRows').innerHTML = rows || uiEmpty('Users',query ? '未找到成员' : '暂无已记录的发言人');
    };
    find('#memberRows').onclick = e => { const b = e.target.closest('[data-index]'); if (b) edit(data.members[b.dataset.index]); };
    find('#memberSearch').oninput = e => { query = e.target.value; draw(); };
    draw();
    find('#memberSearch').focus();
  }

  function edit(person) {
    selected = person;
    error.hidden = true;
    const individual = !!person.userId;
    body.innerHTML = `<button type="button" class="btn ghost sm" id="memberBack">${uiIcon('ArrowLeft')}成员列表</button>
      ${individual ? `<div class="member-identity">${uiIcon('UserRound',18)}${esc(person.userId)}</div>
        <div class="field"><label for="memberAlias">群内昵称</label><input class="input" id="memberAlias" maxlength="32" value="${esc(person.nickname)}" placeholder="未设置"><span class="hint">仅在工作台显示，不发送给 Agent，也不作为记忆。</span></div>
        <div class="field"><label>群内角色</label><div class="role-seg" data-role="${esc(person.userId)}">
          ${['member','admin','owner'].map((r) => `<button type="button" data-role-pick="${r}" class="${(person.role || 'member') === r ? 'on' : ''}">${r === 'owner' ? '拥有者' : r === 'admin' ? '管理员' : '成员'}</button>`).join('')}
        </div><div class="hint">拥有者每个群只能有一个人；改选后原拥有者自动降为管理员。拥有者拥有全部权限。</div></div>` : ''}
      <div class="field"><label class="editor-label" for="memberMemory">${individual ? '个人备注' : '群共享记忆'}<span id="memorySize"></span></label>
        <textarea class="input" id="memberMemory" rows="7" maxlength="1000" placeholder="${individual ? '仅供工作台查看的个人备注' : '本群约定、共同话题'}">${esc(person.memory)}</textarea>
        <span class="hint">${individual ? '仅保存在工作台，不发送给群聊 Agent。' : '全群共用一个上下文，只有群共享记忆会发送给 Agent。'}</span></div>`;
    footer.hidden = false;
    footer.innerHTML = `<button type="button" id="memoryClear" class="btn ghost sm">${uiIcon('Trash2')}${individual ? '清空备注' : '清空记忆'}</button><div class="editor-spacer"></div><button class="btn primary" id="memberSave">${uiIcon('Save')}保存</button>`;
    const memory = find('#memberMemory');
    function update() {
      find('#memorySize').textContent = `${memory.value.length} / 1000`;
      find('#memoryClear').disabled = busy || !memory.value;
      const roleSeg = find('[data-role]');
    if (roleSeg) roleSeg.onclick = (e) => {
      const btn = e.target.closest('[data-role-pick]');
      if (!btn) return;
      runUI(async () => {
        await api('POST', `/api/conversations/${encodeURIComponent(conv.id)}/members/${encodeURIComponent(person.userId)}/role`, { role: btn.dataset.rolePick });
        toast('角色已更新', 'ok');
        data = await api('GET', apiPath);
        list();
      }, btn);
    };
    find('#memberSave').disabled = busy || !dirty();
    }
    memory.oninput = update;
    if (individual) find('#memberAlias').oninput = update;
    find('#memberBack').onclick = () => { if (mayLeave()) list(); };
    find('#memoryClear').onclick = () => { memory.value = ''; update(); memory.focus(); };
    update();
    (find('#memberAlias') || memory).focus();
  }

  form.onsubmit = async e => {
    e.preventDefault();
    if (busy || !dirty()) return;
    const payload = { userId:selected.userId, nickname:find('#memberAlias')?.value.trim() || '', memory:find('#memberMemory').value.trim() };
    busy = true;
    error.hidden = true;
    for (const el of form.elements) el.disabled = true;
    try {
      data = await api('PUT', apiPath, payload);
      if (S.convId === conv.id) {
        historyWindow.names = Object.fromEntries(data.members.filter(m => m.nickname).map(m => [m.userId, m.nickname]));
        renderTimeline();
      }
      list();
    } catch (err) { error.textContent = err.message; error.hidden = false; }
    finally { busy = false; for (const el of form.elements) el.disabled = false; }
  };
  try {
    data = await api('GET', apiPath);
    if (!panel.open) return;
    list();
    const person = data.members.find(m => m.userId === selectedId);
    if (person) edit(person);
  } catch (err) { body.textContent = err.message; }
}

function openConversationAccess() {
  const conv = currentConv();
  if (!conv) return;
  return conv.type === 'group' ? openGroupAccess() : openSingleAccess();
}

async function openSingleAccess() {
  const conv = currentConv();
  if (!conv || $('#singleAccessPanel')) return;
  let data;
  try { data = await api('GET', `/api/conversations/${encodeURIComponent(conv.id)}/access`); }
  catch (e) { toast(e.message, 'err'); return; }
  const caps = (S.state.capabilities || []).filter((c) => !c.locked);
  const globalValues = data.defaults || {};
  const access = data.access || { mode: 'inherit', values: globalValues };
  let mode = access.mode === 'custom' ? 'custom' : 'inherit';
  const values = { ...globalValues, ...(access.values || {}) };
  const dlg = document.createElement('dialog');
  dlg.id = 'singleAccessPanel';
  dlg.className = 'model-editor compact';
  dlg.innerHTML = `<form><header><h2>本会话权限</h2>${uiTool('close','X','关闭')}</header>
    <div class="editor-body">
      <div class="members-group">${uiIcon('UserRound',18)}<strong>${esc(convName(conv))}</strong><span class="hint">仅作用于这个私聊</span></div>
      <p class="hint">默认跟随「审批与权限 → 默认能力」；改成自定义后只影响本会话，可以比默认更严，也可以单独放宽。</p>
      <div class="row" style="align-items:center;gap:10px">
        <div class="role-seg" id="singleAccMode">
          <button type="button" data-mode="inherit">跟随默认</button>
          <button type="button" data-mode="custom">自定义</button>
        </div>
        <span class="tag" id="singleAccHint"></span>
      </div>
      <div class="access-table" id="singleAccTable">
        <div class="access-head"><span>能力</span><span>允许</span></div>
        ${caps.map((c) => `<div class="access-row"><span>${esc(c.name)}</span>${uiSwitch('sacc-' + c.id, c.name, values[c.id] === true)}</div>`).join('')}
      </div>
    </div>
    <footer><div class="editor-spacer"></div><button type="button" class="btn ghost" data-action="cancel">取消</button><button class="btn primary" id="singleAccSave">保存</button></footer></form>`;
  document.body.append(dlg);
  dlg.showModal();
  const find = (sel) => $(sel, dlg);
  const seg = find('#singleAccMode');
  const paint = () => {
    seg.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    const hint = find('#singleAccHint');
    if (hint) hint.textContent = mode === 'inherit' ? '当前使用默认设置' : '仅影响本会话';
    for (const c of caps) {
      const sw = find('#sacc-' + c.id);
      if (!sw) continue;
      // 保持正常亮度：只是不可改，不置灰，方便看清全局开了哪些
      sw.classList.toggle('locked', mode === 'inherit');
      sw.setAttribute('aria-disabled', String(mode === 'inherit'));
      const on = (mode === 'inherit' ? globalValues : values)[c.id] === true;
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
    }
  };
  seg.onclick = (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    mode = btn.dataset.mode;
    paint();
  };
  for (const c of caps) {
    const sw = find('#sacc-' + c.id);
    if (sw) sw.onclick = () => {
      if (mode === 'inherit') return;
      const on = !sw.classList.contains('on');
      values[c.id] = on;
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
    };
  }
  const close = () => closeDialogAnimated(dlg);
  find('[data-action="close"]').onclick = find('[data-action="cancel"]').onclick = close;
  dlg.onclose = () => dlg.remove();
  bindDialogDismiss(dlg, close);
  paint();
  find('#singleAccSave').onclick = () => runUI(async () => {
    const payload = { mode, values: {} };
    for (const c of caps) payload.values[c.id] = values[c.id] === true;
    await api('POST', `/api/conversations/${encodeURIComponent(conv.id)}/access`, payload);
    closeDialogAnimated(dlg);
    toast(mode === 'custom' ? '本会话已改为自定义权限' : '本会话已跟随默认权限', 'ok');
  }, find('#singleAccSave'));
}

async function openGroupAccess() {
  const conv = currentConv();
  if (conv?.type !== 'group' || $('#groupAccessPanel')) return;
  let data;
  try { data = await api('GET', `/api/conversations/${encodeURIComponent(conv.id)}/access`); }
  catch (e) { toast(e.message, 'err'); return; }
  const caps = (S.state.capabilities || []).filter((c) => !c.locked);
  const access = data.access || { member: {}, admin: {} };
  const customized = !!(data.conversation?.access?.member || data.conversation?.access?.admin || data.conversation?.access?.owner);
  const inventory = caps.filter(c => c.id === 'apps' || c.id === 'plugins');
  const dlg = document.createElement('dialog');
  dlg.id = 'groupAccessPanel';
  dlg.className = 'model-editor compact';
  dlg.innerHTML = `<form><header><h2>本群权限</h2>${uiTool('close','X','关闭')}</header>
    <div class="editor-body">
      <div class="members-group">${uiIcon('ShieldCheck',18)}<strong>${esc(convName(conv))}</strong><span class="hint">仅作用于本群</span></div>
      <p class="hint">${customized ? '本群已自定义' : '跟随默认能力'}。查询清单不需要执行命令，结果全群可见。显式命令规则仍生效。</p>
      <div class="access-table">
        <div class="access-head"><span>能力</span><span>成员</span><span>管理员</span></div>
        ${caps.map((c) => `<div class="access-row"><span title="${esc(c.hint)}">${esc(c.name)}</span>
          ${uiSwitch('acc-' + c.id + '-member', c.name + ' 成员', access.member[c.id] === true)}
          ${uiSwitch('acc-' + c.id + '-admin', c.name + ' 管理员', access.admin[c.id] === true)}
        </div>`).join('')}
      </div>
      <p class="hint">拥有者仅需单独授权以下清单，其他可配置能力始终开启。</p>
      <div class="access-table">${inventory.map(c => `<div class="access-row"><span style="grid-column:span 2">${esc(c.name)}</span>${uiSwitch('acc-' + c.id + '-owner', c.name + ' 拥有者', access.owner?.[c.id] === true)}</div>`).join('')}</div>
    </div>
    <footer><button type="button" class="btn ghost sm" id="accReset">恢复跟随默认</button><div class="editor-spacer"></div><button type="button" class="btn ghost" data-action="cancel">取消</button><button class="btn primary" id="accSave">保存</button></footer></form>`;
  document.body.append(dlg);
  dlg.showModal();
  const find = (sel) => $(sel, dlg);
  const close = () => closeDialogAnimated(dlg);
  find('[data-action="close"]').onclick = find('[data-action="cancel"]').onclick = close;
  dlg.onclose = () => dlg.remove();
  bindDialogDismiss(dlg, close);
  dlg.querySelectorAll('[role="switch"]').forEach((sw) => {
    sw.onclick = () => { const on = !sw.classList.contains('on'); sw.classList.toggle('on', on); sw.setAttribute('aria-checked', String(on)); };
  });
  find('#accReset').onclick = () => runUI(async () => {
    await api('POST', `/api/conversations/${encodeURIComponent(conv.id)}/access`, { reset: true });
    closeDialogAnimated(dlg);
    toast('已恢复跟随默认能力', 'ok');
  }, find('#accReset'));
  find('#accSave').onclick = () => runUI(async () => {
    const payload = { member: {}, admin: {}, owner: {} };
    for (const c of inventory) payload.owner[c.id] = find(`#acc-${c.id}-owner`).classList.contains('on');
    for (const c of caps) for (const role of ['member', 'admin']) {
      payload[role][c.id] = find(`#acc-${c.id}-${role}`).classList.contains('on');
    }
    await api('POST', `/api/conversations/${encodeURIComponent(conv.id)}/access`, payload);
    closeDialogAnimated(dlg);
    toast('本群权限已保存', 'ok');
  }, find('#accSave'));
}
