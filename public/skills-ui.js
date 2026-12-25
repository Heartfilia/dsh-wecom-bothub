let skillSaving = false;
const stickerSrc = (skill, item) => `${BASE}/api/skills/${encodeURIComponent(skill.id)}/images/${encodeURIComponent(item.id)}?token=${encodeURIComponent(TOKEN)}`;

function renderSkills() {
  if (S.view !== 'skills') return;
  const page = $('#skillsPage'), list = S.state.skills || [], defaults = S.state.defaults.skills || [], c = currentConv();
  const local = Array.isArray(c?.skillIds), active = local ? c.skillIds : defaults;
  const selected = list.find(s=>s.kind==='stickers');
  page.innerHTML = `<header class="models-heading"><h2>技能管理</h2>${c ? `<div class="scope-label">${uiIcon('MessageSquare')}${esc(convName(c))}${local?'<button class="btn sm" id="followSkills">恢复跟随全局</button>':'<small>跟随全局</small>'}</div>`:''}</header>
    ${list.length?`<div class="skill-line table-label"><span>技能</span><span>全局开关</span><span>默认启用</span><span>当前会话</span></div>`:uiEmpty('Sparkles','尚未接入技能')}
    ${list.map((s,i)=>{
      const info=s.kind==='stickers' && s.stats ? `${s.stats.count} 张表情 · ${s.stats.animated} 张动图 · ${s.stats.tags} 个标签` : s.description;
      return `<article class="skill-line" data-skill="${i}"><div class="skill-main"><span class="model-symbol">${uiIcon(s.kind==='stickers'?'Smile':'Sparkles',19)}</span>
        <div class="entry-main"><div class="entry-title">${esc(s.name)}${!s.available?'<span class="tag red">不可用</span>':!s.enabled?'<span class="tag">已停用</span>':''}</div>
        <details class="resource-info"><summary>${esc(info)}${uiIcon('ChevronDown',13)}</summary><div>${esc(s.error || s.path)}${s.config?.license?`<br>${esc(s.config.source)} · ${esc(s.config.license)} · 仅限非商用并保留署名`:''}</div></details></div></div>
        <div><span>全局开关</span>${uiSwitch('skillGlobal'+i,s.name+'全局开关',s.enabled,skillSaving)}</div>
        <div><span>默认启用</span>${uiSwitch('skillDef'+i,s.name+'默认启用',defaults.includes(s.id),skillSaving||!s.enabled||!s.available)}</div>
        <div><span>当前会话</span>${uiSwitch('skillHere'+i,s.name+'当前会话',active.includes(s.id),skillSaving||!c||!s.enabled||!s.available)}</div></article>`;
    }).join('')}
    <h3 class="gallery-heading">DSH 技能</h3><div id="dshSkillList" class="dsh-skill-list"><p class="hint">正在读取 DSH 技能…</p></div>
    ${selected?'<h3 class="gallery-heading">表情图库</h3>':''}<section id="skillPreview"></section>`;
  async function save(path,body,message) {
    if(skillSaving)return;
    skillSaving=true;
    await runUI(async()=>{
      try { await api('POST',path,body);await loadState();toast(message,'ok'); }
      finally { skillSaving=false;renderSkills(); }
    });
  }
  const bind = ids => save(`/api/conversations/${encodeURIComponent(c.id)}/skills`,{ids},ids?'当前会话技能已更新':'已恢复跟随全局');
  const toggle = (ids,id) => ids.includes(id)?ids.filter(v=>v!==id):[...ids,id];
  loadDshSkills();
  if(local) $('#followSkills').onclick=()=>bind(null);
  list.forEach((s,i)=>{
    $('#skillGlobal'+i).onclick=()=>save(`/api/skills/${s.id}/toggle`,{enabled:!s.enabled},s.enabled?'技能已停用':'技能已启用');
    $('#skillDef'+i).onclick=()=>save('/api/skills/defaults',{ids:toggle(defaults,s.id)},'默认技能已更新');
    $('#skillHere'+i).onclick=()=>bind(toggle(active,s.id));
  });
  if(!selected)return;
  if(!selected.available) $('#skillPreview').innerHTML=uiEmpty('AlertCircle','图库暂不可用');
  else renderStickerGallery(selected,c);
}


// ---------- DSH 宿主技能 ----------
let dshSkills = null, dshSkillEnabled = null;

async function loadDshSkills() {
  const box = $('#dshSkillList');
  if (!box) return;
  try {
    const result = await api('GET', '/api/skills/dsh');
    dshSkills = result.items || [];
    dshSkillEnabled = result.enabled;
  } catch (e) {
    box.innerHTML = `<p class="hint">读取 DSH 技能失败：${esc(e.message)}</p>`;
    return;
  }
  renderDshSkills();
}

function renderDshSkills() {
  const box = $('#dshSkillList');
  if (!box) return;
  if (!dshSkills?.length) {
    box.innerHTML = '<p class="hint">当前 DSH 没有可用技能，或插件不在 DSH 内运行。</p>';
    return;
  }
  const isOn = (name) => !dshSkillEnabled || dshSkillEnabled.includes(name);
  box.innerHTML = dshSkills.map((s, i) => `<div class="dsh-skill">
      <div class="skill-main"><span class="model-symbol">${uiIcon('Sparkles',18)}</span>
        <div class="entry-main"><div class="entry-title">${esc(s.name)}</div><div class="hint">${esc(s.description || s.source || '')}</div></div></div>
      ${uiSwitch('dshSkillSw' + i, s.name, isOn(s.name))}
    </div>`).join('');
  dshSkills.forEach((s, i) => {
    const sw = $('#dshSkillSw' + i);
    if (sw) sw.onclick = () => toggleDshSkill(s.name);
  });
}

async function toggleDshSkill(name) {
  const all = dshSkills.map((s) => s.name);
  const enabled = dshSkillEnabled ? [...dshSkillEnabled] : [...all];
  const next = enabled.includes(name) ? enabled.filter((n) => n !== name) : [...enabled, name];
  try {
    const result = await api('POST', '/api/skills/dsh', { enabled: next.length === all.length ? null : next });
    dshSkillEnabled = result.enabled;
    renderDshSkills();
    toast(result.enabled ? `已启用 ${result.enabled.length} 个 DSH 技能` : '已允许全部 DSH 技能', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}
