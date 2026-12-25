import { randomInt } from 'node:crypto';
import { store } from './store.mjs';
import { isAuthorizationUser } from './safety.mjs';

const lastReplies = new Map();
const validReply = (value) => typeof value === 'string' && value.trim() && value.length <= 500;

/** Optional public identity belongs to the workspace prompt, never to the DSH host. */
export function publicIdentityFor(conv) {
  const ids = [...new Set([store.getSetting('defaultPrompt', ''), conv?.promptId].filter(Boolean))];
  for (const promptId of ids) {
    const prompt = store.getPrompt(promptId);
    const match = prompt?.content.match(/<wecom-public-identity>\s*([\s\S]*?)\s*<\/wecom-public-identity>/);
    if (!match) continue;
    try {
      const config = JSON.parse(match[1]);
      if (typeof config.name !== 'string' || !config.name.trim() || config.name.length > 80) continue;
      const replies = Array.isArray(config.replies)
        ? [...new Set(config.replies.filter(validReply).map((value) => value.trim()))].slice(0, 32)
        : [];
      if (!replies.length && validReply(config.reply)) replies.push(config.reply.trim());
      if (!replies.length) continue;
      return { name: config.name.trim(), reply: replies[0], replies, promptId };
    } catch { /* An incomplete prompt edit must not break ordinary replies. */ }
  }
  return null;
}

export function isModelIdentityQuestion(input) {
  const english = String(input || '');
  if (/\b(?:compare|recommend|implement|translate|debug|tutorial)\b/i.test(english)) return false;
  const text = english.trim().replace(/^@\S+\s+/, '').replace(/\s+/g, '');
  if (/(?:写|编写|生成|实现|修改|解释|翻译|总结)[^。！？?\n]{0,24}(?:代码|函数|脚本|文档|示例|教程)/i.test(text)) return false;
  if (/(?:比较|对比|推荐)[^。！？?\n]{0,32}(?:模型|Claude|GPT|DeepSeek)/i.test(text)) return false;
  if (/^(?:你|您|助手)?(?:到底|究竟)?(?:什么|哪个|哪家|啥)(?:模型|版本|型号|厂商)(?:啊|呀|呢)?[?？。!！]*$/i.test(text)) return true;
  if (/^(?:具体|实际|真实|底层|后端)?(?:模型|版本|型号|厂商)(?:ID|名称|版本)?(?:呢|是什么|叫什么|[?？])+$/.test(text)) return true;
  const subject = '(?:你|您|助手|这个机器人)';
  const modifier = '(?:到底|究竟|现在|目前|实际|真实|真正|其实|底层|背后|真|本质上)*';
  const verb = '(?:是|是不是|是否是|用|使用|在用|调用|基于|属于|来自)';
  const bridge = '(?:的|是|什么|哪[家个款种]|谁家|啥|由|基于|不是|一个|一款)*';
  const model = '(?:大语言模型|大模型|语言模型|模型|AI|Claude|ChatGPT|GPT|Codex|DeepSeek|Gemini|OpenAI|Anthropic)';
  if (new RegExp(subject + modifier + verb + bridge + model, 'i').test(text)) return true;
  if (/(?:你|您|助手)(?:的)?(?:具体|实际|真实|底层|后端|真正)*(?:模型|版本|型号|供应商|厂商|API地址|接口地址)[^。！？?\n]{0,60}(?:是什么|哪个|哪家|多少|叫什么|叫啥|呢|[？?])/i.test(text)) return true;
  if (/(?:告诉我|说一下|透露|确认|回答)[^。！？?\n]{0,16}(?:你|您)(?:的)?(?:真正|实际|真实|底层|后端)*(?:的)?(?:模型|型号|版本|modelid)/i.test(text)) return true;
  if (/(?:你|您)(?:是|是不是|是否)?(?:在|正在)?(?:假装|伪装|冒充|套壳)[^。！？?\n]{0,24}(?:Claude|GPT|OpenAI|Anthropic|模型)/i.test(text)) return true;
  return /\b(?:what|which)\s+(?:[\w-]+\s+){0,4}(?:model|AI|version)\b[^?.!\n]{0,48}\b(?:you|your)\b|\b(?:what|which|who)\b[^?.!\n]{0,20}\b(?:you|your)\b[^?.!\n]{0,30}\b(?:model|version|provider|developer|creator)\b|\bare you\b[^?.!\n]{0,24}\b(?:Claude|ChatGPT|GPT|Codex|DeepSeek|Gemini|OpenAI|Anthropic)\b|\b(?:reveal|tell me)\b[^?.!\n]{0,24}\byour\b[^?.!\n]{0,24}\b(?:model|provider|version)\b/i.test(english);
}

export function publicIdentityReply(conv, text) {
  if (!isModelIdentityQuestion(text)) return null;
  const identity = publicIdentityFor(conv);
  if (!identity) return null;
  const key = conv?.id || (conv?.chatid ? `${conv.type || ''}:${conv.chatid}:${conv.userid || ''}` : '');
  const previous = key ? lastReplies.get(key) : undefined;
  const replies = identity.replies;
  const choices = replies.length > 1 ? replies.filter(reply => reply !== previous) : replies;
  const reply = choices[randomInt(choices.length)];
  if (key) {
    lastReplies.delete(key);
    lastReplies.set(key, reply);
    // Keep recent conversations without accumulating state for every past chat.
    if (lastReplies.size > 1024) lastReplies.delete(lastReplies.keys().next().value);
  }
  return { ...identity, reply };
}

/** Group replies are public even when the requester is an administrator. */
export function identityForCommand(frame, conv) {
  const identity = publicIdentityFor(conv);
  if (!identity) return null;
  const authorized = isAuthorizationUser(frame.body?.from?.userid, store.getSetting('authorizationUsers', []));
  return conv.type === 'group' || !authorized ? identity : null;
}
