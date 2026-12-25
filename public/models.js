// 模型页和聊天输入框共用名称、来源及可选状态。模型 ID 与用户填写的别名分开展示。
const modelUI = (() => {
  const protocols = { 'openai-responses': 'OpenAI Responses', openai: 'OpenAI Chat Completions', anthropic: 'Anthropic Messages' };
  const filters = { all: '全部', direct: '直连', dsh: 'DSH' };
  const tests = new Map();
  let filter = 'all', keyword = '', changing = false;
  const icon = (name, size = 16) => `<svg class="mi" width="${size}" height="${size}" aria-hidden="true"><use href="${BASE}/model-icons.svg#${name}"></use></svg>`;
  const tool = (action, symbol, title, on = false) => `<button type="button" class="model-tool${on ? ' is-on' : ''}" data-action="${action}" title="${esc(title)}" aria-label="${esc(title)}">${icon(symbol)}</button>`;
  const host = value => { try { return new URL(value).host; } catch { return value; } };
  const shortId = m => m.provider && m.model?.startsWith(m.provider + '/') ? m.model.slice(m.provider.length + 1) : m.model;

  function catalog() {
    const native = (S.state.models || []).filter(m => m.kind === 'dsh').map(m => ({
      id: m.id, kind: m.kind, enabled: true, title: shortId(m) || 'DSH 默认模型',
      alias: m.id === 'dsh' ? '跟随 DSH 默认' : (m.label !== m.model ? m.label : ''),
      source: 'DSH Agent', detail: m.provider || 'DSH', full: m.model || m.label,
    }));
    const direct = (S.state.providers || []).map(p => ({
      id: `p:${p.id}`, kind: 'direct', enabled: p.enabled, title: p.model, alias: p.name,
      source: protocols[p.protocol] || p.protocol, detail: host(p.base_url), full: p.base_url, provider: p,
    }));
    return [...direct, ...native];
  }

  function optionText(row) {
    if (!row) return '模型不可用';
    const origin = row.kind === 'direct' ? row.detail : (row.id === 'dsh' ? 'DSH 默认' : `DSH · ${row.detail}`);
    return `${row.title} · ${origin}`;
  }

  function pickerOptions() {
    const rows = catalog().filter(r => r.enabled);
    const def = rows.find(r => r.id === S.state.defaults.model);
    const options = rows.map(row => ({ id: row.id, label: row.title, trigger: row.title,
      desc: [row.id === 'dsh' ? 'DSH 默认' : row.source, row.detail, row.alias].filter(Boolean).join(' · ') }));
    return [{ id: '', label: '跟随全局默认', desc: optionText(def), trigger: def ? `默认 · ${def.title}` : '默认模型不可用' }, ...options];
  }

  function selectHTML(id, value, rows, follow) {
    const available = rows.filter(r => r.enabled);
    const counts = new Map();
    for (const row of available) {
      const label = optionText(row);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    const groups = ['direct', 'dsh'].map(kind => {
      const options = available.filter(r => r.kind === kind).map(row => {
        const label = optionText(row);
        const conflict = counts.get(label) > 1;
        return `<option value="${esc(row.id)}" ${value === row.id ? 'selected' : ''}>${esc(conflict ? `${label} · ${row.alias || row.id}` : label)}</option>`;
      });
      return options.length ? `<optgroup label="${filters[kind]}模型">${options.join('')}</optgroup>` : '';
    });
    const stale = value && !available.some(row => row.id === value);
    return `<div class="model-select"><select id="${id}" ${changing || !available.length ? 'disabled' : ''}>
      ${stale ? '<option disabled selected>当前模型不可用，请重新选择</option>' : ''}
      ${follow ? `<option value="" ${!value ? 'selected' : ''}>跟随全局 · ${esc(optionText(rows.find(r => r.enabled && r.id === S.state.defaults.model)))}</option>` : ''}
      ${groups.join('')}</select>${icon('ChevronDown')}</div>`;
  }

  function render() {
    if (S.view !== 'models') return;
    const page = $('#modelsPage'), conv = currentConv(), rows = catalog();
    const count = S.state.conversations.filter(c => !c.model).length;
    const name = conv ? convName(conv) : '';
    page.innerHTML = `<header class="models-heading"><h2>模型管理</h2><div class="row">
      ${tool('refresh','RefreshCw','刷新模型列表')}<button class="btn primary" id="addProv">${icon('Plus',17)}添加直连模型</button></div></header>
      <div class="model-scopes">
        <div><label for="defModel">${icon('Globe2')}全局默认<small>${count} 个会话跟随</small></label>${selectHTML('defModel', S.state.defaults.model, rows, false)}</div>
        <div><label for="convModel">${icon('MessageSquare')}当前会话${conv ? `<span title="${esc(name)}">${esc(name)}</span><small>${conv.model ? '单独指定' : '跟随全局'}</small>` : ''}</label>
          ${conv ? selectHTML('convModel', conv.model, rows, true) : '<div class="model-empty-conv">未选择会话</div>'}</div>
      </div>
      <div class="models-bar"><div class="model-filters" role="group" aria-label="模型来源">${Object.entries(filters).map(([key, text]) => `<button data-filter="${key}" aria-pressed="${filter === key}">${text}<span>${rows.filter(r => key === 'all' || key === r.kind).length}</span></button>`).join('')}</div>
      <label class="model-search">${icon('Search')}<input type="search" id="modelSearch" aria-label="搜索模型、别名或接口" placeholder="搜索模型、别名或接口" value="${esc(keyword)}"></label></div>
      <div class="model-columns" aria-hidden="true"><span>模型 ID / 别名</span><span>来源 / 接口</span><span>使用范围</span><span>操作</span></div>
      <div id="modelRows"></div>`;
    $('#addProv').onclick = () => openEditor();
    $('[data-action="refresh"]', page).onclick = async e => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.innerHTML = icon('Loader2');
      try { await api('POST', '/api/models/refresh'); await loadState(); toast('模型列表已刷新', 'ok'); }
      catch (err) { toast(err.message, 'err'); }
      finally { btn.disabled = false; btn.innerHTML = icon('RefreshCw'); }
    };
    $('#defModel').onchange = e => changeScope('global', e.target.value);
    if (conv) $('#convModel').onchange = e => changeScope('conv', e.target.value);
    $('#modelSearch').oninput = e => { keyword = e.target.value; renderRows(); };
    $('.model-filters', page).onclick = e => {
      const tab = e.target.closest('[data-filter]');
      if (!tab) return;
      filter = tab.dataset.filter;
      page.querySelectorAll('[data-filter]').forEach(btn => btn.setAttribute('aria-pressed', String(btn === tab)));
      renderRows();
    };
    $('#modelRows').onclick = rowAction;
    renderRows();
  }

  function renderRows() {
    const conv = currentConv(), def = S.state.defaults.model, q = keyword.trim().toLowerCase();
    const bindings = new Map();
    for (const c of S.state.conversations) {
      if (c.model && c.id !== conv?.id) bindings.set(c.model, (bindings.get(c.model) || 0) + 1);
    }
    const rows = catalog().filter(r => (filter === 'all' || r.kind === filter) &&
      [r.title,r.source,r.alias,r.detail,r.full].join(' ').toLowerCase().includes(q));
    $('#modelRows').innerHTML = rows.map(row => {
      const direct = row.kind === 'direct', isDefault = row.id === def, active = conv && (conv.model || def) === row.id;
      const test = tests.get(row.id);
      const status = !row.enabled ? '<span class="ms-disabled">已停用</span>' : [
        isDefault && '<span class="ms-default">全局默认</span>', active && '<span class="ms-current">当前会话</span>',
        bindings.has(row.id) && `<span class="ms-ready">另有 ${bindings.get(row.id)} 个会话指定</span>`
      ].filter(Boolean).join('') || '<span class="ms-ready">可用</span>';
      return `<article class="model-entry" data-model="${esc(row.id)}" data-source="${row.kind}">
        <div class="model-name"><span class="model-symbol">${icon(direct ? 'Plug' : 'Layers',19)}</span><div>
          <strong title="${esc(row.title)}">${esc(row.title)}</strong>${row.alias ? `<small title="${esc(row.alias)}">${direct ? '别名：' : ''}${esc(row.alias)}</small>` : ''}</div></div>
        <div class="model-origin"><span>${esc(row.source)}</span><small title="${esc(row.full)}">${esc(row.detail)}</small></div>
        <div class="model-usage">${status}</div>
        <div class="model-ops">
        ${row.enabled ? tool('default','Star',isDefault ? '已是全局默认' : '设为全局默认',isDefault) : ''}
        ${row.enabled && conv ? tool('apply','MessageSquare',conv.model === row.id ? '恢复跟随全局默认' : '仅用于当前会话',conv.model === row.id) : ''}
        ${direct ? tool('test',test?.pending ? 'Loader2' : 'Zap','测试连接') + tool('edit','Pencil','编辑直连模型') : ''}
        </div>${test ? `<div role="status" class="model-feedback ${test.ok ? 'passed' : test.pending ? '' : 'failed'}">${icon(test.ok ? 'CheckCircle2' : test.pending ? 'Loader2' : 'AlertCircle',14)}${esc(test.label)}</div>` : ''}
      </article>`;
    }).join('') || `<div class="models-empty">${icon(q ? 'Search' : 'Server',24)}<strong>${q ? '没有匹配的模型' : filter === 'dsh' ? '未连接 DSH 模型服务' : '还没有可用模型'}</strong>
      ${q ? '<button class="btn sm" data-action="clear">清除搜索</button>' : filter !== 'dsh' ? '<button class="btn sm" data-action="add">添加直连模型</button>' : ''}</div>`;
  }

  async function changeScope(scope, id) {
    const conv = currentConv();
    if (changing || (scope === 'global' ? S.state.defaults.model === id : !conv || conv.model === id)) return;
    changing = true;
    render();
    try {
      if (scope === 'global') {
        await api('POST', '/api/settings', { defaultModel: id });
        S.state.defaults.model = id;
        toast('全局默认已更新，单独指定的会话不受影响', 'ok');
      } else {
        const result = await api('POST', `/api/conversations/${encodeURIComponent(conv.id)}/settings`, { model: id });
        const current = S.state.conversations.find(c => c.id === conv.id);
        if (current) current.model = result.conversation.model;
        toast(id ? `已切换「${convName(conv)}」的模型` : '当前会话已恢复跟随全局', 'ok');
      }
      refreshModelPicker();
    } catch (err) { toast(err.message, 'err'); }
    finally { changing = false; render(); }
  }

  async function rowAction(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action, id = button.closest('[data-model]')?.dataset.model;
    if (action === 'clear') { keyword = ''; render(); $('#modelSearch').focus(); return; }
    if (action === 'add') return openEditor();
    if (action === 'default') return changeScope('global', id);
    if (action === 'apply') return changeScope('conv', currentConv()?.model === id ? '' : id);
    const p = S.state.providers.find(item => `p:${item.id}` === id);
    if (!p) return;
    if (action === 'edit') return openEditor(p);
    if (action !== 'test' || tests.get(id)?.pending) return;
    const result = { pending: true, label: '正在测试连接…' };
    tests.set(id, result); renderRows();
    try {
      const r = await api('POST', `/api/providers/${p.id}/test`);
      result.ok = r.ok;
      result.label = r.ok ? `连接正常 · ${r.ms} ms` : r.error;
    } catch (e) { result.label = e.message; }
    finally { result.pending = false; if (S.view === 'models') renderRows(); }
  }

  function openEditor(p = {}) {
    const editing = !!p.id, spec = `p:${p.id}`, presets = S.state.presets || [];
    const bound = editing ? S.state.conversations.filter(c => c.model === spec) : [];
    const global = editing && (S.state.defaults.model === spec || S.state.autoReplyProvider === p.id);
    const locked = global || bound.length > 0;
    const dialog = document.createElement('dialog');
    dialog.className = 'model-editor';
    dialog.setAttribute('aria-labelledby', 'editorTitle');
    dialog.innerHTML = `<form autocomplete="off">
      <header><h2 id="editorTitle">${editing ? '编辑' : '添加'}直连模型</h2>${tool('close','X','关闭')}</header>
      <div class="editor-body">
        <div class="field"><label for="pmPreset">快速填充</label><select class="select" id="pmPreset"><option value="">${editing ? '保留当前配置' : '自定义接口'}</option>${presets.map((x,i) => `<option value="${i}">${esc(x.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="pmProto">接口协议</label><select class="select" id="pmProto">${Object.entries(protocols).map(([key, text]) => `<option value="${key}" ${key === (p.protocol || 'openai') ? 'selected' : ''}>${text}</option>`).join('')}</select></div>
        <div class="field"><label for="pmBase">接口地址 <span>Base URL</span></label><input class="input" id="pmBase" type="url" required spellcheck="false" placeholder="https://example.com/v1" value="${esc(p.base_url)}"></div>
        <div class="field"><div class="editor-label"><label for="pmKey">API Key</label><label class="editor-check"><input type="checkbox" id="pmNoKey" ${editing && !p.apiKey ? 'checked' : ''}>无需密钥</label></div>
          <div class="key-field"><input class="input" id="pmKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="${p.apiKey ? '已保存，留空沿用原密钥' : '输入 API Key'}">${tool('reveal','Eye','显示本次输入的密钥')}</div>
        </div>
        <div class="field"><label for="pmModel">模型 ID</label><div class="editor-fetch"><input class="input" id="pmModel" required spellcheck="false" placeholder="输入模型 ID 或从接口获取" value="${esc(p.model)}"><button type="button" class="btn" id="pmFetchModels">${icon('Download')}获取模型</button></div>
          <div id="pmModelList" hidden><label class="model-search">${icon('Search')}<input type="search" aria-label="筛选接口模型" placeholder="筛选模型 ID 或名称"></label><div class="editor-options"></div></div>
        </div>
        <div class="field"><label for="pmName">显示别名 <span>可选</span></label><input id="pmName" class="input" placeholder="默认使用接口主机名" value="${esc(p.name)}"></div>
        <details class="editor-advanced"><summary>${icon('SlidersHorizontal')}高级设置${icon('ChevronDown')}</summary>
          <div class="field"><label for="pmSys">备用提示词 <span>会话和全局均未指定时生效</span></label><textarea class="input" rows="3" id="pmSys">${esc(p.system_prompt)}</textarea></div>
          <div class="editor-numbers"><div class="field"><label for="pmTemp">温度</label><input class="input" id="pmTemp" type="number" step="0.1" min="0" max="2" placeholder="模型默认" value="${p.temperature === null ? '' : p.temperature ?? 0.7}"></div>
          <div class="field"><label for="pmHist">独立模式历史条数</label><input class="input" type="number" id="pmHist" min="0" max="50" required value="${p.max_history ?? 20}"></div></div>
        </details>
        <div class="editor-label"><label for="pmEnabled">启用模型</label><input type="checkbox" role="switch" id="pmEnabled" ${p.enabled === false ? '' : 'checked'} ${locked && p.enabled ? 'disabled' : ''}></div>
        ${locked ? `<p class="editor-usage">${global ? '当前为全局默认。' : ''}${bound.length ? `已绑定 ${bound.length} 个会话：${esc(bound.map(convName).join('、'))}。` : ''}停用或删除前请先切换模型。</p>` : ''}
      </div>
      <div id="pmStatus" role="status" hidden></div>
      <footer>${editing ? `<button class="model-tool remove-model" type="button" data-action="delete" title="删除直连模型" aria-label="删除直连模型" ${locked ? 'disabled' : ''}>${icon('Trash2',17)}</button>` : ''}
        <button class="btn" type="button" id="pmTest">${icon('Zap')}测试连接</button><div class="editor-spacer"></div>
        <button class="btn ghost" type="button" data-action="cancel">取消</button><button class="btn primary" id="pmSave" type="submit">保存</button>
      </footer></form>`;
    document.body.appendChild(dialog);
    const el = selector => $(selector, dialog), field = key => el('#pm'+key);
    const form = el('form'), model = field('Model'), proto = field('Proto'), base = field('Base');
    const key = field('Key'), noKey = field('NoKey'), temp = field('Temp'), name = field('Name');
    const list = field('ModelList'), find = el('#pmModelList input'), feedback = field('Status');
    const fetchBtn = field('FetchModels'), testBtn = field('Test'), save = field('Save');
    let choices = [], revision = 0, busy = false, dirty = false, saving = false;
    const note = (message = '', status = '') => {
      feedback.hidden = !message; feedback.className = status;
      feedback.textContent = message;
    };
    const sync = () => {
      temp.disabled = proto.value !== 'anthropic' && /^(?:gpt-[56](?:[.-]|$)|o[134](?:-|$))/i.test(model.value.trim());
      key.disabled = noKey.checked;
      const reuse = p.apiKey && URL.canParse(base.value) && URL.canParse(p.base_url) && new URL(base.value).origin === new URL(p.base_url).origin;
      key.required = !noKey.checked && !reuse;
      key.placeholder = noKey.checked ? '无需密钥' : reuse ? '已保存，留空沿用原密钥' : p.apiKey ? '接口已更改，请输入新密钥' : '输入 API Key';
      el('[data-action="reveal"]').disabled = noKey.checked;
      name.placeholder = URL.canParse(base.value) ? host(base.value) : '默认使用接口主机名';
    };
    const changed = target => {
      dirty = true; revision++; note();
      if ([base,key,proto,noKey,field('Preset')].includes(target)) { list.hidden = true; choices = []; }
      if ([base,proto,model].includes(target)) field('Preset').value = '';
      sync();
    };
    form.oninput = e => { if (e.target !== find) changed(e.target); };
    field('Preset').onchange = e => {
      const preset = presets[e.target.value];
      if (!preset) return;
      if (base.value && host(base.value) !== host(preset.baseURL)) key.value = '';
      base.value = preset.baseURL; proto.value = preset.protocol; model.value = preset.model;
      noKey.checked = preset.id === 'ollama';
      temp.value = preset.temperature === null ? '' : preset.temperature ?? 0.7;
      changed(e.target);
    };
    const draft = () => ({ name: name.value.trim(), protocol: proto.value, baseURL: base.value.trim(),
      apiKey: noKey.checked ? '' : key.value.trim(), clearApiKey: noKey.checked, model: model.value.trim(),
      temperature: temp.disabled || !temp.value ? null : Number(temp.value), maxHistory: Number(field('Hist').value),
      systemPrompt: field('Sys').value, enabled: field('Enabled').checked });
    const close = () => { if (!saving && (!dirty || confirm('放弃未保存的模型配置？'))) dialog.close(); };
    dialog.oncancel = e => { e.preventDefault(); close(); };
    dialog.onclose = () => dialog.remove();
    el('[data-action="close"]').onclick = el('[data-action="cancel"]').onclick = close;
    el('[data-action="reveal"]').onclick = e => {
      key.type = key.type === 'password' ? 'text' : 'password';
      const btn = e.currentTarget;
      btn.innerHTML = icon(key.type === 'text' ? 'EyeOff' : 'Eye');
      btn.title = key.type === 'text' ? '隐藏密钥' : '显示本次输入的密钥'; btn.setAttribute('aria-label', btn.title);
    };
    function renderChoices() {
      const q = find.value.trim().toLowerCase();
      el('.editor-options').innerHTML = choices.filter(m => `${m.id} ${m.name}`.toLowerCase().includes(q)).map(m =>
        `<button type="button" data-value="${esc(m.id)}"><span>${esc(m.id)}${m.name && m.name !== m.id ? `<small>${esc(m.name)}</small>` : ''}</span>${model.value === m.id ? icon('Check') : ''}</button>`).join('') || '<p>没有匹配的模型</p>';
    }
    find.oninput = renderChoices;
    find.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); el('.editor-options button')?.click(); } };
    list.onclick = e => {
      const item = e.target.closest('[data-value]');
      if (!item) return;
      model.value = item.dataset.value; changed(model); list.hidden = true; model.focus();
    };
    const setBusy = value => {
      busy = value;
      for (const btn of [save, testBtn, fetchBtn]) btn.disabled = value;
      if (editing && !locked) el('[data-action="delete"]').disabled = value;
    };
    async function probe(test) {
      if (busy) return;
      if (!test && choices.length && list.hidden) { list.hidden = false; find.value = ''; renderChoices(); find.focus(); return; }
      if (![base, key, ...(test ? [model] : [])].every(input => input.reportValidity())) return;
      const start = revision, btn = test ? testBtn : fetchBtn, original = btn.innerHTML;
      setBusy(true); note(); btn.innerHTML = `${icon('Loader2')}${test ? '测试中' : '获取中'}`;
      try {
        const result = await api('POST', `/api/providers/${test ? 'test' : 'models'}`, { ...draft(), id: p.id });
        if (!dialog.open || start !== revision) return;
        if (test) {
          if (!result.ok) throw new Error(result.error || '未收到模型回复');
          note(`连接正常 · ${result.ms} ms · ${result.text}`, 'passed');
        } else {
          choices = result.models || [];
          if (!choices.length) throw new Error('接口未返回模型，可手动填写模型 ID');
          find.placeholder = `搜索 ${choices.length} 个模型`; find.value = '';
          list.hidden = false; renderChoices(); find.focus();
          list.scrollIntoView({ block: 'nearest' });
        }
      } catch (e) { if (dialog.open && start === revision) note(e.message, 'failed'); }
      finally { setBusy(false); btn.innerHTML = original; }
    }
    fetchBtn.onclick = () => probe(false);
    testBtn.onclick = () => probe(true);
    const commit = async remove => {
      if (busy || (remove && !confirm(`删除直连模型「${p.model}」及其接口配置？`))) return;
      setBusy(true); saving = true;
      const saveText = save.textContent;
      save.textContent = remove ? '删除中…' : '保存中…';
      el('.editor-body').inert = true;
      try {
        await api(remove ? 'DELETE' : editing ? 'PUT' : 'POST', editing ? `/api/providers/${p.id}` : '/api/providers', remove ? undefined : draft());
        tests.delete(spec); dialog.close();
        if (!editing) { keyword = ''; filter = 'direct'; }
        await loadState(); toast(remove ? '直连模型已删除' : '直连模型已保存', 'ok');
      } catch (e) { if (dialog.open) note(e.message, 'failed'); else toast(e.message,'err'); }
      finally { setBusy(false); saving = false; save.textContent = saveText; el('.editor-body').inert = false; }
    };
    form.addEventListener('invalid', e => { if (e.target.closest('details')) el('details').open = true; }, true);
    form.onsubmit = e => { e.preventDefault(); commit(false); };
    if (editing) el('[data-action="delete"]').onclick = () => commit(true);
    sync(); dialog.showModal();
    (editing ? model : field('Preset')).focus();
  }

  return { render, pickerOptions, icon, tool };
})();
