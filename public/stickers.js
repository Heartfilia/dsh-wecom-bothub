const frequencyLabels = { off:'关闭', rare:'偶尔 · 每 5 轮最多 1 张', normal:'适中 · 每 3 轮最多 1 张', active:'活跃 · 每轮最多 1 张' };
const stickerPickers = new WeakMap();

function renderStickerGallery(skill, conv) {
  const root = $('#skillPreview');
  // 桌面插件可能仍驻留在旧进程中，静态页面却已经更新。
  if (!S.state.stickerFrequency) {
    root.innerHTML = '<div class="scope-notice">重启 DSH Desktop 后可使用新版表情管理。</div><div class="sticker-browser"></div>';
    return mountStickerBrowser($('.sticker-browser',root),skill,conv);
  }
  root.innerHTML = `<div class="sticker-freq">
    <label>${uiIcon('Globe2',16)}全局自动配图<select class="select" id="frequencyDefault"></select></label>
    ${conv ? `<label>${uiIcon('MessageSquare',16)}当前会话<select class="select" id="frequencyHere"></select></label>` : ''}
  </div><div class="sticker-browser"></div>`;
  const update = () => {
    const fallback = S.state.stickerFrequency || 'normal';
    for (const [id, global] of [['frequencyDefault',true],['frequencyHere',false]]) {
      const el = $('#'+id, root);
      if (!el) continue;
      const options = global ? frequencyLabels : { '':`跟随全局 · ${frequencyLabels[fallback].split(' · ')[0]}`, ...frequencyLabels };
      const value = global ? fallback : currentConv()?.stickerFrequency || '';
      el.replaceChildren(...Object.entries(options).map(([key,label]) => new Option(label,key,false,key===value)));
      el.onchange = () => runUI(async () => {
        const stickerFrequency = el.value;
        try {
          const res = await api('POST', global ? '/api/settings' : conversationPath(conv.id,'settings'), { stickerFrequency });
          if (global) S.state.stickerFrequency = res.status.stickerFrequency;
          else if (currentConv()?.id === conv.id) currentConv().stickerFrequency = res.conversation.stickerFrequency;
          toast('配图频率已保存','ok');
        } finally { update(); }
      },el);
    }
  };
  update();
  mountStickerBrowser($('.sticker-browser',root),skill,conv,update);
}

function openStickerPicker() {
  const conv = currentConv(), skill = S.state.skills.find(s => s.kind === 'stickers');
  if (!conv || !skill || S.composerMode !== 'manual' || $('#quickStickers')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'quickStickers';
  dialog.setAttribute('aria-label','快捷表情');
  dialog.innerHTML = `<header>${uiIcon('Smile',18)}<strong>快捷表情</strong>${uiTool('close','X','关闭')}</header><div class="sticker-browser"></div>`;
  document.body.append(dialog);
  dialog.onclose = () => { dialog.remove(); $('#btnStickers')?.focus(); };
  dialog.onclick = e => {
    const bounds = dialog.getBoundingClientRect();
    const outside = e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom;
    if ((e.target === dialog && outside) || e.target.closest('[data-action="close"]')) dialog.close();
  };
  dialog.showModal();
  mountStickerBrowser($('.sticker-browser',dialog),skill,conv);
}

function refreshStickerBrowsers(message) {
  for (const root of document.querySelectorAll('.view.active .sticker-browser, dialog[open] .sticker-browser')) stickerPickers.get(root)?.(message);
}

function mountStickerBrowser(root, skill, conv, updateFrequency) {
  const dialog = root.closest('dialog');
  const legacy = !S.state.stickerFrequency;
  let target = conv ? convName(conv) : '未选择会话';
  let group = dialog && S.state.stickerFavorites?.length ? '收藏' : '全部';
  let data, selection, seq = 0, busy = false, timer, page = 0, mood = '';
  const requests = new Map();
  const size = dialog ? 12 : 24;
  const find = selector => $(selector,root);
  root.innerHTML = `<div class="sticker-controls">${uiSearch(dialog?'quickStickerQ':'stickerQ','搜索表情、情绪或场景','')}
    <div class="sticker-lists"></div></div><div class="quick-queries"></div>
    <div class="sticker-results" aria-live="polite"></div>
    <div class="editor-error" role="alert" hidden></div>
    <div class="sticker-actions"><span class="sticker-pages"></span><span class="sticker-target" title="${esc(target)}">${esc(target)}</span>
    <button type="button" class="btn primary sticker-send" disabled>${uiIcon('Send',15)}发送所选</button></div>`;
  const input = find('input'), results = find('.sticker-results'), send = find('.sticker-send'), error = find('.editor-error');
  const eligible = () => {
    const current = currentConv();
    if (!current || current.id !== conv?.id || (dialog && S.composerMode !== 'manual')) return '请重新选择会话';
    if (current.mock !== S.state.wecom.mock) return '发送模式不符';
    if (S.state.wecom.status !== 'connected') return '企微未连接';
    const latest = S.state.skills.find(s=>s.id===skill.id);
    if (!latest?.available) return '图库不可用';
    if (!latest.enabled || !(current.skillIds ?? S.state.defaults.skills).includes(skill.id)) return '技能未启用';
    return '';
  };
  function updateSend() {
    const reason = eligible();
    send.disabled = busy || !selection || !!reason;
    send.innerHTML = uiIcon(busy?'Loader2':'Send',15) + (busy?'发送中':reason || (conv.mock?'模拟发送':'发送所选'));
    send.title = reason || (selection ? `发送「${selection.caption}」到「${target}」` : '请选择表情');
  }
  function draw() {
    if (!data) return;
    if (conv && currentConv()?.id === conv.id) {
      target = convName(currentConv());
      const label = find('.sticker-target');
      label.title = label.textContent = target;
    }
    const favorites = S.state.stickerFavorites || [];
    const byId = new Map(data.images.map(item => [item.id, item]));
    const ids = group === '收藏' ? favorites : group === '最近' ? data.recent : null;
    const pool = ids ? ids.map(id => byId.get(id)).filter(Boolean) : data.images;
    const filtered = mood ? pool.filter(item => item.categories.includes(mood)) : pool;
    const pages = Math.ceil(filtered.length / size);
    page = Math.max(0, Math.min(page, pages - 1));
    const shown = filtered.slice(page * size, (page + 1) * size);
    selection = shown.find(item => item.id === selection?.id);
    find('.sticker-lists').hidden = legacy;
    find('.sticker-lists').innerHTML = legacy ? '' : [['全部','LayoutGrid'],['收藏','Star'],['最近','History']].map(([label,icon]) =>
      `<button type="button" data-group="${label}" aria-pressed="${group===label}" ${!conv && label==='最近'?'disabled':''}>${uiIcon(icon,14)}${label}</button>`).join('');
    find('.quick-queries').innerHTML = legacy ? '' : ['', ...data.categories].map(name =>
      `<button type="button" data-mood="${esc(name)}" aria-pressed="${mood===name}">${esc(name || '不限')}</button>`).join('');
    const empty = input.value.trim() || mood ? '没有符合条件的表情' : group==='收藏' ? '还没有收藏的表情' : group==='最近' ? '当前会话暂无发送记录' : '暂无表情';
    results.innerHTML = !shown.length ? uiEmpty('Smile',empty) : `<div class="sticker-grid">${shown.map((item,i) => {
      const starred = favorites.includes(item.id), label = starred ? '取消收藏' : '收藏';
      const caption = esc(item.caption || item.id);
      return `<div class="sticker-item" data-index="${i}">
        <button class="thumb" type="button" aria-pressed="${selection===item}" title="${caption}"><img src="${esc(stickerSrc(skill,item))}" alt="${caption}" loading="lazy" decoding="async">${uiIcon('CheckCircle2',18)}</button>
        ${legacy?'':`<button class="sticker-star" type="button" aria-pressed="${starred}" aria-label="${label}：${caption}" title="${label}">${uiIcon('Star',15)}</button>`}
        ${dialog?'':`<button type="button" class="cap" title="预览：${caption}">${uiIcon('Eye',13)}<span>${caption}</span></button>`}
      </div>`;
    }).join('')}</div>`;
    results.onclick = async e => {
      const tile = e.target.closest('.sticker-item');
      if (!tile || busy) return;
      const item = shown[Number(tile.dataset.index)];
      error.hidden = true;
      const star = e.target.closest('.sticker-star');
      if (star) {
        if (star.disabled) return;
        star.disabled = true;
        try {
          const result = await api('PUT','/api/stickers/favorite',{id:item.id, favorite:!favorites.includes(item.id)});
          S.state.stickerFavorites = result.favorites;
          refreshStickerBrowsers();
        } catch (e) { error.hidden = false; error.textContent = e.message; }
        finally { star.disabled = false; }
      } else if (e.target.closest('.cap')) showImage(stickerSrc(skill,item));
      else if (e.target.closest('.thumb')) {
        selection = selection === item ? null : item;
        results.querySelectorAll('.thumb').forEach((btn,j) => btn.setAttribute('aria-pressed',shown[j]===selection));
        updateSend();
      }
    };
    const pager = find('.sticker-pages');
    pager.innerHTML = pages > 1 ? `${uiTool('prev','ChevronRight','上一页')}<span title="共 ${filtered.length} 张">${page+1} / ${pages}</span>${uiTool('next','ChevronRight','下一页')}` : `共 ${filtered.length} 张`;
    if (pages > 1) {
      find('[data-action=prev]').disabled = page===0;
      find('[data-action=next]').disabled = page===pages-1;
    }
    updateSend();
  }
  function resetPage(next = 0) {
    page = next;
    selection = null;
    error.hidden = true;
    draw();
    results.scrollTop = 0;
    if (!dialog && root.getBoundingClientRect().top < 0) root.scrollIntoView({block:'start'});
  }
  find('.sticker-lists').onclick = e => {
    const button = e.target.closest('[data-group]');
    if (!button || busy) return;
    group = button.dataset.group;
    mood = '';
    resetPage();
  };
  find('.quick-queries').onclick = e => {
    const button = e.target.closest('[data-mood]');
    if (!button || busy) return;
    mood = button.dataset.mood === mood ? '' : button.dataset.mood;
    resetPage();
  };
  find('.sticker-pages').onclick = e => {
    const button = e.target.closest('button');
    if (button && !busy) resetPage(page + (button.dataset.action==='prev'?-1:1));
  };
  async function load() {
    timer = null;
    if (!root.isConnected) return;
    const token = ++seq;
    const params = new URLSearchParams({q:input.value.trim(),convId:conv?.id || ''});
    try {
      const next = await api('GET',legacy ? `/api/skills/${encodeURIComponent(skill.id)}/search?limit=20&${params}` : '/api/stickers?'+params);
      if (token !== seq || !root.isConnected) return;
      data = next;
      draw();
    } catch (e) {
      if (token !== seq) return;
      results.innerHTML = uiEmpty('AlertCircle',e.message)+'<button type="button" class="btn sm">重试</button>';
      results.querySelector('button').onclick = load;
    }
  }
  input.oninput = () => {
    clearTimeout(timer);
    seq++;
    data = selection = null;
    page = 0;
    updateSend();
    results.innerHTML = uiEmpty('Loader2','正在搜索…');
    timer = setTimeout(load,180);
  };
  send.onclick = async () => {
    if (busy || !selection || eligible()) return;
    if (!dialog && !conv.mock && !confirm(`将所选表情发送到「${target}」？`)) return;
    const id = selection.id;
    busy = input.disabled = true;
    error.hidden = true;
    updateSend();
    try {
      if (legacy) {
        await api('POST',`/api/skills/${encodeURIComponent(skill.id)}/test`,{convId:conv.id,id});
        selection = null;
        draw();
        toast(conv.mock?'已模拟发送':`已发送到「${target}」`,'ok');
        return;
      }
      if (!requests.has(id)) requests.set(id,manualRequestId());
      const r = await api('POST',conversationPath(conv.id,'reply'),{stickerId:id,requestId:requests.get(id)});
      if (!r.message) throw new Error('发送结果未确认，请重试');
      requests.delete(id);
      receiveMessage(r.message);
      selection = null;
      dialog?.close();
      if (r.ok) toast(conv.mock?'已模拟发送':`已发送到「${target}」`,'ok');
      else if (r.message.status !== 'pending') toast(`${r.message.status==='unknown'?'送达未确认':'发送失败'}，请在对话中查看`,'err');
      draw();
    } catch (e) {
      error.hidden = false;
      error.textContent = e instanceof TypeError ? '网络异常，发送结果未确认，请恢复连接后重试' : e.message;
      if (!root.isConnected) toast(error.textContent,'err');
    } finally { busy = input.disabled = false; updateSend(); }
  };
  stickerPickers.set(root,message => {
    if (message) {
      if (conv?.id === message.convId && !timer && !(dialog && busy)) load();
    } else { updateFrequency?.(); draw(); }
  });
  if (dialog) input.focus();
  results.innerHTML = uiEmpty('Loader2','正在加载表情…');
  load();
}
