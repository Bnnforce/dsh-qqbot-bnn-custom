/**
 * aaa-command-router — 入站分流器（2026-11-30）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要它：**命令和聊天是两件事，不该共用同一套门控。**
 *
 *   事故：群聊里打 `/日历` 但没 @、没叫名字 → 被静默丢弃（不执行、也不回）。
 *   用户以为「斜杠指令全都坏了」，却拿不到任何提示 —— 这是最糟的失败模式。
 *
 *   根因是**顺序**：`addressed-command-gate` 排在链路第一位，它不区分
 *   「这是命令还是聊天」，一律要求 @；而真正处理命令语义的 owner-gate 排在后面。
 *   ⇒ 先过了聊天的门，命令根本没机会走到自己的门。
 *
 * ── 设计：一次判定，两条道 ─────────────────────────────────────────────────
 *
 *   ```
 *                       ┌── command 道 ──→ owner gate → 命令执行
 *   群消息 → 分流器 ────┤
 *                       └── chat 道 ─────→ addressed gate → 价值门 → AI
 *   ```
 *
 *   判定标准极硬：`/` 或 `／` 开头就是命令，其余是聊天。不做语义猜测。
 *
 *   标记写在 `ctx.lane`（字符串），后续门控据此自行决定是否生效：
 *     · `lane === 'command'` → 聊天专属门控（@ 门、价值门）**必须让路**
 *     · `lane === 'chat'`    → 走到这里说明不是命令，按聊天规则处理
 *
 * ── 两条道的规则差异（这张表是本节的核心）──────────────────────────────────
 *
 *   | 门控         | command 道 | chat 道 |
 *   |--------------|-----------|---------|
 *   | 要求 @        | 否        | 是      |
 *   | 价值门        | 不走      | 走      |
 *   | 权限检查      | 是        | 否      |
 *   | 被拦截时      | **必须告知** | 静默    |
 *
 *   最后一行最关键：命令失败要说话，聊天拦截要闭嘴。
 *   把命令当聊天处理，就是「静默丢弃」这个 bug 的来源。
 * ═══════════════════════════════════════════════════════════════════════════
 */

export const name = 'command-router';

import { addressed } from '../lib/name.mjs';

/** 命令前缀（半角与全角都算）。 */
const CMD_PREFIX = /^\s*[/／]/;

/**
 * 规整文本：去零宽字符、去掉 @ 前缀与「★主人」标记，把全角斜杠归一。
 *
 * 与 owner-gate 保持同一套清洗逻辑，避免两处判定口径不一致。
 * @param {object} ctx
 * @returns {string}
 */
function normalizedText(ctx) {
  let s = String(ctx?.text ?? '').replace(/[\u200b\u200c\u200d\ufeff]/g, '').trimStart();
  for (let i = 0; i < 5; i++) {
    const before = s;
    s = s
      .replace(/^★主人\s*/u, '')
      .replace(/^(?:<@[^>]+>|@[^\s]+)\s*/u, '')
      .replace(/^／/, '/')
      .trimStart();
    if (s === before) break;
  }
  return s;
}

/**
 * 判定一条消息属于哪条道。
 *
 * @param {object} ctx
 * @returns {'command'|'chat'}
 */
export function laneOf(ctx) {
  return CMD_PREFIX.test(normalizedText(ctx)) ? 'command' : 'chat';
}

export async function onInbound(ctx, next) {
  try {
    const lane = laneOf(ctx);
    // 标记写回 ctx：后续门控（owner-gate 等）据此让路
    // （原 interject-score 已于 2026-11-30 删除：功能与官方 value-score 重叠，
    //   且那套关键词规则正是官方实测淘汰的方案，从未启用过。）
    try { ctx.lane = lane; } catch { /* 冻结对象时忽略，后面各自再判一次 */ }

    // ── chat 道：保留原有的「群聊没叫我不回」规则（P0G）
    //    这一步只管**聊天**；命令不经过这里。
    if (lane === 'chat') {
      if (String(ctx?.scope ?? '') === 'group' && !addressed(ctx)) {
        // 静默拦截是正确的：闲聊时不该刷屏，也不需要解释
        try {
          await ctx?.annihilate?.({ reason: '群聊未 @/叫名字，忽略', ownerAck: false });
        } catch { /* ignore */ }
        return;
      }
    }

    // ── command 道：直接放行给命令层。
    //    权限、存在性、限流都交给命令层自己的门（owner-gate + 宿主命令分发）。
    return next();
  } catch {
    // 分流器自己出错 → 放行（fail-open）。宁可让后面的门去判，也不在这里吞消息。
  }
  return next();
}

export default { name, laneOf, onInbound };
