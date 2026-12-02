/**
 * botplay-events — 事件注册表自愈（2026-12-02）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要
 *
 *   2026-12-02 实测事故：`{dataRoot}/.qqbot/botplay-events.json` 丢了 ⇒
 *   事件注册表为空 ⇒ `findEvent('playground')` 找不到 ⇒
 *   **所有 botplay 按钮点击都返回「事件不存在」**（玩法 10 个 + 结缘 + 骰子 + 签到…）。
 *
 *   这类「运行时配置丢了就整块功能消失」的问题，
 *   应该在检测到时自己补回来，而不是等人发现。
 *
 * ── 本模块做什么 ──────────────────────────────────────────────────────────
 *   `ensureBotplayEvents()`：
 *     ① 文件存在且事件齐全 → 什么都不做（不碰 IO）
 *     ② 文件缺失 → 用内置模板重建
 *     ③ 文件存在但缺事件 → 补齐缺失的（保留用户已有配置）
 *     ④ 校验 `file` 指向的 .mjs 真实存在（缺文件的不登记）
 *     ⑤ 每个事件都配**兜底按钮**（模块不产按钮时框架回退，否则 QQ 拒发卡片）
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * 事件模板。`fb` 是「模块没给按钮」时框架回退用的，**必须有**。
 */
export const EVENT_TEMPLATE = Object.freeze([
  { id: 'daily-checkin', name: '签到', file: 'daily-checkin.mjs', buttonsPerRow: 1, fb: { id: 'checkin', label: '✅ 签到' } },
  { id: 'fortune', name: '抽签', file: 'fortune.mjs', buttonsPerRow: 1, fb: { id: 'draw', label: '🎴 抽一签' } },
  { id: 'rps', name: '猜拳', file: 'rps.mjs', buttonsPerRow: 3, fb: { id: 'rock', label: '✊ 石头' } },
  { id: 'dice', name: '骰子', file: 'dice.mjs', buttonsPerRow: 1, fb: { id: 'roll', label: '🎲 掷一次' } },
  { id: 'points-board', name: '排行榜', file: 'points-board.mjs', buttonsPerRow: 1, fb: { id: 'refresh', label: '📊 刷新榜单' } },
  { id: 'wake-lottery', name: '唤醒抽奖', file: 'wake-lottery.mjs', buttonsPerRow: 1, fb: { id: 'draw', label: '🎁 抽一个' } },
  { id: 'pairing', name: '结缘', file: 'pairing.mjs', buttonsPerRow: 1, fb: { id: 'draw', label: '💞 求个缘' } },
  { id: 'calendar', name: '日历', file: 'calendar.mjs', buttonsPerRow: 1, fb: { id: 'retry', label: '🔄 刷新' } },
  { id: 'random-image', name: '来张图', file: 'random-image.mjs', buttonsPerRow: 1, fb: { id: 'again', label: '🖼 再来一张' } },
  { id: 'persona-switch', name: '人格切换', file: 'persona-switch.mjs', buttonsPerRow: 1, fb: { id: 'list', label: '🎭 看可选人格' } },
  { id: 'playground', name: '玩法', file: 'playground.mjs', buttonsPerRow: 3, fb: { id: 'play:0', label: '📅 签到' } },
]);

function fbButton(t) {
  return { id: t.fb.id, label: t.fb.label, style: 1, botAction: { type: 'reply_text', text: '' } };
}

function toEvent(t) {
  return {
    id: t.id,
    name: t.name,
    file: t.file,
    contentText: '',
    maxClicks: 0,
    expireSec: 3600,
    perm: { type: 'all', userIds: [] },
    buttonsPerRow: t.buttonsPerRow,
    buttons: [fbButton(t)],
  };
}

/**
 * 确保事件注册表完整。
 *
 * @param {{dataRoot:string}} p
 * @returns {{ok:boolean, created:boolean, added:string[], removed:string[], total:number, reason?:string}}
 */
export function ensureBotplayEvents(p) {
  const out = { ok: false, created: false, added: [], removed: [], total: 0 };
  try {
    const dataRoot = String(p?.dataRoot || '').trim();
    if (!dataRoot) return { ...out, reason: '没有 dataRoot' };

    const cfgFile = join(dataRoot, '.qqbot', 'botplay-events.json');
    const botplayDir = join(dataRoot, '.qqbot-extensions', 'botplay');

    let existing = [];
    const hadFile = existsSync(cfgFile);
    if (hadFile) {
      try {
        const j = JSON.parse(readFileSync(cfgFile, 'utf8'));
        existing = Array.isArray(j) ? j : (Array.isArray(j?.events) ? j.events : []);
      } catch { existing = []; }
    }

    const byId = new Map();
    for (const e of existing) {
      if (!e?.id) continue;
      const file = String(e.file || '');
      if (file && !existsSync(join(botplayDir, file))) { out.removed.push(e.id); continue; }
      if (!Array.isArray(e.buttons) || e.buttons.length === 0) {
        const t = EVENT_TEMPLATE.find((x) => x.id === e.id);
        if (t) e.buttons = [fbButton(t)];
      }
      byId.set(e.id, e);
    }

    for (const t of EVENT_TEMPLATE) {
      if (byId.has(t.id)) continue;
      if (!existsSync(join(botplayDir, t.file))) continue;
      byId.set(t.id, toEvent(t));
      out.added.push(t.id);
    }

    const events = [...byId.values()];
    out.total = events.length;

    if (hadFile && !out.added.length && !out.removed.length) return { ...out, ok: true };

    mkdirSync(dirname(cfgFile), { recursive: true });
    const text = JSON.stringify({ version: 1, events }, null, 2) + '\n';
    const tmp = cfgFile + '.tmp-' + process.pid;
    writeFileSync(tmp, text, 'utf8');
    try { renameSync(tmp, cfgFile); } catch { writeFileSync(cfgFile, text, 'utf8'); }

    out.created = !hadFile;
    out.ok = true;
    return out;
  } catch (e) {
    return { ...out, reason: e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120) };
  }
}

export default { EVENT_TEMPLATE, ensureBotplayEvents };
