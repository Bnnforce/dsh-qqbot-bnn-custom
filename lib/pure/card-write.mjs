/**
 * card-write — 卡片写盘层（**唯一入口**）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么要有这一层（2026-12-08，主人指出「卡片设计规范不统一」）
 *
 *   改之前，11 个 botplay 模块**每个都自己写了一份 setCard**：
 *
 *     botplay/calendar.mjs      function setCard(ctx, text, buttons)
 *     botplay/daily-checkin.mjs function setCard(ctx, text, buttons = [])
 *     botplay/dice.mjs          function setCard(ctx, text, buttons)
 *     botplay/fortune.mjs       function setCard(ctx, text, buttons)
 *     botplay/pairing.mjs       function setCard(ctx, text, buttons)
 *     botplay/persona-switch.mjs function setCard(ctx, msg = '')      ← 签名都不同
 *     botplay/playground.mjs    function setCard(ctx, text, buttons = [])
 *     botplay/points-board.mjs  function setCard(ctx, text, buttons = [])
 *     botplay/random-image.mjs  function setCard(ctx, text)           ← 没有 buttons 参数
 *     botplay/rps.mjs           function setCard(ctx, text, buttons)
 *     botplay/wake-lottery.mjs  function setCard(ctx, text, buttons = BUTTONS)
 *
 *   后果（实测踩到的）：
 *     · `wake-lottery` 自己设了 `buttonsPerRow = 2`，别的卡都是默认值
 *       ⇒ 同一个群里不同卡片按钮排布不一致
 *     · `random-image` 根本没有 buttons 参数，想给它加按钮得改签名
 *     · 有的默认 `buttons = []`，有的默认一组兜底按钮 —— **空按钮 QQ 会拒发**
 *
 * ── 这一层管什么（只管"怎么写到卡上"，不管"写什么"）──────────────────────
 *
 *   ✅ 统一 contentText 赋值
 *   ✅ 统一 buttons 赋值 + **空按钮兜底**（QQ 要求卡片必须有按钮）
 *   ✅ 统一 buttonsPerRow（默认 3，QQ 上限 5×3=15）
 *   ✅ 统一返回 ctx.card() 便于链式设置 dirty
 *
 *   ❌ 不负责文案（各模块自己的内容）
 *   ❌ 不负责按钮内容（各模块自己决定）
 *
 * ── 用法 ──────────────────────────────────────────────────────────────────
 *
 *   import { writeCard } from '../lib/pure/card-write.mjs';
 *
 *   writeCard(ctx, '## 标题\n\n正文', [
 *     { id: 'again', label: '🔄 再来一次', style: 1, botAction: { type: 'reply_text', text: '' } },
 *   ]);
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */

/** QQ 卡片每行按钮数默认值（上限 5×3=15 个按钮）。 */
export const DEFAULT_BUTTONS_PER_ROW = 3;

/**
 * 兜底按钮 —— **卡片一个按钮都没有时 QQ 会拒发**。
 *
 * 2026-12-02 真实踩到：签到已签到时传了空数组 `[]`，
 * 报「事件没有可用按钮」，整张卡片发不出去。
 */
export const FALLBACK_BUTTONS = Object.freeze([
  { id: 'retry', label: '🔄 重试', style: 1, botAction: { type: 'reply_text', text: '' } },
]);

/**
 * 把内容写到当前卡片上。
 *
 * @param {object} ctx      botplay 上下文（必须有 ctx.card()）
 * @param {string|string[]} text  正文；传数组会按行拼（自动过滤空行）
 * @param {Array}  [buttons]      按钮；空/未传时用 FALLBACK_BUTTONS
 * @param {object} [opts]
 * @param {number} [opts.buttonsPerRow] 每行按钮数（默认 3）
 * @returns {object} ctx.card() 的返回值，便于 `writeCard(...).dirty = true`
 */
export function writeCard(ctx, text, buttons, opts = {}) {
  const c = ctx.card();

  c.contentText = Array.isArray(text)
    ? text.filter((x) => x !== null && x !== undefined && String(x) !== '').join('\n')
    : String(text ?? '');

  const list = Array.isArray(buttons) ? buttons.filter(Boolean) : [];
  c.buttons = list.length > 0 ? list : [...FALLBACK_BUTTONS];

  c.buttonsPerRow = Math.max(
    1,
    Math.min(5, Math.floor(Number(opts.buttonsPerRow) || DEFAULT_BUTTONS_PER_ROW)),
  );

  return c;
}

export default { writeCard, FALLBACK_BUTTONS, DEFAULT_BUTTONS_PER_ROW };
