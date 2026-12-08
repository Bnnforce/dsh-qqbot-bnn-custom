/**
 * /签到 —— 每日签到（**直接结算，不需要点按钮**）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ★★ 2026-12-08 改（主人要求）：「签到命令能不能直接就是签到，不要加一个按钮点了」
 *
 *   旧行为：
 *     /签到 → 发一张"每日签到"卡片（带一个「✅ 签到」按钮）→ 用户再点 → 才真的签到
 *   对新用户来说这是**两步**，而且第二步还要等卡片渲染。
 *
 *   新行为：
 *     /签到 → **直接结算** → 返回一张"签到结果"卡片（带积分玩法互跳按钮）
 *
 *   为什么保留卡片形态而不是纯文本：
 *     结算结果仍然要能一键跳到抽签/猜拳/骰子/结缘 —— 纯文本没有按钮。
 *     所以是「**一张卡，一次到位**」：既结算了，又给了下一步入口。
 *
 *   botplay 的 daily-checkin 卡保留 —— 它是「查看今日签到状态」的入口，
 *   从别的卡片点「📅 签到」跳过来时仍然用得到。
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ⚠️ 命令上下文用 ctx.caps.peerId / ctx.caps.actorOpenid，
 *    不是 ctx.event.peerId（踩过坑）；commandPeer 已封装好。
 */
import { commandPeer } from '../lib/pure/card-kit.mjs';
import { EXT_ROOT } from '../lib/pack-paths.mjs';
import { POINTS_ROOT } from '../lib/dirs.mjs';
import { writeCard } from '../lib/pure/card-write.mjs';

// ★ 2026-11-26 性能修复：移除缓存破坏 import（每次新建模块实例会泄漏）。
const __MOD_CACHE = new Map();
function cachedImport(spec) {
  const k = String(spec);
  if (!__MOD_CACHE.has(k)) __MOD_CACHE.set(k, import(k));
  return __MOD_CACHE.get(k);
}
const POINTS_LIB = `${EXT_ROOT}/lib/points/index.mjs`;
const POINTS_DATA = POINTS_ROOT; // 由 lib/dirs.mjs 统一（含 env 覆盖）

async function pointsMod() { return cachedImport(POINTS_LIB); }

function makePoints() {
  return pointsMod().then(({ createPoints }) => createPoints({
    dataRoot: POINTS_DATA,
    logger: { warn: () => { /* 命令内静默 */ } },
  }));
}

/** 输出 markdown（含 ## / ** 必须自己走 markdown 通道）。 */
async function say(ctx, md) {
  const caps = ctx?.caps ?? ctx;
  if (typeof caps?.markdown === 'function') {
    try {
      const ok = await caps.markdown(md);
      if (ok) return '';
    } catch { /* 落到返回文本 */ }
  }
  return md;
}

/** 结算后的「下一步」按钮 —— 与 botplay/daily-checkin 保持一致。 */
const NEXT_BUTTONS = [
  { id: 'go:fortune', label: '🎴 抽签', style: 1, botAction: { type: 'reply_text', text: '' } },
  { id: 'go:rps', label: '✊ 猜拳', style: 1, botAction: { type: 'reply_text', text: '' } },
  { id: 'go:dice', label: '🎲 骰子', style: 1, botAction: { type: 'reply_text', text: '' } },
  { id: 'go:pairing', label: '💞 结缘', style: 1, botAction: { type: 'reply_text', text: '' } },
  { id: 'go:board', label: '📊 排行榜', style: 1, botAction: { type: 'reply_text', text: '' } },
];

export default {
  name: ['签到', 'checkin', 'qiandao'],
  description: '每日签到：+5 积分（打命令即完成）',
  usage: '/签到',

  async handler(ctx) {
    const { uid } = commandPeer(ctx);
    const openid = String(uid || '').trim();
    if (!openid) return await say(ctx, '认不出你是谁，签不了。');

    let pts;
    try {
      pts = await makePoints();
    } catch (e) {
      return await say(ctx, `积分服务打不开：${e instanceof Error ? e.message : String(e)}`);
    }

    const name = String(ctx?.user?.name || '');
    const r = await pts.checkin(openid, name);
    const st = await pts.status(openid);

    // ★ 直接结算 —— 不再让用户点第二次
    if (r.ok) return await renderSuccess(ctx, r, st);
    if (r.reason === 'ALREADY') return await renderAlready(ctx, st);
    return await say(ctx, '签到没成功，稍后再试。');
  },
};

/**
 * 签到成功：优先发卡片（带下一步按钮），卡片不可用则回文本。
 */
async function renderSuccess(ctx, r, st) {
  const md = [
    '## ✅ 签到成功',
    '',
    `💰 签到 **+${r.points}** 积分　·　余额 **${r.balance}**`,
    `🔥 连续 **${r.totalDays}** 天`,
    '',
    '还能去这些地方拿分 👇',
  ].join('\n');

  // 尝试发卡片（有按钮才能引导下一步）
  if (typeof ctx?.card === 'function') {
    try {
      writeCard(ctx, md, NEXT_BUTTONS, { buttonsPerRow: 3 });
      return '';
    } catch { /* 卡片不可用 → 落到文本 */ }
  }
  return await say(ctx, md);
}

/**
 * 今天已签过：说明清楚 + 给下一步入口（**不要只说"明天再来"**）。
 */
async function renderAlready(ctx, st) {
  const md = [
    '## 📅 今天已经签过了',
    '',
    `💰 当前余额 **${st.balance}**　·　🔥 累计 **${st.totalDays}** 天`,
    '',
    '还能去这些地方拿分 👇',
  ].join('\n');

  if (typeof ctx?.card === 'function') {
    try {
      writeCard(ctx, md, NEXT_BUTTONS, { buttonsPerRow: 3 });
      return '';
    } catch { /* 落到文本 */ }
  }
  return await say(ctx, md);
}
