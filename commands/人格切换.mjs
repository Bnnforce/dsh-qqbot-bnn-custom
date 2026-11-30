/** 人格切换：打开人格选择卡片（botplay 卡片，只影响当前群）。 */
import { triggerCard } from '../lib/card-bridge.mjs';

export default {
  name: ['人格切换', '切换人格'],
  usage: '/人格切换',
  description: '换她在这个群的人格（只影响本群，5 分钟内不能重复切）',
  async handler(ctx) {
    return triggerCard(ctx, 'persona-switch');
  },
};
