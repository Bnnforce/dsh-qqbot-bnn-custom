/** 抽签：抽一签看吉凶（botplay 卡片，可再来一签）。 */
import { triggerCard } from '../lib/card-bridge.mjs';

export default {
  name: ['抽签', '运势'],
  usage: '/抽签',
  description: '抽一签看今天的吉凶（可再来一签）',
  async handler(ctx) {
    return triggerCard(ctx, 'fortune');
  },
};
