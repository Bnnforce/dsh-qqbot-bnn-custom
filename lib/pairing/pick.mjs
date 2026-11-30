/**
 * pairing/pick — 加权抽人（纯函数，零 IO）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么要加权而不是纯随机
 *
 *   47 人的群，纯随机「连续 3 天抽到同一个人」的概率约 0.2%，
 *   但体感上会被放大（「怎么又是他」）。加权后进一步降低，同时给新人机会。
 *
 * ── 权重表 ─────────────────────────────────────────────────────────────────
 *
 *   | 情况                   | 权重 |
 *   |------------------------|------|
 *   | 从没被抽中过（新人）     | 1.2  |
 *   | 最近 7 天没被抽中       | 1.0  |
 *   | 最近 3~7 天被抽中过     | 0.6  |
 *   | 最近 3 天内被抽中过     | 0.3  |
 *
 *   注意：**能抽中，只是概率低** —— 不是排除。排除会让池子越抽越小。
 *
 * ── 纪律 ───────────────────────────────────────────────────────────────────
 *   · 纯函数：同输入必然同输出（`rng` 由调用方注入）
 *   · 排除自己（不能和自己结缘）
 *   · 排除机器人（`openid` 等于 bot 自己）
 *   · 池子为空返回 null（调用方给提示）
 * ═══════════════════════════════════════════════════════════════════════════
 */

/** 权重常量。 */
export const WEIGHTS = Object.freeze({
  fresh: 1.2,      // 从没被抽中
  normal: 1.0,     // 7 天内没被抽中
  recent7: 0.6,    // 3~7 天内被抽中过
  recent3: 0.3,    // 3 天内被抽中过
});

/**
 * 算某人的权重。
 *
 * @param {number} hits3 最近 3 天内被抽中次数
 * @param {number} hits7 最近 7 天内被抽中次数
 * @param {boolean} everDrawn 历史上是否被抽中过
 * @returns {number}
 */
export function weightOf(hits3, hits7, everDrawn) {
  const h3 = Number(hits3) || 0;
  const h7 = Number(hits7) || 0;
  if (h3 > 0) return WEIGHTS.recent3;
  if (h7 > 0) return WEIGHTS.recent7;
  if (!everDrawn) return WEIGHTS.fresh;
  return WEIGHTS.normal;
}

/**
 * 从候选池里加权抽一个。
 *
 * @param {object} p
 * @param {Array<{openid:string,name:string}>} p.members 候选池
 * @param {string} p.excludeOpenid 要排除的人（自己）
 * @param {string} [p.botOpenid] 机器人自己的 openid（也排除）
 * @param {(m:object) => {hits3:number,hits7:number,everDrawn:boolean}} p.historyOf 查历史
 * @param {() => number} [p.rng]
 * @returns {{openid:string,name:string}|null}
 */
export function pickTarget(p) {
  const members = Array.isArray(p?.members) ? p.members : [];
  const exclude = String(p?.excludeOpenid || '').trim();
  const botId = String(p?.botOpenid || '').trim();
  const historyOf = typeof p?.historyOf === 'function' ? p.historyOf : () => ({ hits3: 0, hits7: 0, everDrawn: false });
  const rng = typeof p?.rng === 'function' ? p.rng : Math.random;

  // ① 过滤
  const pool = [];
  for (const m of members) {
    const oid = String(m?.openid || '').trim();
    if (!oid) continue;
    if (oid === exclude) continue;
    if (botId && oid === botId) continue;
    let w = WEIGHTS.normal;
    try {
      const h = historyOf(m) || {};
      w = weightOf(h.hits3, h.hits7, h.everDrawn);
    } catch { w = WEIGHTS.normal; }
    pool.push({ openid: oid, name: String(m?.name || '').trim(), w });
  }
  if (!pool.length) return null;

  // ② 加权抽取
  const total = pool.reduce((a, x) => a + x.w, 0);
  let r = 0;
  try {
    const v = Number(rng());
    r = Number.isFinite(v) ? Math.max(0, Math.min(0.999999, v)) : 0;
  } catch { r = 0; }
  const target = r * total;
  let acc = 0;
  for (const x of pool) {
    acc += x.w;
    if (target < acc) return { openid: x.openid, name: x.name };
  }
  const last = pool[pool.length - 1];
  return { openid: last.openid, name: last.name };
}

export default { WEIGHTS, weightOf, pickTarget };
