/**
 * 旧指令 → botplay 事件桥
 *
 * 保留老习惯的斜杠入口，但卡片/逻辑统一走 botplay 事件：
 *   /来张图       → random-image
 *   ~~/随心配 /取消配对 → pairing~~ （2026-11-30 下线：pairing.mjs 已随语音/小店归档）
 *
 * 需要当前插件实例已加载 botplay 控制器；找不到就返回明确错误。
 *
 * ★ 2026-11-09：已移除 `/有谁开播了`（主人要求）。
 *   同时删掉了 `botplay/bnn-live.mjs` 事件与 `lib/bnn-live.mjs` 查询逻辑；
 *   备份在 `维护/归档/bnn-live-removal-20261109-1830/`。
 */

// ★★ 2026-11-30 清理（指向已删除模块的入口）：
//
//   `随心配` / `取消配对` 原来映射到 eventId='pairing'，而 `botplay/pairing.mjs`
//   已随「语音/小店归档」（2026-11-29）一起移到 `Bot/归档/语音/pairing.mjs`，
//   `.qqbot-extensions/botplay/` 里**没有这个文件**。
//   上游 `resolveExtCard()` 在模块缺失时返回 { error }，用户敲命令只会看到
//   「事件模块加载失败」或干脆没反应 —— 而且 botplay-events.json 里还留着孤儿登记。
//   这两条入口已跟随功能一起下线；要恢复随心配，先恢复模块再把这行加回来。
//   证据：/api/qqbot-settings/group/botplay-ext/status 返回 pairing.mjs exists:false。
const MAP = new Map([
  ['来张图', 'random-image'],
  ['人格切换', 'persona-switch'],
  // ★ 2026-11-09：猜拳改成 botplay 卡片（盲出）。
  //   原来独立的 commands/猜拳.mjs 直接回文本、而且**暴露她出的手势**，已删除。
  ['猜拳', 'rps'],
  // ★ 2026-11-09 第二轮：抽签也改卡片（先说吉凶 + 再来一签）。
  ['抽签', 'fortune'],
]);

import { resolveNs } from '../lib/instance-ns.mjs';

async function loadBotplay() {
  try {
    const { importPluginModule } = await import('../lib/io/plugin-dist.mjs');
    return await importPluginModule('features/botplay.js');
  } catch { return null; }
}

function nsOf(ctx) {
  // ★ 2026-11-30：统一走 instance-ns（原兜底写死 'im-qqbot-2'）
  return resolveNs(ctx);
}

export default {
  name: [...MAP.keys()],
  usage: '/来张图 /猜拳 /抽签 /人格切换',
  description: '旧斜杠指令入口：转成 botplay 事件卡片（/骰子 见 commands/骰子.mjs，支持参数）',

  async handler(ctx) {
    const name = String(ctx?.command?.name ?? '').trim();
    const eventId = MAP.get(name);
    if (!eventId) return `未知事件指令：${name}`;

    const M = await loadBotplay();
    if (!M?.triggerBotplay || !M?.resolveCommandTarget) return '事件系统未就绪，请重启 DSH 后再试。';
    const { target, triggererId } = M.resolveCommandTarget(ctx);
    if (!target?.targetId || !triggererId) return '无法定位当前会话，请稍后再试。';

    const r = await M.triggerBotplay(nsOf(ctx), target, eventId, triggererId);
    if (r?.ok) return ''; // 卡片已发出，不再额外回文本
    return r?.msg || `事件「${eventId}」发卡失败。`;
  },
};
