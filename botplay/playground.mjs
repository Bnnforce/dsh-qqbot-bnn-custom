/**
 * botplay/playground — 玩法总菜单卡（2026-11-17 建，2026-11-30 恢复并更新）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 这是什么
 *
 *   一张「入口卡」：列出所有能玩的玩法，点按钮直接打开对应卡片。
 *   对应命令 `/玩法`（commands/玩法.mjs）。
 *
 * ── 历史（为什么曾经消失）────────────────────────────────────────────────────
 *   2026-11-29「语音/小店归档」时，本文件曾随小店一起被移进归档，
 *   同时 `botplay-events.json` 里的登记也被删了 ⇒ `/玩法` 命令失效。
 *   2026-11-30 主人问「玩法总菜单去哪了」，恢复并**按当前实际玩法重写清单**。
 *
 * ── 本次更新的清单（重要）────────────────────────────────────────────────────
 *   去掉已下线的：
 *     · 随心配（pairing）—— 随语音归档下线
 *     · 小店（shop）   —— 同上（2026-12-06 已彻底删除，不再恢复）
 *   新增的：
 *     · 唤醒抽奖（wake-lottery）
 *     · 人格切换（persona-switch）
 *   ⇒ GAMES 是**唯一真相源**，加/删玩法只改这一处。
 *
 * ── 走官方方案（关键）────────────────────────────────────────────────────────
 *   · 卡片接口：`export default { name, onInit, onClick }`（docs/botplay-contract.md）
 *   · 用户身份：`ctx.user`（不是自己翻 ctx.event）
 *   · 跨卡片跳转：复用 `lib/pure/card-nav.mjs` 的 `runNav()`
 *     它内部就是官方 `triggerBotplay`，与各卡片底部的「功能按钮」同一套机制
 *
 * ── 为什么不用 navButtons() ─────────────────────────────────────────────────
 *   `navButtons` 是「在任意卡片底部加一排互跳按钮」。
 *   本卡**本身就是全部玩法列表**，再挂那排会重复。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { runNav } from '../lib/pure/card-nav.mjs';
import { title, note, compose } from '../lib/pure/card-theme.mjs';
import { writeCard } from '../lib/pure/card-write.mjs';

/**
 * 玩法清单（**唯一真相源**）。
 *
 * 想加/删玩法只改这里 —— 按钮、文案、顺序全跟着走。
 * `eventId` 必须与 `botplay-events.json` 里登记的 id 一致，否则点击会失败。
 */
export const GAMES = [
  // ── 积分玩法（能拿分）──
  //
  // ★ 2026-12-08（主人要求 2c）：**desc 里必须写清"能拿多少分 / 每天几次"** ——
  //   这是总览卡唯一能区分「积分玩法」与「工具」的地方（按钮是平铺的）。
  { key: 'checkin', eventId: 'daily-checkin', label: '📅 签到', desc: '每天 1 次，+5 分', tag: '积分', earning: true },
  { key: 'fortune', eventId: 'fortune', label: '🎴 抽签', desc: '每天 1 次，按星级 +0~5 分', tag: '积分', earning: true },
  { key: 'rps', eventId: 'rps', label: '✊ 猜拳', desc: '每天 5 次，赢 +2 / 输 −1', tag: '积分', earning: true },
  { key: 'dice', eventId: 'dice', label: '🎲 骰子', desc: '每天 5 次，每次 +1', tag: '积分', earning: true },
  { key: 'pairing', eventId: 'pairing', label: '💞 结缘', desc: '每天前 3 次给分，最多 +20', tag: '积分', earning: true },
  { key: 'lottery', eventId: 'wake-lottery', label: '🎁 唤醒抽奖', desc: '她留了盒子才能抽，有积分奖', tag: '积分', earning: true },
  { key: 'board', eventId: 'points-board', label: '📊 排行榜', desc: '看本群谁分最多', tag: '积分', earning: false },
  // ── 工具（不涉及积分）──
  { key: 'calendar', eventId: 'calendar', label: '🗓 日历', desc: '公历、农历、节气', tag: '工具', earning: false },
  { key: 'image', eventId: 'random-image', label: '🖼 来张图', desc: '随机一张', tag: '工具', earning: false },
  { key: 'persona', eventId: 'persona-switch', label: '🎭 人格切换', desc: '换她在本群的人格', tag: '工具', earning: false },
];

/** 每行几个按钮（QQ 键盘上限 5×3=15，本卡 10 个安全）。 */
const BUTTONS_PER_ROW = 3;

/** ★ 2026-12-08：委托给统一写盘层 lib/pure/card-write.mjs。 */
function setCard(ctx, text, buttons = []) {
  return writeCard(ctx, text, buttons, { buttonsPerRow: BUTTONS_PER_ROW });
}

/**
 * 渲染玩法列表正文。
 * @param {Array} games
 * @returns {string}
 */
/**
 * 渲染总览卡正文。
 *
 * ★★ 2026-12-08（主人要求 2c）：**只强化分类，不重排按钮**。
 *
 *   原实现把 tag 原样当标题（"**积分**" / "**工具**"），信息量不够 ——
 *   看的人分不清"哪些能拿分"和"哪些只是看看"。
 *
 *   现在每类给一句副标题，并在行尾标出能否拿分：
 *
 *     积分玩法 ── 能赚积分
 *       📅 签到　每天 1 次，+5 分          ＋
 *
 *     工具 ── 不涉及积分
 *       🗓 日历　公历、农历、节气
 *
 * @param {Array} games
 * @returns {string}
 */
export function renderPlaygroundText(games = GAMES) {
  const groups = new Map();
  for (const g of games) {
    const k = String(g.tag || '其他');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(g);
  }

  // 分类副标题（没有对应 key 时退回 tag 本身）
  const SUBTITLE = {
    积分: '── 能赚积分',
    工具: '── 不涉及积分',
  };

  const blocks = [title('🎮', '玩法')];
  for (const [tag, list] of groups) {
    const rows = list.map((g) => {
      const label = String(g.label || '');
      // emoji + 名字拆开，保证对齐
      const name = label.replace(/^\S+\s*/, '');
      const pad = label.slice(0, label.length - name.length);
      // 能拿分的行尾加一个「＋」，一眼能扫出来
      const mark = g.earning === true ? '　＋' : '';
      return `${pad}${name}　${g.desc}${mark}`;
    });
    const head = `**${tag}** ${SUBTITLE[tag] || ''}`.trim();
    blocks.push(head + '\n' + rows.join('\n'));
  }
  blocks.push(note('点下面的按钮直接进　·　带「＋」的能拿积分'));
  return compose(blocks);
}

/**
 * 生成按钮（index 是 GAMES 下标，回调里按 index 找，避免 id 过长）。
 * @param {Array} games
 * @returns {Array}
 */
export function buildGameButtons(games = GAMES) {
  return games.map((g, i) => ({
    id: `play:${i}`,
    label: g.label,
    style: 1,
    botAction: { type: 'reply_text', text: '' },
  }));
}

export default {
  name: '玩法',

  async onInit(ctx) {
    setCard(ctx, renderPlaygroundText(GAMES), buildGameButtons(GAMES));
    // 首次渲染不需要 dirty（框架首刷就是这张卡）
  },

  async onClick(ctx, info) {
    const btn = String(info?.buttonId || '');
    if (!btn.startsWith('play:')) return '';

    const idx = Number(btn.slice(5));
    const game = GAMES[idx];
    if (!game) return '';

    // ★ 官方方案：复用 runNav 的 triggerBotplay 跨卡片跳转
    try {
      const nav = await runNav(ctx, { key: game.key, label: game.label, eventId: game.eventId });
      if (nav === '') return '';   // 卡片已发出
      if (nav) return nav;         // 有错误信息 → 回给点击者
      return '';
    } catch (e) {
      return `「${game.label}」打开失败：${e instanceof Error ? e.message : String(e)}`;
    }
  },
};
