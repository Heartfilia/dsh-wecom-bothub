/**
 * 技能运行层：技能元数据在 SQLite，具体能力按 kind 挂载到 DSH Agent。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { store, bus, log, isMockConversation } from './store.mjs';
import { channel } from './channel.mjs';
import { sendImage as sendOutboundImage } from './outbound.mjs';
import { stickerCatalog } from './sticker-catalog.mjs';
import { chooseSticker } from './sticker-scenes.mjs';

export const DAFEIYU_SKILL_ID = 'sk_dafeiyu_stickers';
const DEFAULT_DAFEIYU_HOME = path.join(import.meta.dirname, '..', 'optional', 'dafeiyu-stickers');
const libraryCache = new Map();
export const stickerIntervals = { off: 0, rare: 5, normal: 3, active: 1 };
const sendingStickers = new Set();

export function stickerAllowed(conv, turn) {
  const frequency = conv.stickerFrequency || store.getSetting('stickerFrequency', 'normal');
  const interval = stickerIntervals[frequency];
  return !!(turn && interval && conv.autoReply && store.getSetting('autoReply', true)
    && store.stickerIntervalReached(conv.id, turn, interval));
}

export function ensureSkills() {
  const root = path.resolve(process.env.DAFEIYU_STICKERS_HOME || DEFAULT_DAFEIYU_HOME);
  let skill = store.getSkill(DAFEIYU_SKILL_ID);
  let defaults = store.getSetting('defaultSkills', null);
  // 兼容开发早期 saveSkill 未保留种子 id 产生的行，迁移绑定后移除重复项。
  const legacy = !skill && store.listSkills().find((s) => s.kind === 'stickers' && s.path && path.resolve(s.path) === root);
  if (legacy) {
    skill = store.saveSkill({ ...legacy, id: DAFEIYU_SKILL_ID, path: root, builtin: true });
    if (Array.isArray(defaults)) {
      defaults = defaults.map((id) => id === legacy.id ? DAFEIYU_SKILL_ID : id);
      if (!defaults.length) defaults.push(DAFEIYU_SKILL_ID);
      store.setSetting('defaultSkills', [...new Set(defaults)]);
    }
    for (const conv of store.listConversations()) {
      if (Array.isArray(conv.skillIds) && conv.skillIds.includes(legacy.id)) {
        store.setConversationSettings(conv.id, { skillIds: conv.skillIds.map((id) => id === legacy.id ? DAFEIYU_SKILL_ID : id) });
      }
    }
    store.deleteSkill(legacy.id);
  }
  if (!skill && fs.existsSync(path.join(root, 'data', 'index.json'))) {
    skill = store.saveSkill({
      id: DAFEIYU_SKILL_ID,
      name: '本地表情包',
      description: '按情绪、场景或自然语言检索本地表情，并在企微对话中发送原图。',
      kind: 'stickers', path: root, enabled: true, builtin: true,
      config: { tool: 'send_dafeiyu_sticker' },
    });
    log('info', '技能已接入：本地表情包');
  }
  if (!Array.isArray(defaults) && skill) store.setSetting('defaultSkills', [skill.id]);
  bus.emit('skills');
}

export function defaultSkillIds() {
  const ids = store.getSetting('defaultSkills', []);
  return Array.isArray(ids) ? ids.filter((id) => !!store.getSkill(id)) : [];
}

export function setDefaultSkillIds(ids) {
  const valid = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => !!store.getSkill(id)))];
  store.setSetting('defaultSkills', valid);
  bus.emit('skills');
  return valid;
}

export function enabledSkillsFor(conv) {
  const ids = Array.isArray(conv?.skillIds) ? conv.skillIds : defaultSkillIds();
  return ids.map((id) => store.getSkill(id)).filter((s) => s?.enabled && fs.existsSync(s.path));
}

async function loadStickerLibrary(skill) {
  const root = path.resolve(skill.path);
  const indexFile = path.join(root, 'data', 'index.json');
  const stat = fs.statSync(indexFile);
  const key = `${skill.id}:${stat.mtimeMs}:${stat.size}`;
  const cached = libraryCache.get(root);
  if (cached?.key === key) return cached.catalog;
  const mod = await import(pathToFileURL(path.join(root, 'src', 'search.mjs')).href);
  const tagsFile = path.join(root, 'data', 'tags.json');
  const library = mod.loadLibrary({ indexFile, tagsFile, imagesDir: path.join(root, 'data', 'images') });
  const catalog = stickerCatalog(mod, library, tagsFile, skill.id === DAFEIYU_SKILL_ID && fs.existsSync(path.join(import.meta.dirname, 'stickers', 'index.json')));
  libraryCache.set(root, { key, catalog });
  return catalog;
}

export async function listSkillsWithStatus() {
  return Promise.all(store.listSkills().map(async (skill) => {
    const base = { ...skill, available: false, stats: null, error: '' };
    if (skill.kind !== 'stickers') return { ...base, available: true };
    try {
      const catalog = await loadStickerLibrary(skill);
      return { ...base, available: true, stats: catalog.stats() };
    } catch (e) { return { ...base, error: e.message }; }
  }));
}

export async function searchStickers(skillId, { query = '', tags = [], limit = 8 } = {}) {
  const skill = store.getSkill(skillId);
  if (!skill || skill.kind !== 'stickers') throw new Error('表情技能不存在');
  const catalog = await loadStickerLibrary(skill);
  const result = catalog.search(String(query || ''), tags, Math.min(20, Math.max(1, Number(limit) || 8)));
  return {
    total: result.total,
    images: result.results.map((item) => ({
      id: item.id, caption: item.caption, tags: item.tags, mime: item.mime,
      width: item.width, height: item.height, bytes: item.bytes, animated: !!item.animated,
    })),
  };
}

const moods = {
  开心: ['开心', '得意', '庆祝', '点赞'], 搞笑: ['搞笑', '开玩笑', '接梗'],
  委屈: ['委屈', '难过', '破防了'], 吐槽: ['吐槽', '无语', '敷衍'],
  生气: ['生气', '拒绝'], 疑惑: ['疑惑', '震惊'], 安慰: ['安慰', '加油', '比心', '辛苦了', '摸摸头', '抱抱'],
  撒娇: ['撒娇', '卖萌', '害羞'], 傲娇: ['傲娇', '嘴硬', '哼'],
  吃瓜: ['吃瓜', '西瓜', '看戏', '围观'], 日常: ['打招呼', '吃饭', '睡觉', '摸鱼', '工作', '闲聊', '学习', '教学'],
};

export async function stickerGallery(skillId, query = '') {
  const skill = store.getSkill(skillId);
  if (!skill || skill.kind !== 'stickers') throw new Error('表情技能不存在');
  const catalog = await loadStickerLibrary(skill);
  const text = query.trim().toLowerCase();
  const matches = text ? catalog.search(text, [], catalog.entries.length).results.map(item => item.id) : [];
  const ranked = new Map(matches.map((id, i) => [id, i]));
  const groups = Object.entries(moods).map(([name, tags]) => ({ name, tags, ids:new Set(tags.flatMap(catalog.reactionIds)) }));
  const images = [];
  for (const entry of catalog.entries) {
    const { id, caption, tags = [], scene, reaction, collection, animated } = entry;
    const desc = [caption, scene, reaction, ...tags].join(' ');
    const categories = collection === 'hoodie' ? ['卫衣'] : groups.filter(group => group.ids.has(id) ||
      group.tags.some(tag => tags.includes(tag) || scene === tag || (group.name === '吃瓜' && desc.includes(tag)))).map(group => group.name);
    if (text && !ranked.has(id) && ![id, desc, ...categories].join(' ').toLowerCase().includes(text)) continue;
    if (catalog.get(id)) images.push({ id, caption, tags, categories, animated: !!animated });
  }
  if (text) images.sort((a, b) => (ranked.get(a.id) ?? Infinity) - (ranked.get(b.id) ?? Infinity));
  return { images, categories: [...Object.keys(moods), '卫衣'] };
}

async function pickSticker(skill, convId, { query = '', tag = '', id = '', caption } = {}) {
  const catalog = await loadStickerLibrary(skill);
  // send_meme 已选定一张图，不能再用关键词随机挑另一张。
  if (caption !== undefined) {
    const matches = catalog.entries.filter((item) => item.caption === caption);
    if (matches.length !== 1 || !matches[0].id) throw new Error('本地图库没有唯一匹配的表情');
    id = matches[0].id;
  }
  if (id) {
    const item = catalog.get(id);
    if (!item?.available) throw new Error('找不到这张表情或图片尚未同步');
    return item;
  }
  const { results } = catalog.search(String(query || ''), tag ? [String(tag)] : [], 12);
  if (!results.length) throw new Error('没有匹配的表情，换个关键词试试');
  const best = results.filter(item => !results[0].score || item.score >= results[0].score * 0.75);
  const selected = catalog.get(chooseSticker(best, store.recentStickers(convId)).id);
  if (!selected) throw new Error('图片尚未同步');
  return selected;
}

export async function stickerImage(skillId, id) {
  const skill = store.getSkill(skillId);
  if (!skill || skill.kind !== 'stickers') throw new Error('表情技能不存在');
  const catalog = await loadStickerLibrary(skill);
  const item = catalog.get(id);
  if (!item?.available) throw new Error('图片不存在');
  return { path: item.path, mime: item.mime || 'application/octet-stream' };
}

async function readStickerForWeCom(filePath, sourceMime) {
  if (sourceMime !== 'image/webp' || process.platform !== 'darwin') {
    return { buffer: await fs.promises.readFile(filePath), mime: sourceMime };
  }
  // 企微图片消息对 JPG/PNG/GIF 的兼容性最稳；静态 WebP 用 macOS 原生 sips 无损转 PNG。
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dafeiyu-sticker-'));
  const output = path.join(tempDir, 'sticker.png');
  try {
    await promisify(execFile)('/usr/bin/sips', ['-s', 'format', 'png', filePath, '--out', output], { timeout: 15_000 });
    return { buffer: await fs.promises.readFile(output), mime: 'image/png' };
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

const skipped = { skipped: true, message: '本轮不配图。只用文字自然回答，不要再次尝试发图或提及发送状态。' };

export async function sendAutoSticker(conv, args, { signal, turn, rotated = false } = {}) {
  signal?.throwIfAborted();
  if (!conv || sendingStickers.has(conv.id) || !stickerAllowed(conv, turn)) return skipped;
  sendingStickers.add(conv.id);
  try { return await sendSticker(DAFEIYU_SKILL_ID, conv, args, { signal, turn, rotated }); }
  finally { sendingStickers.delete(conv.id); }
}

export async function stickerPayload(skillId, conv, args, signal) {
  signal?.throwIfAborted();
  const skill = enabledSkillsFor(conv).find((s) => s.id === skillId && s.kind === 'stickers');
  if (!skill) throw new Error('当前会话未启用表情包技能');
  const item = await pickSticker(skill, conv.id, args);
  const filePath = item.path;
  const sourceMime = item.mime || (filePath.endsWith('.gif') ? 'image/gif' : filePath.endsWith('.webp') ? 'image/webp' : 'image/png');
  const { buffer, mime } = await readStickerForWeCom(filePath, sourceMime);
  signal?.throwIfAborted();
  if (buffer.length > 20 * 1024 * 1024) throw new Error('表情图片超过 20MB，无法发送');
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  return { item, dataUrl, mime, bytes: buffer.length };
}

export async function sendSticker(skillId, conv, args = {}, { signal, turn, rotated = false } = {}) {
  const { item, dataUrl, mime, bytes } = await stickerPayload(skillId, conv, args, signal);
  signal?.throwIfAborted();
  if (turn) {
    const current = store.getConversation(conv.id);
    if (!current || !stickerAllowed(current, turn) || !enabledSkillsFor(current).some(s => s.id === skillId)) return skipped;
    const recent = store.recentStickers(conv.id);
    if (recent[0] === item.id || (!rotated && (args.id || args.caption) && recent.includes(item.id))) return skipped;
  }
  const mock = isMockConversation(conv.id);
  if (channel.mock && !mock) throw new Error('模拟模式不能向正式会话发送图片');
  const sent = mock ? true : await sendOutboundImage(conv, dataUrl, { signal });
  if (!sent) throw new Error('企微发送通道未连接');
  store.addMessage({
    convId: conv.id, role: 'assistant', content: '', source: 'auto:skill', images: [dataUrl],
    meta: { skillId, stickerId: item.id, stickerTurn: turn, caption: item.caption, tags: item.tags, mock },
  });
  log('info', `${mock ? 'mock ' : ''}技能发图 → ${conv.id} · ${item.id}（${mime}，${bytes} 字节）`);
  return { id: item.id, caption: item.caption, tags: item.tags, mime, animated: !!item.animated, bytes, mock };
}

export async function runStickerTool(conv, args = {}, { signal, turn } = {}) {
  try {
    const image = await sendAutoSticker(conv, args, { signal, turn });
    if (image.skipped) return { ...image, ok:false };
    return { ok: true, ...image, message: image.mock ? `已在 mock 会话记录表情「${image.caption}」，没有向真实企微联系人外发。` : `已发送表情「${image.caption}」。图片已经发出，不要再用文字描述成“准备发送”。` };
  } catch (e) {
    signal?.throwIfAborted();
    log('warn', `表情技能调用失败（${conv.id}）:`, e.message);
    return { ok: false, message: `表情发送失败：${e.message}。请换成文字自然回应，不要假装已经发图。` };
  }
}

export function skillInstructions(conv) {
  const skills = enabledSkillsFor(conv);
  const sections = [];
  if (skills.some((s) => s.kind === 'stickers')) {
    sections.push(`【技能：本地表情包】
根据会话语境只使用当前已接入图库中的图片。
用户明确要表情时可直接调用 send_dafeiyu_sticker。闲聊、开玩笑、接梗、吐槽、安慰、撒娇时，看上下文判断配图是否比纯文字更贴切；合适才发，无需征求确认。
- query 写你要表达的回应，例如闲聊「早上好」、开玩笑「笑不活了」、接梗「前排吃瓜」、吐槽「脑子烧了」、安慰「辛苦了」、撒娇「举高高」。对方真的难过或疲惫时先共情，别拿对方的遭遇开玩笑。
- 表情发送和图库查询为开放权限，不需要审批或审批白名单。企微发图优先用 send_dafeiyu_sticker；它成功后不要再调用 send_meme 或输出表情标记。
- 如果使用 send_meme，请在回复中保留一个候选的原始 [表情: 描述] 标记。不要编造或改写描述。
- 不要每条回复都发，每轮最多一张；连续对话注意变化，不要总发同一种情绪。
- 技术问答、严肃问题、故障排查、审批和失败场景不要强行配图。
- 工具成功才表示图片已发送；不要在正文里贴本地路径或编造图片链接。发图后用一句话自然接住了事。`);
  }
  return sections.join('\n\n');
}
