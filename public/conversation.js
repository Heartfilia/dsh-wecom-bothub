// 发送过程中允许切换到别的会话或模式。异步任务只持有发起时的草稿。
const composerDrafts = new Map();
function getDraft(id = S.convId, mode = S.composerMode) {
  const key = `${mode}:${id}`;
  if (!composerDrafts.has(key)) composerDrafts.set(key, {
    id, mode, text: '', images: [], queue: Promise.resolve(), jobs: 0, sending: false, requestId: '',
  });
  return composerDrafts.get(key);
}

function appendManualDraft(text) {
  if (!text || !currentConv()) return;
  const draft = getDraft(S.convId, 'manual');
  if (draft.sending) return toast('上一条人工回复发送中，请稍后再填入', 'err');
  draft.text = [draft.text, text].filter(Boolean).join('\n\n');
  draft.requestId = '';
  S.composerMode = 'manual';
  if (S.view === 'chat') renderComposer(); else switchView('chat');
  $('#inp').focus();
  toast('已填入人工回复，尚未发送', 'ok');
}

function updateComposer(draft) {
  if (draft !== getDraft() || !$('#inp')) return;
  const manual = draft.mode === 'manual';
  const conv = currentConv();
  const blocked = manual && conv.mock !== S.state.wecom.mock;
  const dest = !manual ? '仅工作台可见' : blocked ? '当前会话与发送模式不符' : conv.mock ? '仅模拟，不发送到企微' : `发送至 ${convName(conv)}`;
  $('#inp').placeholder = !manual ? '向 Agent 提问…' : conv.mock ? '输入模拟回复…' : '人工回复，发送到企业微信…';
  $('#inp').readOnly = draft.sending;
  $('#btnImg').disabled = draft.sending;
  if ($('#btnStickers')) $('#btnStickers').disabled = draft.sending;
  $('#btnSend').disabled = blocked || draft.sending || !(draft.text.trim() || draft.images.length || draft.jobs);
  $('#btnSend').title = manual ? dest : '向 Agent 提问';
  $('#btnSend').setAttribute('aria-label', $('#btnSend').title);
  $('#composerNote').textContent = [draft.jobs ? '正在处理图片…' : draft.sending ? '发送中…' : '', dest].filter(Boolean).join(' · ');
  $('#composerNote').classList.toggle('internal-note', !manual);
}

function addImages(files) { queueImages(() => files); }
function queueImages(getFiles) {
  const draft = getDraft();
  if (draft.sending) return;
  draft.jobs++;
  updateComposer(draft);
  draft.queue = draft.queue.then(async () => {
    const helper = await clipboardImages;
    for (const file of await getFiles(helper)) {
      if (draft.images.length >= 9) throw new Error('最多添加 9 张图片');
      const image = await helper.imageAttachment(file);
      if (draft.images.reduce((total, img) => total + img.size, image.size) > helper.MAX_TOTAL_BYTES) throw new Error('图片总大小不能超过 20MB');
      draft.images.push(image);
      draft.requestId = '';
    }
  }).catch(e => {
    draft.failedAttachment = true;
    toast(e.message, 'err');
  }).finally(() => {
    draft.jobs--;
    if (draft === getDraft()) renderAttach();
  });
}

function renderAttach() {
  const el = $('#attach'); if (!el) return;
  const draft = getDraft();
  el.innerHTML = draft.images.map((image, i) => `<div class="th"><img src="${esc(image.url)}" alt="待发送图片 ${i + 1}" />${image.gif && draft.mode === 'manual' ? '<span class="gifbadge" title="以 GIF 原文件发送到企业微信">GIF 文件</span>' : ''}<button data-i="${i}" aria-label="移除图片 ${i + 1}" ${draft.sending ? 'disabled' : ''}>×</button></div>`).join('');
  el.querySelectorAll('button').forEach(b => b.onclick = () => {
    draft.images.splice(Number(b.dataset.i), 1);
    draft.requestId = '';
    renderAttach();
  });
  updateComposer(draft);
}

function conversationPath(id, action) {
  return `/api/conversations/${encodeURIComponent(id)}/${action}`;
}

function manualRequestId() {
  return crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
}

async function sendComposer() {
  const draft = getDraft();
  const { id, mode } = draft;
  if (!id || draft.sending) return;
  if (mode === 'manual' && currentConv().mock !== S.state.wecom.mock) return toast('当前会话与发送模式不符', 'err');
  const text = $('#inp').value.trim();
  draft.sending = true;
  draft.failedAttachment = false;
  renderAttach();
  try {
    await draft.queue;
    if (draft.failedAttachment) return;
    const images = draft.images.map(it => it.url);
    if (!text && !images.length) return;
    const payload = { text, images };
    if (mode === 'manual') {
      draft.requestId ||= manualRequestId();
      payload.requestId = draft.requestId;
    }
    const result = await api('POST', conversationPath(id, mode === 'manual' ? 'reply' : 'ask'), payload);
    if (!result.ok && !result.message) throw new Error(result.error || '未能提交消息');
    if (result.message) receiveMessage(result.message);
    if (!result.ok && result.message.status !== 'pending' && (id !== S.convId || S.view !== 'chat' || !historyWindow.follow)) {
      const target = S.state.conversations.find(c => c.id === id);
      toast(`${target ? convName(target) : '人工回复'}：${result.message.status === 'unknown' ? '送达未确认' : '发送失败'}`, 'err');
    }
    draft.text = ''; draft.images = []; draft.requestId = '';
    if (draft === getDraft() && $('#inp')) {
      $('#inp').value = '';
      $('#inp').style.height = 'auto';
    }
  } catch (e) {
    toast(e instanceof TypeError ? '网络异常，草稿已保留。请恢复连接后重试。' : e.message, 'err');
  } finally {
    draft.sending = false;
    if (draft === getDraft()) renderAttach();
  }
}

const retryingMessages = new Set();
function isInternal(m) {
  return m.meta?.internal === true || m.source === 'web' || m.source === 'auto:internal';
}

function mediaURL(url) {
  if (!url.startsWith('/api/media/')) return url;
  return `${BASE}${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(TOKEN)}`;
}

function deliveryStatus(m) {
  if (currentConv()?.mock && m.status === 'ok') return '<span class="tag amber">模拟记录</span>';
  const { sent, total } = m.meta?.delivery || {};
  const count = total > 1 ? ` ${sent || 0}/${total}` : '';
  if (m.status === 'pending' || retryingMessages.has(m.id)) return `<span class="delivery"><span class="spinner"></span>发送中${count}</span>`;
  if (!m.meta?.delivery && m.status !== 'ok') return `<span class="delivery uncertain">${m.status === 'unknown' ? '送达未确认' : '发送失败'}</span>`;
  if (m.status === 'unknown') return `<span class="delivery uncertain" title="${esc(m.error)}">送达未确认${count}</span>
    <button class="retry" data-retry="${m.id}">${uiIcon('RotateCcw',13)}核实后重试</button>`;
  if (m.status === 'error') return `<span class="delivery failed">${sent ? '已发送' + count : '发送失败'}</span>
    <button class="retry" data-retry="${m.id}">${uiIcon('RotateCcw',13)}${sent ? '重试剩余部分' : '重试'}</button>
    ${m.error ? `<span class="delivery-error">${esc(m.error)}</span>` : ''}`;
  return `<span class="delivery">${uiIcon('Check',13)}已发送</span>`;
}

async function retryManual(messageId) {
  const id = S.convId;
  if (retryingMessages.has(messageId)) return;
  const message = S.messages.find(m => m.id === messageId);
  if (!message || !['unknown', 'error'].includes(message.status)) return;
  const payload = { messageId };
  if (message.status === 'unknown') {
    if (!confirm(`「${convName(currentConv())}」可能已收到这条消息。请先在企微核实。\n\n确认尚未收到，重试未确认的部分？`)) return;
    payload.confirmUnknown = true;
  }
  retryingMessages.add(messageId);
  renderTimeline();
  try {
    const result = await api('POST', conversationPath(id, 'retry'), payload);
    if (result.message) receiveMessage(result.message);
    if (!result.ok && !result.message) toast(result.error || '发送失败', 'err');
  } catch (e) { toast(e.message, 'err'); }
  finally {
    retryingMessages.delete(messageId);
    if (id === S.convId && S.view === 'chat') renderTimeline();
  }
}

function handleMessageAction(e) {
  const member = e.target.closest('[data-member]');
  if (member) return openMembers(member.dataset.member);
  const target = e.target.closest('[data-retry],[data-fill]');
  if (!target) return;
  if (target.dataset.retry) return retryManual(Number(target.dataset.retry));
  const message = S.messages.find(m => m.id === Number(target.dataset.fill));
  if (message && isInternal(message) && message.status === 'ok') appendManualDraft(message.content);
}

let historyWindow = {};
async function selectConv(id) {
  if (S.convId !== id) {
    S.convId = id;
    S.messages = []; S.convApprovals = [];
    historyWindow = { id, follow: true, initial: true };
  }
  switchView('chat'); renderConvList();
  await loadConv();
}

// 在请求已经发出之后收到的实时帧优先，避免旧快照回滚消息状态。
function mergeSnapshot(live, snapshot, previous) {
  const result = new Map(live.map(m => [m.id, m]));
  for (const m of snapshot) {
    if (result.get(m.id) === previous.get(m.id)) result.set(m.id, m);
  }
  return [...result.values()];
}

async function loadConv(older = false) {
  const view = historyWindow;
  if (!view.id || (older && (view.loading || !view.hasMore))) return;
  const previous = new Map(S.messages.map(m => [m.id, m]));
  const approvals = new Map(S.convApprovals.map(a => [a.id, a]));
  const conv = currentConv();
  const latest = S.messages.at(-1)?.id;
  const names = view.names;
  let before = older ? S.messages[0]?.id : null;
  const ticket = view.loading = {};
  view.error = false;
  updateHistoryButton();
  try {
    const pages = [], decisions = [];
    let page, first;
    do {
      const path = conversationPath(view.id, 'messages?limit=40' + (before ? `&before=${before}` : ''));
      page = await api('GET', path);
      if (view !== historyWindow || ticket !== view.loading) return;
      first ||= page;
      decisions.push(...(page.approvals || []));
      const earliest = page.messages[0]?.id;
      if (!earliest || (before && earliest >= before)) break;
      pages.push(...page.messages);
      before = earliest;
    } while (!older && latest && page.hasMore && before > latest);

    if (older || !previous.size || before <= S.messages[0]?.id) view.hasMore = !!page.hasMore;
    if (conv && first.conversation && conv === currentConv() && !older) Object.assign(conv, first.conversation);
    if (!older && view.names === names) view.names = first.names || {};
    S.messages = mergeSnapshot(S.messages, pages, previous).sort((a, b) => a.id - b.id);
    S.convApprovals = mergeSnapshot(S.convApprovals, decisions, approvals);
    view.initial = false;
    renderConvList();
    if (S.view === 'chat') {
      updateHistoryButton();
      if (!older) renderChatHead();
      renderTimeline({ prepend: older });
    }
  } catch (e) {
    if (view !== historyWindow || ticket !== view.loading) return;
    view.error = older ? 'older' : 'latest';
    toast(`聊天记录加载失败：${e.message}`, 'err');
  } finally {
    if (view === historyWindow && view.loading === ticket) {
      view.loading = null;
      updateHistoryButton();
      updateReadPosition();
    }
  }
}

function updateHistoryButton() {
  const { hasMore, loading, error } = historyWindow;
  const button = $('#loadOlder');
  button.hidden = !hasMore && !error;
  button.disabled = !!loading;
  button.textContent = loading ? '加载中…' : error ? '重新加载消息' : '加载更早消息';
}

function atBottom() {
  const el = $('#timeline');
  return el.scrollHeight - el.scrollTop - el.clientHeight < 3;
}

function updateReadPosition() {
  const view = historyWindow;
  if (!S.state || !view.id || S.view !== 'chat') return;
  const c = currentConv(), latest = $('#latestMessages');
  if (!c) return;
  view.follow = atBottom();
  latest.hidden = view.follow || !S.messages.length;
  if (!latest.hidden) latest.innerHTML = `${uiIcon('ArrowDown',14)}${c.unread ? `${c.unread} 条未读` : '回到最新'}`;
  clearTimeout(view.readTimer);
  if (!view.follow || !c.unread || view.loading || view.initial || view.error || view.reading) return;
  view.readTimer = setTimeout(async () => {
    if (view !== historyWindow || S.view !== 'chat' || document.hidden || !atBottom() || view.loading || view.error || !$('#timeline').clientHeight) return;
    if (S.convOpen && matchMedia('(max-width: 680px)').matches) return;
    const through = S.messages.at(-1)?.id;
    if (!through || through <= (view.readThrough || 0)) return;
    view.reading = true;
    try {
      const result = await api('POST', conversationPath(view.id, 'read'), { through });
      view.readThrough = through;
      if (view === historyWindow && currentConv() === c && S.messages.at(-1)?.id === through) {
        c.unread = result.conversation?.unread ?? result.unread ?? 0;
        renderConvList();
      }
    } catch { /* 下一次可见或重连时再次同步 */ }
    finally {
      view.reading = false;
      if (view === historyWindow && S.messages.at(-1)?.id > through) updateReadPosition();
    }
  }, 220);
}

function initTimeline() {
  $('#tlInner').onclick = handleMessageAction;
  $('#loadOlder').onclick = () => loadConv(historyWindow.error !== 'latest');
  $('#timeline').onscroll = updateReadPosition;
  $('#latestMessages').onclick = () => { $('#timeline').scrollTop = $('#timeline').scrollHeight; updateReadPosition(); };
  document.addEventListener('visibilitychange', updateReadPosition);
  const resize = new ResizeObserver(() => {
    if (S.view !== 'chat' || !$('#timeline').clientHeight) return;
    if (historyWindow.follow) $('#timeline').scrollTop = $('#timeline').scrollHeight;
    updateReadPosition();
  });
  resize.observe($('#tlInner'));
  resize.observe($('#timeline'));
}
