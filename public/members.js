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
  const close = () => { if (mayLeave()) panel.close(); };
  find('[data-action="close"]').onclick = close;
  panel.oncancel = e => { e.preventDefault(); close(); };
  panel.onclose = () => panel.remove();
  panel.showModal();

  function list() {
    selected = null;
    footer.hidden = error.hidden = true;
    find('#memberCount').textContent = `${data.members.length} 位发言人`;
    body.innerHTML = `<button class="member-row shared-row" type="button">${uiIcon('BookOpen',19)}<span>群共享记忆</span><small>${data.shared ? '已设置' : '未设置'}</small>${uiIcon('ChevronRight')}</button>
      ${uiSearch('memberSearch','搜索昵称或企微 ID',query)}<div id="memberRows"></div>`;
    find('.shared-row').onclick = () => edit({ userId:'', nickname:'', memory:data.shared });
    const draw = () => {
      const rows = data.members.map((m, i) => {
        if (!`${m.userId} ${m.nickname}`.toLowerCase().includes(query.toLowerCase().trim())) return '';
        return `<button type="button" class="member-row" data-index="${i}"><span class="member-avatar">${esc(initial(m.nickname || m.userId))}</span>
          <span><strong>${esc(m.nickname || m.userId)}</strong><small>${m.nickname ? esc(m.userId) + ' · ' : ''}${fmtDate(m.lastSeen)}</small></span>
          ${m.memory ? '<small>有记忆</small>' : ''}${uiIcon('ChevronRight')}</button>`;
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
        <div class="field"><label for="memberAlias">群内昵称</label><input class="input" id="memberAlias" maxlength="32" value="${esc(person.nickname)}" placeholder="未设置"></div>` : ''}
      <div class="field"><label class="editor-label" for="memberMemory">${individual ? '成员记忆' : '群共享记忆'}<span id="memorySize"></span></label>
        <textarea class="input" id="memberMemory" rows="7" maxlength="1000" placeholder="${individual ? '称呼、设备配置、回答偏好' : '本群约定、共同话题'}">${esc(person.memory)}</textarea>
        <span class="hint">${individual ? '仅供此人在本群提问时使用，回复在群里可见。' : '本群所有成员的回复均可参考。'}</span></div>`;
    footer.hidden = false;
    footer.innerHTML = `<button type="button" id="memoryClear" class="btn ghost sm">${uiIcon('Trash2')}清空记忆</button><div class="editor-spacer"></div><button class="btn primary" id="memberSave">${uiIcon('Save')}保存</button>`;
    const memory = find('#memberMemory');
    function update() {
      find('#memorySize').textContent = `${memory.value.length} / 1000`;
      find('#memoryClear').disabled = busy || !memory.value;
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
