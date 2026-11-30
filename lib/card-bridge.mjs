/**
 * card-bridge — 「斜杠指令 → botplay 卡片」的共用实现（2026-11-30）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么拆成单独文件
 *
 *   原来 `/来张图` `/猜拳` `/抽签` `/人格切换` 四个命令**共用一条扩展记录**
 *   （`name` 是个数组），后果：
 *     · QQ 的命令帮助里四个命令挤成一行，描述只有一个，用户看不出区别
 *     · 任何一个命令想单独改描述/用法，都得动同一个文件
 *     · 无法按命令单独统计调用量
 *
 *   现在拆成 4 个独立命令文件，各自有 `name` / `description` / `usage`，
 *   但**共用本文件的 `triggerCard()`** —— 逻辑只有一份，不重复。
 *
 * ── 设计约束 ───────────────────────────────────────────────────────────────
 *   · 失败必须给**人话**（「事件系统未就绪」而不是报错栈）
 *   · 卡片发出后返回空串（不再额外发一条文本，避免刷屏）
 *   · botplay 模块**动态加载**（不 import 宿主内部模块到顶层，避免加载顺序问题）
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { resolveNs } from './instance-ns.mjs';

/** 动态加载 botplay 控制器（失败返回 null，绝不抛）。 */
async function loadBotplay() {
  try {
    const { importPluginModule } = await import('./io/plugin-dist.mjs');
    return await importPluginModule('features/botplay.js');
  } catch { return null; }
}

/**
 * 触发一张 botplay 卡片。
 *
 * @param {object} ctx 命令上下文
 * @param {string} eventId botplay 事件 id（如 'random-image' / 'rps' / 'fortune' / 'persona-switch'）
 * @returns {Promise<string>} 成功返回空串（卡片已发），失败返回人话错误
 */
export async function triggerCard(ctx, eventId) {
  const id = String(eventId || '').trim();
  if (!id) return '内部错误：未指定卡片事件。';

  const M = await loadBotplay();
  if (!M?.triggerBotplay || !M?.resolveCommandTarget) {
    return '事件系统未就绪，请重启 DSH 后再试。';
  }

  let target;
  let triggererId;
  try {
    ({ target, triggererId } = M.resolveCommandTarget(ctx));
  } catch {
    return '无法定位当前会话，请稍后再试。';
  }
  if (!target?.targetId || !triggererId) return '无法定位当前会话，请稍后再试。';

  try {
    const r = await M.triggerBotplay(resolveNs(ctx), target, id, triggererId);
    if (r?.ok) return ''; // 卡片已发出，不再额外回文本
    return r?.msg || `事件「${id}」发卡失败。`;
  } catch (e) {
    return `发卡失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

export default { triggerCard };
