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
 *   ② **一人一天一次**：按 `dateKey` 判重，防刷分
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
    note('一人一天一次，抽到谁算谁'),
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

function setCard(ctx, text, buttons) {
  const c = ctx.card();
  c.contentText = text;
  c.buttons = buttons;
  c.buttonsPerRow = 2;
  return c;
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
    `**${rec.tierLabel || '结缘'}**　${bar((Number(rec.score) || 0) / 99)}　${rec.score || 0}`,
    rec.verdict ? `「${rec.verdict}」` : '',
  ];
  if (awardLine) blocks.push(awardLine);
  // 两条附注合并成一个引用块，避免连续两个 > 看起来碎
  const tails = [];
  if (rec.commonality) tails.push(rec.commonality);
  tails.push('缘分当天有效，明天可以再结');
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

  // ① 今天已结过 → 直接返回旧记录（不重复发分）
  const st0 = S.readState(gid);
  const old = S.getTodayRecord(st0, uid, now);
  if (old) return { ok: true, rec: old, replay: true };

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
  let awardLine = '';
  try {
    if (rec.points > 0) {
      const pts = await makePoints();
      const dk = S.dateKey(now);
      const r = await pts.pairing(uid, rec.points, dk, score, tier.id, nameOf(ctx), now);
      if (r?.ok) {
        const FM = await formatMod();
        awardLine = FM.appendPointsBlock({
          kind: 'pairing', delta: r.points ?? rec.points, balance: r.balance,
          extra: [`（${tier.label}）`],
        });
      }
    }
  } catch { /* 积分坏 → 不影响结缘 */ }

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
