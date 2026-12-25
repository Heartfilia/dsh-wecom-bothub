// 只解释 AI 选定的配图意图或工作台搜索词，不监听群消息。具体反应优先于宽泛场景。
// 候选用精选图的短标签或原图库 ID；同一反应内可以轮换，跨反应不混选。
const reactions = [
  [/傲娇|傲骄|嘴硬|口是心非|才没有呢|才不稀罕|才不告诉你|才不是为了你|才不喜欢你|才没想你|才不在乎/, ['傲娇']],
  [/^001$|便宜货|白嫖|砍价|又涨价|涨价梗|还要打折|不要钱啊/, ['便宜货']],
  [/^003$|发的啥|发的什么|这用户发|看不懂你发的|已思考5秒/, ['这用户发的啥啊']],
  [/摸摸头|摸头|摸摸你|拍拍头/, ['deepseek-mo-tou', 'deepseek-xiangxiang-bei-motou']],
  [/抱抱|抱一下|抱一个|抱住|拥抱|贴贴|蹭蹭/, ['deepseek-bao-zhe-pangyu', 'deepseek-baozhe-weiba']],
  [/辛苦了|辛苦啦|辛苦你|心疼|别难过|不哭|别哭|心情不好|难过了|有点难过|好难过|不开心|求安慰|没事的|我陪你|我在呢|哄哄|受委屈/, ['辛苦了', '送你一颗心', 'deepseek-mo-tou', 'deepseek-bao-zhe-pangyu']],
  [/打气|加油|鼓励|你可以的|稳住|你能行/, ['加油', 'deepseek-shuangshou-dianzan']],
  [/多喝热水|好好休息|注意休息|生病了|早日康复/, ['注意休息', '送你一颗心']],
  [/安慰|暖心|comfort/, ['deepseek-bao-zhe-pangyu', '送你一颗心', 'deepseek-mo-tou', '辛苦了', '加油']],
  [/举高高/, ['举高高']],
  [/比心|爱你|爱心|小心心|喜欢你/, ['送你一颗心', 'deepseek-zhayan-bixin', 'deepseek-bixin']],
  [/害羞|脸红|不好意思|捂脸|羞羞/, ['脸红了', 'deepseek-shuangshou-tuo-sai']],
  [/我想要|想要这个|球球了|求求了|拜托啦/, ['我想要', '辛苦了']],
  [/^哼$|哼哼|不理你|生闷气|气鼓鼓/, ['哼', 'deepseek-chayao-gusai', '不想理你']],
  [/夸夸|好厉害|太强了|太牛了|干得漂亮|真棒|点赞|666/, ['deepseek-shuangshou-dianzan', 'deepseek-xiao-fei-yu-tai-bang']],
  [/吃瓜|瓜呢|什么瓜|蹲后续|蹲一个|坐等后续|看戏|看热闹|搬好小板凳/, ['deepseek-chi-xigua', 'deepseek-bao-xigua']],
  [/暗中观察|偷偷看|探头|潜水|窥屏|冒个泡/, ['deepseek-duo-zai-zhuzi-pang', 'deepseek-waitou']],
  [/笑死|笑不活|笑疯|笑喷|笑麻|笑到|绷不住|哈哈|乐死|太好笑|爆笑|大笑|乐了|hhh|^233+$/, ['deepseek-fudu-daxiao', 'deepseek-tuolian-daxiao', 'deepseek-zhangzui-daxiao', 'deepseek-liezui-xiaorong']],
  [/一本正经|胡说八道|模型幻觉|瞎编|已读乱回|胡说什么/, ['deepseek-shuzhi-xiabian']],
  [/失忆|上下文丢失|断片|刚说到哪|忘了说啥/, ['deepseek-shangxiawen-bao-le', 'deepseek-touding-wenhao']],
  [/我吗|叫我|说我呢|我又躺枪|竟是我/, ['我吗']],
  [/好家伙|真的假的|这也行|居然这样|震惊|万万没想到|还能这样/, ['deepseek-zhenjing-zhangzui', 'deepseek-jingya-wenhao']],
  [/让我想想|思考中|加载中|缓冲中|陷入沉思/, ['deepseek-si-kao-yi-miao', 'deepseek-yiwen-zhishou']],
  [/没听懂|没看懂|看不懂|不理解|啊这|啥意思|疑惑|满头问号|喵喵喵|一脸懵/, ['没听懂', 'deepseek-touding-wenhao', '这用户发的啥啊']],
  [/烧脑|脑[子袋]烧|脑子不够用|脑子转不动|cpu烧|cpu干烧|头大|过载|脑袋冒烟/, ['deepseek-xuanyun-liukoushui', 'deepseek-shangxiawen-bao-le']],
  [/好累|累了|好疲惫|累死|累瘫|累趴|人麻了|我麻了|躺平|没电了|摆烂|电量不足|不想动/, ['deepseek-geqian', 'deepseek-pa-zhe-shui-jiao']],
  [/又改需求|需求又改|又要改|加班|不想上班|班味|不想干活|周一了|打工人/, ['拒绝加班', 'deepseek-geqian', '不想理你']],
  [/无语|离谱|服了|我真服|就这|尴尬|汗流浃背|一言难尽|白眼|无话可说|真的会谢|我会谢|栓扣|栓q|救大命/, ['无语', '汗流浃背', '不想理你']],
  [/破防|委屈|大哭|呜呜|想哭/, ['破防了', 'deepseek-da-ku']],
  [/生日快乐|过生日/, ['deepseek-yanhua-shenshou', 'deepseek-ju-meigui-tu-shetou']],
  [/下雨|撑伞|带伞/, ['deepseek-bei-jiao-shui']],
  [/好冷|冻死|冷死|降温了/, ['deepseek-ru-dong', 'deepseek-zuan-beiwo']],
  [/早上好|早安|早呀|早啊|^早$|早哇/, ['deepseek-jushou-dazhaohu', 'deepseek-zhayan-bixin']],
  [/晚安|睡了|好困|困死|睡觉|犯困|打盹/, ['晚安', 'deepseek-pa-zhe-shui-jiao', 'deepseek-bao-jing-shui-jiao']],
  [/吃饭|干饭|开饭|饿了|好饿|吃啥|吃点|午饭|晚饭|夜宵/, ['干饭', 'deepseek-duan-wan-chi-fan']],
  [/喝咖啡|咖啡续命|困成狗|提神/, ['deepseek-zhuo-qian-shui-zhao', 'deepseek-geqian']],
  [/下班|收工|放假啦|跑路了/, ['deepseek-xia-ban-fei-ben', '加油']],
  [/摸鱼|划水|偷懒/, ['deepseek-mo-yu', 'deepseek-toulan']],
  [/收到|明白了|遵命|没问题|安排上|好嘞/, ['deepseek-jingli', 'deepseek-shuangshou-dianzan']],
  [/谢谢|感谢|多谢|谢啦/, ['辛苦了', '送你一颗心']],
  [/干杯|庆祝|好耶|恭喜|撒花/, ['加油', 'deepseek-zhangkai-shuangshou-huanhu']],
  [/你好|嗨呀|打招呼|挥手|在吗|来了来了|^嗨$|hello|^hi$/, ['deepseek-jushou-dazhaohu', 'deepseek-biye-ciallo']],
  [/开玩笑|逗你|整活|调皮|玩笑|搞怪|玩梗|funny/, ['装酷', '吓你一跳', '我真聪明', 'deepseek-duzuo-fadai', 'deepseek-xieyan', 'deepseek-fudu-daxiao']],
  [/接梗|接个梗|接话|接住梗/, ['deepseek-chi-xigua', '我吗', '没听懂', 'deepseek-touding-wenhao', 'deepseek-xieyan']],
  [/吐槽|吐个槽|调侃|sarcasm/, ['无语', '汗流浃背', '不想理你', '拒绝加班', 'deepseek-geqian', 'deepseek-chayao-gusai']],
  [/撒娇|撒个娇|卖个萌|软萌|cute/, ['举高高', '脸红了', '摸摸耳朵', '装乖', '我想要', '卖萌', 'deepseek-mo-tou']],
  [/闲聊|聊天|唠嗑|^chat$/, ['deepseek-jushou-dazhaohu', 'deepseek-waitou', 'deepseek-mo-yu', '装酷', 'deepseek-duzuo-fadai', 'deepseek-biye-ciallo']],
];

export function stickerReaction(query) {
  const text = String(query).normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
  return reactions.find(([pattern]) => pattern.test(text))?.[1];
}

// 候选全部用过时，轮换到最久没用的那张。recent 按最近使用时间倒序排列。
export function chooseSticker(pool, recent) {
  const unused = pool.filter(item => !recent.includes(item.id));
  if (unused.length) return unused[Math.floor(Math.random() * unused.length)];
  return pool.reduce((oldest, item) => recent.indexOf(item.id) > recent.indexOf(oldest.id) ? item : oldest);
}
