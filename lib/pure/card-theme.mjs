/**
 * card-theme — 卡片排版统一层（2026-11-30）
 *
 * 为什么需要这一层：10 张卡片原来各写各的排版（有的 ## 有的 #，
 * 有的用 · 有的用全角空格），同一屏里风格不统一。
 *
 * ── QQ 卡片硬限制（决定能做什么）──────────────────────────────────
 *   ✅ 支持：#~### 标题、**粗体**、> 引用、- 列表、1. 有序列表、emoji、行内代码、链接
 *   ❌ 不支持：表格、嵌套列表、水平分割线 ---、HTML、代码块
 *   ⇒ 美观只能靠：留白节奏 + 符号对齐 + 信息分层。不要用表格，会被原样显示成 | | |
 *
 * ── 跨屏可读性（手机 + 大屏）──────────────────────────────────────
 *   ① 单行不超过 30 个汉字 —— 手机上不折行，大屏上不散架
 *   ② 对齐用全角空格（U+3000），比半角稳定（不会被折叠）
 *   ③ 重点信息在前三行 —— 手机首屏只露 3~4 行
 *   ④ 不用长横线 —— 手机窄屏会折成两行，反而更乱
 *   ⑤ emoji 只用在标题和关键行
 *
 * ── 风格纪律 ─────────────────────────────────────────────────────
 *   一个卡片最多 3 个层级：标题 / 主体 / 附注。附注用 > 引用，最多 2 行。
 */

/** 全角空格（对齐用，不会被折叠）。 */
export const SP = '\u3000';

/** 常用分隔符。 */
export const SEP = Object.freeze({ dot: ' · ', pipe: ' ｜ ' });

/**
 * ⚠️ **已弃用（2026-12-08）—— 不要再用。**
 *
 * 主人截图指出白条问题（第二次）。`★` 和 `☆` 在 QQ 卡片里
 * 会被渲染成**实心/空心的白色五角星块**，五个连在一起就是一根白条。
 *
 * 抽签卡原来用它显示「★★★★☆」，看起来像半截脏东西。
 *
 * 替代方案：直接写「**运气 8 / 10**」—— 数字本身信息更精确，
 * 且不会有任何渲染问题。见 `fortuneCardText()`。
 *
 * @deprecated 用数字代替
 */
export function stars(score, max = 10) {
  const m = Number(max) || 10;
  const s = Math.max(0, Math.min(m, Number(score) || 0));
  const n = Math.max(0, Math.min(5, Math.round((s / m) * 5)));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

/**
 * 横向进度条（10 格）。
 * @param {number} ratio 0~1
 * @returns {string} 如 ██████░░░░
 */
/**
 * ⚠️ **已弃用（2026-12-08）—— 不要再用。**
 *
 * 主人截图指出"这种条好难看"。实测原因：
 *   QQ 卡片把 `█` 渲染成**实心白块**、`░` 在深色背景上几乎不可见，
 *   于是变成「一根粗白条 + 一串斜线」，比纯文字难看得多。
 *
 * 排行榜和结缘都已改用纯文字排版（分数加粗、右对齐）。
 * 保留这个函数只是为了不破坏可能的外部引用，**新代码一律别用**。
 *
 * @deprecated 用纯文字排版代替
 * @param {number} ratio
 * @returns {string}
 */
export function bar(ratio) {
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  const n = Math.round(r * 10);
  return '█'.repeat(n) + '░'.repeat(10 - n);
}

/**
 * 卡片标题（统一 ## emoji 名称）。
 * @param {string} emoji
 * @param {string} text
 * @returns {string}
 */
export function title(emoji, text) {
  return '## ' + String(emoji || '').trim() + ' ' + String(text || '').trim();
}

/**
 * 一行「标签 + 值」，用全角空格对齐。
 * @param {string} label
 * @param {string|number} value
 * @param {number} [labelWidth] 标签占几个全角字符（默认 4）
 * @returns {string}
 */
export function row(label, value, labelWidth = 5) {
  const l = String(label || '').trim();
  // ⚠️ 用**视觉宽度**而不是字符数：emoji 在手机上占 2 格，
  //   按 [...str].length 算会让「💰 余额」只有 4 个字符却占 5 格，pad 算成 0，标签和值粘连。
  const w = visualWidth(l);
  const pad = Math.max(1, Math.ceil(labelWidth - w));
  return l + SP.repeat(pad) + String(value == null ? '' : value);
}

/**
 * 有序列表项（1. xxx）。
 * @param {number} idx
 * @param {string} text
 * @returns {string}
 */
export function num(idx, text) {
  return String(Number(idx) || 1) + '. ' + String(text || '');
}

/**
 * 附注（> 内容）。
 * @param {string} text
 * @returns {string}
 */
export function note(text) {
  const t = String(text || '').trim();
  return t ? '> ' + t : '';
}

/**
 * 拼装卡片正文：跳过空块，用空行分隔。
 * @param {Array<string|null|undefined|false>} blocks
 * @returns {string}
 */
export function compose(blocks) {
  const out = [];
  for (const b of blocks || []) {
    if (b === null || b === undefined || b === false) continue;
    const s = String(b).replace(/\s+$/, '');
    if (!s.trim()) continue;
    out.push(s);
  }
  return out.join('\n\n');
}

/**
 * 视觉宽度（汉字计 1，ASCII 计 0.5）。用于测试断言「不要有太长的行」。
 * @param {string} line
 * @returns {number}
 */
export function visualWidth(line) {
  let w = 0;
  for (const ch of String(line || '')) {
    const code = ch.codePointAt(0) || 0;
    w += (code > 0x2E80) ? 1 : 0.5;
  }
  return w;
}

export default { SP, SEP, stars, bar, title, row, num, note, compose, visualWidth };
