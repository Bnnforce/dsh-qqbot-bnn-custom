/**
 * points/leaderboard — 本群排行榜（2026-11-17）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 隐私红线（硬性）：
 *   ① **只显示本群成员的余额**，不跨群
 *   ② **不显示"在几个群活跃"** —— 那会暴露跨群行为
 *   ③ 可配置关闭（leaderboardEnabled: false）
 *
 * 为什么"只本群"：
 *   积分是全局的，但**榜单按群筛**。这样你看到的是"这个群里谁分多"，
 *   而不是"谁在整个机器人生态里最活跃" —— 后者是隐私泄露。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { title, note, compose, bar } from '../pure/card-theme.mjs';

/**
 * 从群成员列表筛出有积分的，按余额排序。
 *
 * @param {object} store 积分存储
 * @param {string[]} memberOpenids 本群成员 openid 列表
 * @param {{size?:number, includeZero?:boolean}} opts
 * @returns {Array<{openid:string, name:string, balance:number, rank:number}>}
 */
export function topOfGroup(store, memberOpenids, opts = {}) {
  const cfg = store.cfg;
  const size = Number(opts.size) > 0 ? Number(opts.size) : (Number(cfg.leaderboardSize) || 5);
  const includeZero = opts.includeZero === true;

  const rows = [];
  for (const openid of memberOpenids || []) {
    let d = null;
    try { d = store.read(openid); } catch { d = null; }
    if (!d) continue;
    const balance = Number(d.balance) || 0;
    if (!includeZero && balance <= 0) continue;
    rows.push({
      openid,
      name: String(d.name || '').slice(0, 20) || '（无名）',
      balance,
      totalDays: Number(d.checkin?.totalDays) || 0,
    });
  }

  rows.sort((a, b) => {
    if (b.balance !== a.balance) return b.balance - a.balance;
    return b.totalDays - a.totalDays;
  });

  return rows.slice(0, size).map((r, i) => ({ ...r, rank: i + 1 }));
}

/**
 * 渲染排行榜文本。
 *
 * @param {Array} rows topOfGroup 的返回
 * @param {{groupName?:string, selfOpenid?:string}} opts
 */
export function renderLeaderboard(rows, opts = {}) {
  const head = opts.groupName ? title('📊', `${opts.groupName} · 排行榜`) : title('📊', '本群排行榜');
  if (!rows || rows.length === 0) {
    return compose([
      head,
      '还没有人有积分。',
      note('去 /签到 领第一笔'),
    ]);
  }
  const medal = ['🥇', '🥈', '🥉'];
  const top = Math.max(1, Number(rows[0]?.balance) || 1);
  const lines = [];
  for (const r of rows) {
    const m = medal[r.rank - 1] || `${r.rank}.`;
    const isMe = Boolean(opts.selfOpenid) && r.openid === opts.selfOpenid;
    const name = String(r.name || '匿名');
    const bal = Number(r.balance) || 0;
    // 用比例条给「差距」一个直观形状（顶部为满格）
    const ratio = bal / top;
    const barText = bar(ratio);
    // 单行紧凑：奖牌 名字（你） 条形 分数
    lines.push(`${m} ${name}${isMe ? '（你）' : ''}　${barText} **${bal}**`);
  }
  return compose([head, lines.join('\n'), note('只显示本群')]);
}
