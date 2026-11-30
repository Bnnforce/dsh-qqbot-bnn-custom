/**
 * /结缘 —— 打开结缘卡片
 *
 * 卡片逻辑在 `botplay/pairing.mjs`（与其它玩法一致：命令只是入口，薄壳）。
 *
 * ⚠️ 命令上下文的群号字段是 `ctx.caps.peerId`（不是 `ctx.event.peerId`），
 *    这里用 `lib/pure/card-kit.mjs` 里验证过的 `fireCard`。
 */
import { fireCard } from '../lib/pure/card-kit.mjs';

export default {
  name: ['结缘', 'yuanfen', 'pairing'],
  description: '抽一个本群群友结缘：一人一天一次，按缘分档位给积分',
  usage: '/结缘',

  async handler(ctx) {
    // 首选：发结缘卡
    if (await fireCard(ctx, 'pairing')) return '';

    // 降级：卡片系统不可用时给文字说明
    const md = [
      '## 💞 结缘',
      '',
      '今天还空着。要试试看，本群谁和你有缘吗？',
      '',
      '> 一人一天一次，抽到谁算谁。',
      '> 缘分当天有效，明天可以再结。',
      '',
      '（卡片版发不出来，先看这个说明）',
    ].join('\n');

    const caps = ctx?.caps ?? ctx;
    if (typeof caps?.markdown === 'function') {
      try {
        const ok = await caps.markdown(md);
        if (ok) return '';
      } catch { /* 落到返回文本 */ }
    }
    return md;
  },
};
