/** 猜拳：石头剪刀布（botplay 卡片，盲出，不暴露她先出什么）。 */
import { triggerCard } from '../lib/card-bridge.mjs';

export default {
  name: ['猜拳', 'rps'],
  usage: '/猜拳',
  description: '和她猜拳（石头/剪刀/布），出完才揭晓',
  async handler(ctx) {
    return triggerCard(ctx, 'rps');
  },
};
