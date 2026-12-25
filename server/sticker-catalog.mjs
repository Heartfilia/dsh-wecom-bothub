import fs from 'node:fs';
import path from 'node:path';
import { stickerReaction } from './sticker-scenes.mjs';

const pack = path.join(import.meta.dirname, 'stickers');
const otherCharacter = /chatgpt|gpt|claude|gemini|glm|grok|qwen|kimi|双子座|克劳德|通义千问|豆包|智谱/i;
const isHoodie = item => item.collection === 'hoodie' && item.id.startsWith('deepseek-hoodie-');
const isSpecial = item => isHoodie(item) || item.id === 'custom-aojiao';

// 两套索引分别解析自己的图片目录。原图库同步到精选图后，沿用原文件和本地场景词。
export function stickerCatalog(mod, library, tagsFile, usePack) {
  const sources = [];
  const labels = new Map();
  if (usePack) {
    // 共享图库中部分 deepseek-* 实际是其他角色合照，只加载人工核对过的图。
    const reviewed = new Set(JSON.parse(fs.readFileSync(path.join(pack, 'library-ids.json'), 'utf8')));
    const extra = mod.loadLibrary({
      indexFile: path.join(pack, 'index.json'), imagesDir: path.join(pack, 'images'),
      tagsFile, includeCatalogTags: true,
    });
    for (const item of extra.entries) {
      if (isSpecial(item) || !item.id.startsWith('deepseek-')) continue;
      reviewed.add(item.id);
      labels.set(item.reaction, item.id);
    }
    const selected = library.entries.filter(item => reviewed.has(item.id));
    const localIds = new Set(selected.map(item => item.id));
    sources.push({ ...library, entries: selected });
    extra.entries = extra.entries.filter(item => isSpecial(item) || (reviewed.has(item.id) && !localIds.has(item.id)));
    sources.push(extra);
  } else {
    sources.push(library);
  }
  const owners = new Map(sources.flatMap(lib => lib.entries.map(item => [item.id, lib])));
  const entries = sources.flatMap(lib => lib.entries);
  // 专用图可按 ID 预览和投递，但不参加普通关键词搜索、标签匹配、随机抽图。
  const regular = usePack ? sources.map(lib => ({ ...lib, entries: lib.entries.filter(item => !isSpecial(item)) })) : sources;
  const hoodies = entries.filter(isHoodie);

  function get(id) {
    const owner = owners.get(id);
    if (!owner) return null;
    const item = mod.getById(owner, id);
    if (!item?.available) return null;
    const root = fs.realpathSync(owner.imagesDir) + path.sep;
    const file = fs.realpathSync(item.path);
    if (!file.startsWith(root)) throw new Error('表情路径不在技能图库内');
    return { ...item, path: file };
  }

  function reactionIds(text) {
    if (!labels.size) return [];
    const keys = stickerReaction(text) || [];
    const ids = keys.map(key => labels.get(key) || key);
    const exact = labels.get(text);
    if (exact && !ids.includes(exact)) ids.unshift(exact);
    return ids;
  }

  function search(query, tags, limit) {
    // 只有 tag 时也能按场景选图。明确指定角色或情绪时，不回退到无关的随机图。
    const text = (query || tags[0] || '').trim();
    const intent = [query, ...tags].join(' ').trim();
    if (usePack && /卫衣|hoodie/i.test(intent)) {
      const action = intent.replace(/穿|卫衣|hoodie|[\s，、:：-]/gi, '');
      const matches = hoodies.filter(item => item.reaction.includes(action) || action.includes(item.reaction));
      return { total: matches.length, results: matches.slice(0, limit).map(item => get(item.id)).filter(Boolean) };
    }
    if (usePack && otherCharacter.test(intent)) return { total: 0, results: [] };
    if (usePack && stickerReaction(intent)?.includes('傲娇')) {
      const id = labels.get('哼');
      const item = get(id);
      return { total: item ? 1 : 0, results: item ? [item] : [] };
    }
    const ids = reactionIds(text);
    if (ids.length) {
      const filters = (query ? tags : tags.slice(1)).map(tag => ({ tag, ids: reactionIds(tag) }));
      const matches = ids.map(get).filter(item => item &&
        filters.every(f => item.tags.includes(f.tag) || f.ids.includes(item.id)));
      return { total: matches.length, results: matches.slice(0, limit) };
    }
    const groups = regular.map(lib => mod.search(lib, { query, tags, limit }));
    // 原引擎已在各自图库内打散同分项，合并时交替取图，避免同分时只出现旧图。
    const results = groups.flatMap(group => group.results.map((item, rank) => ({ ...item, rank })))
      .sort((a, b) => b.score - a.score || a.rank - b.rank);
    return { total: groups.reduce((n, group) => n + group.total, 0), results: results.slice(0, limit) };
  }

  function stats() {
    const base = mod.libraryStats(library);
    if (sources.length === 1) return base;
    return { ...base, count: entries.length, tags: new Set(entries.flatMap(item => item.tags)).size,
      totalBytes: entries.reduce((n, item) => n + item.bytes, 0),
      animated: entries.filter(item => item.animated).length,
      selfMade: entries.filter(item => item.selfMade).length };
  }

  return { get, entries, search, stats, reactionIds };
}
