/**
 * botplay/pairing — 结缘卡片（2026-11-30）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 玩法
 *
 *   点「求个缘」→ 从本群随机抽一个人 → 给一段判词 → 两人「结缘」
 *
 * ── 关键设计 ───────────────────────────────────────────────────────────────
 *
 *   ① **双向**：卡片正文里 `@对方`，对方会收到提醒（不额外发消息）
 *   ② **可重复结缘，积分每天前 3 次**：
 *      2026-12-02 主人改：「一天只能结一个人太奇怪了，可以再次结缘，但积分获取只有三次」。
 *      所以不再锁次数，只锁积分（见 lib/points/earn.mjs 的 awardedToday）。
 *   ③ **零 LLM**：判词全部来自 `lib/pairing/verdicts.mjs` 的本地库
 *   ④ **头像**：不做图片（QQ 卡片里的远程图会被吞、上传有 100 张配额），
 *      只显示 `@名字` —— 在 QQ 里点名字本身就能看到头像
 *   ⑤ **积分**：按档位发（天作之合 +20 → 无缘 +1）
 *
 * ── 架构（与其它卡片一致）────────────────────────────────────────────────────
 *   · 纯函数在 `lib/pairing/`（verdicts / store / pick）
 *   · 本文件是**薄壳**，只负责取上下文、调纯函数、渲染卡片
 *   · 底部挂 `navButtons('pairing')`，与其它卡片互跳
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { withClickerMention } from '../lib/pure/card-format.mjs';
import { navButtons, handleNavClick } from '../lib/pure/card-nav.mjs';
import { title, note, compose, bar } from '../lib/pure/card-theme.mjs';
import { EXT_ROOT, DATA_ROOT } from '../lib/pack-paths.mjs';
import { POINTS_ROOT } from '../lib/dirs.mjs';
import { writeCard } from '../lib/pure/card-write.mjs';

// ── 模块缓存（避免每次 import 新建实例，见 fortune.mjs 的教训）
const __MOD_CACHE = new Map();
function cachedImport(spec) {
  const k = String(spec);
  if (!__MOD_CACHE.has(k)) __MOD_CACHE.set(k, import(k));
  return __MOD_CACHE.get(k);
}

const VERDICTS_LIB = `${EXT_ROOT}/lib/pairing/verdicts.mjs`;
const STORE_LIB = `${EXT_ROOT}/lib/pairing/store.mjs`;
const PICK_LIB = `${EXT_ROOT}/lib/pairing/pick.mjs`;
const MEMBERS_LIB = `${EXT_ROOT}/lib/points/members.mjs`;
const POINTS_LIB = `${EXT_ROOT}/lib/points/index.mjs`;
const FORMAT_LIB = `${EXT_ROOT}/lib/points/format.mjs`;

async function verdictsMod() { return cachedImport(VERDICTS_LIB); }
async function storeMod() { return cachedImport(STORE_LIB); }
async function pickMod() { return cachedImport(PICK_LIB); }
async function membersMod() { return cachedImport(MEMBERS_LIB); }
async function formatMod() { return cachedImport(FORMAT_LIB); }

function makePoints() {
  return cachedImport(POINTS_LIB).then(({ createPoints }) => createPoints({
    dataRoot: POINTS_ROOT,
    logger: { warn: () => { /* 静默 */ } },
  }));
}

/** 取群 id（卡片上下文用 ctx.event.peerId）。 */
function gidOf(ctx) {
  return String(ctx?.event?.peerId || ctx?.caps?.peerId || '').trim();
}

/** 取发起人 openid。 */
function uidOf(ctx) {
  return String(ctx?.user?.openid || '').trim();
}

/** 取发起人显示名。 */
function nameOf(ctx) {
  return String(ctx?.user?.name || ctx?.user?.pureName || '').trim();
}

/** @ 某人（拿不到 openid 就退回纯文本名）。 */
function atOrName(ctx, openid, name) {
  const id = String(openid || '').trim();
  if (id && typeof ctx?.at === 'function') {
    try { const s = ctx.at(id); if (s) return s; } catch { /* 落回名字 */ }
  }
  return String(name || '某位群友').trim() || '某位群友';
}

/** 卡片正文：初始态。 */
function idleText(ctx) {
  return compose([
    title('💞', '结缘'),
    compose([
      '今天还空着。',
      '**要试试看，本群谁和你有缘吗？**',
    ]),
    note('可以反复抽，但积分每天只给前 3 次'),
  ]);
}

/** 初始态按钮。 */
const IDLE_BUTTONS = [
  { id: 'draw', label: '💞 求个缘', style: 1, botAction: { type: 'reply_text', text: '' } },
];

/** 已结缘后的按钮。 */
const DRAWN_BUTTONS = [
  { id: 'again', label: '🔄 再抽一次', style: 1, botAction: { type: 'reply_text', text: '' } },
];

/** ★ 2026-12-08：委托给统一写盘层 lib/pure/card-write.mjs（原来是各模块自己实现）。 */
function setCard(ctx, text, buttons = []) {
  return writeCard(ctx, text, buttons, { buttonsPerRow: 2 });
}

/**
 * 渲染「已结缘」正文。
 * @param {object} ctx
 * @param {object} rec 记录
 * @param {string} awardLine 积分行（可空）
 * @returns {string}
 */
function pairedText(ctx, rec, awardLine) {
  const me = atOrName(ctx, uidOf(ctx), nameOf(ctx));
  const other = atOrName(ctx, rec.target, rec.targetName);
  const blocks = [
    title('💞', '结缘'),
    // ⚠️ 两个 <@openid> 并排会超宽（每个 35 字符），手机上必然折行错乱。
    //   改成分行：发起人在上、对方在下，中间一个提示符。
    compose([
      `**${me}**`,
      '💫 与你',
      `**${other}**`,
    ]),
    // 档位 + 分数：一行给出「这段缘有多深」
    // ★ 2026-12-08：去掉进度条（QQ 里 █ 渲染成白块，很难看），改成纯文字
    `**${rec.tierLabel || '结缘'}**　缘分 **${rec.score || 0}**／99`,
    rec.verdict ? `「${rec.verdict}」` : '',
  ];
  if (awardLine) blocks.push(awardLine);
  // 两条附注合并成一个引用块，避免连续两个 > 看起来碎
  const tails = [];
  if (rec.commonality) tails.push(rec.commonality);
  tails.push('缘分当天有效；可以再抽，积分每天前 3 次');
  blocks.push(tails.map((t) => note(t)).join('\n'));
  return compose(blocks);
}

/**
 * 抽一次（核心逻辑）。
 * @param {object} ctx
 * @returns {Promise<{ok:boolean, reason?:string, rec?:object}>}
 */
async function drawOnce(ctx) {
  const gid = gidOf(ctx);
  const uid = uidOf(ctx);
  if (!gid) return { ok: false, reason: '拿不到群信息，稍后再试。' };
  if (!uid) return { ok: false, reason: '认不出你是谁，稍后再试。' };

  const S = await storeMod();
  const now = Date.now();

  // ① 今天已结过也要**重新抽**（主人 2026-12-02：可以再次结缘）
  //
  //   旧行为：今天结过 → 直接返回旧记录，等于锁死。
  //   新行为：照常抽新的，积分由 lib/points 控制「每天前 3 次才给」。
  //   这里只读一次状态，用于算「今天还能拿几次分」。
  const st0 = S.readState(gid);

  // ② 取候选池
  let members = [];
  try {
    const M = await membersMod();
    members = M.membersFromMemberLedger(DATA_ROOT, gid) || [];
    if (!members.length) members = M.membersFromLedger(DATA_ROOT, gid) || [];
  } catch { members = []; }
  if (!members.length) return { ok: false, reason: '这个群的成员名单还没攒起来，过会儿再试。' };

  // ③ 加权抽人
  const P = await pickMod();
  const target = P.pickTarget({
    members,
    excludeOpenid: uid,
    historyOf: (m) => ({
      hits3: S.recentHits(st0, m.openid, 3, now),
      hits7: S.recentHits(st0, m.openid, 7, now),
      everDrawn: Boolean(st0?.history?.[m.openid]?.length),
    }),
  });
  if (!target) return { ok: false, reason: '群里暂时没有可以结缘的人。' };

  // ④ 抽档位 + 判词 + 共同点
  const V = await verdictsMod();
  const tier = V.pickTier();
  const score = V.scoreInTier(tier);
  const verdict = V.pickVerdict(tier.id);
  // 共同点：目前只算「签到」这一项（最可靠），其余信号暂无数据源
  let commonKind = 'none';
  try {
    const pts = await makePoints();
    const a = await pts.status(uid);
    const b = await pts.status(target.openid);
    if (a?.checkinTotal > 0 && b?.checkinTotal > 0) commonKind = 'checkin';
  } catch { /* 算不出就用 none */ }
  const commonality = V.pickCommonality(commonKind);

  const rec = {
    target: target.openid,
    targetName: target.name,
    score,
    tier: tier.id,
    tierLabel: tier.label,
    verdict,
    commonality,
    points: Number(tier.points) || 0,
    at: now,
  };

  // ⑤ 发积分（失败不影响结缘）
  //
  // ★ 2026-12-02：每天前 3 次给分，第 4 次起只给结果。
  //   这里要把「还剩几次」说清楚 —— 否则用户不知道自己还有没有分拿。
  let awardLine = '';
  try {
    if (rec.points > 0) {
      const pts = await makePoints();
      const dk = S.dateKey(now);
      const r = await pts.pairing(uid, rec.points, dk, score, tier.id, nameOf(ctx), now);
      // ★★ 2026-12-08：用 awarded 判断**真的发没发**，不再看 ok。
      //   ok=true 只代表"这次结缘成功了"，不代表发到分（第 4 次起 ok 仍为 true 但 points=0）。
      if (r?.ok && r.awarded) {
        const FM = await formatMod();
        awardLine = FM.appendPointsBlock({
          kind: 'pairing', delta: r.points, balance: r.balance,
          extra: [`（${tier.label}）`],
        });
      }
      // 没发到分 → 不在这里拼文案，交给下面统一解释（避免两处说法打架）
    }
  } catch { /* 积分坏 → 不影响结缘 */ }

  // ★ 明确告知今日积分余额（这是主人要的提示）
  //
  // ★★ 2026-12-08 修（主人实测：点「再来一次」仍提示"还能拿 3 次"）：
  //
  //   原来这里读的是 **结缘自己的 store**（lib/pairing/store.mjs）：
  //     const stNow = S2.readState(gid);
  //     const p = stNow?.players?.[uid]?.pairing;   // ← 恒 undefined
  //   而那个 store 的结构是 { version, gid, days, history } —— **根本没有 players**。
  //   ⇒ used 恒 0、left 恒 3 ⇒ 永远提示"还能拿 3 次"，跟真实次数完全脱节。
  //
  //   真实次数在**积分账本**里（人格/积分/<openid>.json 的 pairing.awardedToday）。
  //   现在统一走 pts.status() —— 那是「今日玩法状态」的唯一入口（lib/points/earn.mjs
  //   的 todayStatus，2026-12-08 重写后已覆盖结缘）。
  try {
    const pts = await makePoints();
    const st = await pts.status(uid);
    const left = Math.max(0, Number(st?.pairingLeft) || 0);
    const max = Math.max(0, Number(st?.pairingMax) || 3);

    if (!awardLine) {
      // 没拿到分 → 说清楚为什么
      awardLine = left <= 0
        ? `> 今天的结缘积分已经拿满 ${max} 次了，再抽就只有缘分、没有分。`
        : '> 这次没拿到积分，稍后再试。';
    } else if (left > 0) {
      awardLine += `\n> 今天还能拿 ${left} 次结缘积分`;
    } else {
      awardLine += `\n> 今天的结缘积分已满 ${max} 次，接下来只给缘分不给分`;
    }
  } catch { /* 提示失败不影响主流程 */ }

  // ⑥ 落盘
  S.saveRecord(gid, uid, rec, now);
  return { ok: true, rec, awardLine };
}

export default {
  name: '结缘',

  async onInit(ctx) {
    const gid = gidOf(ctx);
    const uid = uidOf(ctx);
    try {
      const S = await storeMod();
      const st = S.readState(gid);
      const rec = S.getTodayRecord(st, uid);
      if (rec) {
        setCard(ctx, withClickerMention(ctx, pairedText(ctx, rec, '')), [
          ...DRAWN_BUTTONS, ...navButtons('pairing'),
        ]);
        return;
      }
    } catch { /* 读状态失败 → 当作没结过 */ }
    setCard(ctx, withClickerMention(ctx, idleText(ctx)), [
      ...IDLE_BUTTONS, ...navButtons('pairing'),
    ]);
  },

  async onClick(ctx, info) {
    const btn = String(info?.buttonId || '');

    // ★ 功能按钮（日历/骰子/来张图）：直接调对应功能，本卡不变形
    const nav = await handleNavClick(ctx, btn);
    if (nav !== undefined) return nav;

    if (btn !== 'draw' && btn !== 'again') return '';

    const r = await drawOnce(ctx);
    if (!r.ok) return r.reason || '结缘失败，稍后再试。';

    setCard(ctx, withClickerMention(ctx, pairedText(ctx, r.rec, r.awardLine || '')), [
      ...DRAWN_BUTTONS, ...navButtons('pairing'),
    ]);
    ctx.card().dirty = true;
    return '';
  },
};
