/**
 * scenario/render — 把场景片段组装成一句自然的话（纯函数，零 LLM）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 设计要点
 *
 *   ① **只拼接已有事实**：场所来自 场所.md，人物来自 人物/*.md，
 *      本文件**不生成任何新内容**，只负责把它们连成通顺的一句。
 *      这是与「LLM 编故事」的根本区别：没有数据就没有那句话。
 *
 *   ② **记忆余温，不是在线 NPC**：
 *      人物部分是「她想起某人」的形态（引用关系/近况），
 *      绝不写成「某某刚跟我说」这类不存在的实时事件。
 *
 *   ③ **多句池 ≥6**：避免同一时段连着几天说同一句话。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { pickBySeed } from './pick.mjs';

/**
 * 场所句模板（`{place}` = 场所名，`{label}` = 时段中文名）。
 * 每条都必须能**独立成句**，因为场所是可选字段。
 */
const PLACE_TEMPLATES = Object.freeze([
  (v) => `${v.label}的光落在${v.place}，安安静静的。`,
  (v) => `在${v.place}待了一会儿，${v.label}的${v.place}和别的时候不太一样。`,
  (v) => `${v.label}，${v.place}这边没什么人。`,
  (v) => `转到${v.place}，站着看了会儿。`,
  (v) => `${v.place}的风有点凉，${v.label}总是这样。`,
  (v) => `在${v.place}坐下了，没急着走。`,
  (v) => `${v.label}的${v.place}，比平时更静一点。`,
  (v) => `从${v.place}望出去，${v.label}的天色正好。`,
]);

/**
 * 人物句模板（`{who}` = 人名，`{line}` = 关系/近况一句）。
 * 全部是「想起」语义 —— 不是「遇见了」。
 */
/**
 * 人物句模板。
 *
 * ★ 2026-11-30 修正：原来有一句「{who}说过的话…」，对**沉默型人物**（千劫只答
 *   「你问我？」、凯文当年一句话没说）就自相矛盾 —— 他们本就没说过什么话。
 *   现在改成不预设「说过话」的中性句式，任何人物都成立。
 */
const PERSON_TEMPLATES = Object.freeze([
  (v) => `想起了${v.who}。${v.line}`,
  (v) => `${v.who}的事又浮上来一点。${v.line}`,
  (v) => `不知道${v.who}现在在做什么。${v.line}`,
  (v) => `路过${v.who}常待的地方。${v.line}`,
  (v) => `${v.label}这种时候，最容易想起${v.who}。${v.line}`,
  (v) => `有点想${v.who}了。${v.line}`,
  (v) => `安静下来就会想到${v.who}。${v.line}`,
]);

/** 只有场所、没有人物时的收尾。 */
const SOLO_TAIL = Object.freeze([
  '',
  '也没想什么，就这么待着。',
  '一个人也不错。',
  '没什么事，挺好。',
]);

/**
 * 把 pickScene() 的结果渲染成人话。
 *
 * 完全没有可用素材时返回空串（调用方据此不写日志 / 不注入），
 * 绝不返回「看来今天很平静」这类**假装有内容**的兜底句。
 *
 * @param {{slot:object|null, place:string, person:object|null, personLine:string}} frag
 * @param {string} seed 稳定种子
 * @returns {string}
 */
export function renderFrag(frag, seed) {
  const f = frag || {};
  const label = String(f?.slot?.label || '').trim();
  const place = String(f?.place || '').trim();
  const who = String(f?.person?.name || '').trim();
  const line = String(f?.personLine || '').trim();

  const parts = [];

  // ① 场所句（有场所才有）
  if (place && label) {
    const t = pickBySeed(PLACE_TEMPLATES, `${seed}|pt`);
    if (t) {
      try { parts.push(String(t({ place, label }) || '')); } catch { /* ignore */ }
    }
  }

  // ② 人物句（有人物且有那句描述才有）
  if (who && line) {
    const t = pickBySeed(PERSON_TEMPLATES, `${seed}|who`);
    if (t) {
      try { parts.push(String(t({ who, line, label }) || '')); } catch { /* ignore */ }
    }
  }

  // ③ 什么都没挑到 → 空串（不编）
  if (!parts.length) return '';

  // ★ 收尾修正：人物那句来自数据（如「他还是不说话」），可能没有句读，
  //   拼接后会出现「想起了苏。后来是他把凯文封印进了量子之海」这种断句。
  //   统一补一个句号，保证整段读起来是完整的。
  const joined = parts.filter(Boolean).join(' ').trim();
  if (!joined) return '';
  return /[。！？…~～]$/.test(joined) ? joined : joined + '。';
  // eslint-disable-next-line no-unreachable

  // ④ 只有场所时，偶尔补一句收尾，避免每句都像半截话
  if (parts.length === 1 && place && !who) {
    const tail = pickBySeed(SOLO_TAIL, `${seed}|tail`);
    if (tail) parts.push(String(tail));
  }

  return parts.filter(Boolean).join(' ');
}

/**
 * 渲染「场景描述」的注入片段（用于 own-time 那种需要世界感的地方）。
 *
 * @param {string} sceneText 场景描述.md 的正文
 * @param {string} label 时段中文名
 * @param {string} clock 具体时刻（可空）
 * @returns {string}
 */
export function renderSceneHeader(sceneText, label, clock) {
  const body = String(sceneText || '').trim();
  const l = String(label || '').trim();
  const c = String(clock || '').trim();
  const stamp = l && c ? `${l}，${c}` : (l || c);
  if (!body && !stamp) return '';
  if (!body) return stamp ? `现在是${stamp}。` : '';
  return stamp ? `现在是${stamp}。${body}` : body;
}

export default { renderFrag, renderSceneHeader, PLACE_TEMPLATES, PERSON_TEMPLATES };
