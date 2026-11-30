/** 来张图：从美图库随机发一张（botplay 卡片）。 */
import { triggerCard } from '../lib/card-bridge.mjs';

export default {
  name: ['来张图', '随机图'],
  usage: '/来张图',
  description: '随机发一张图（图库里有什么发什么）',
  async handler(ctx) {
    return triggerCard(ctx, 'random-image');
  },
};
