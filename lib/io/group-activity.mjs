/**
 * group-activity — 判断「这个群现在是不是有人在说话」（2026-12-02）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要
 *
 *   实测日志：
 *     [卡片] 官方 card 返回 false（多为主动消息窗口过期）
 *   连续出现 6 次（11-23、11-26、11-27、11-30 …）。
 *
 *   QQ 群聊发**图文卡片**必须有「被动回复窗口」：群友 5 分钟内说过话，
 *   机器人才能带 msg_id 回复。而主动逛多在凌晨（03:57、04:06）跑，
 *   那时候群里绝对没人 ⇒ 卡片必然失败 ⇒ 降级成纯文本 + 丑预览。
 *
 *   所以需要两个能力：
 *     ① 判断「现在有没有窗口」（决定发卡片还是发文字）
 *     ② 判断「这个群最近活不活跃」（决定要不要主动逛）
 *
 * ── 窗口到底多长 ──────────────────────────────────────────────────────────
 *   QQ 官方文档与实测错误码都说 **5 分钟**：
 *     304103   被动回复的 msg_id 已过期(窗口 5 分钟)
 *     40034005 回复的 msg_id 已过期(被动回复 5 分钟内有效)
 *   这里取 4 分钟作为安全值（留 1 分钟给网络与处理延迟）。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** 被动回复窗口的安全值（官方 5 分钟，留 1 分钟余量）。 */
export const REPLY_WINDOW_MS = 4 * 60 * 1000;

/** 判定「群活跃」的回看时长（默认 30 分钟）。 */
export const ACTIVE_LOOKBACK_MS = 30 * 60 * 1000;

/**
 * 读一个群今天的消息流水，返回最后一条**群友**发言的时间戳。
 *
 * 数据源：`{dataRoot}/.qqbot/msg-history/group_<gid>/YYYY-MM-DD.jsonl`
 * 每行 `{t, s, x}`：t=时间戳(ms)，s='self'|其他，x=文本。
 *
 * @param {object} p
 * @param {string} p.dataRoot
 * @param {string} p.gid
 * @param {number} [p.now]
 * @returns {number} 最后群友发言时间戳；读不到返回 0
 */
export function lastHumanMessageAt(p) {
  try {
    const dataRoot = String(p?.dataRoot || '');
    const gid = String(p?.gid || '');
    if (!dataRoot || !gid) return 0;

    const nowMs = Number(p?.now) || Date.now();
    const d = new Date(nowMs);
    const pad = (n) => String(n).padStart(2, '0');
    const day = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

    const dir = join(dataRoot, '.qqbot', 'msg-history');
    if (!existsSync(dir)) return 0;

    // 目录名可能是 group_<gid> 或 group_<gid>...（有的带后缀）
    let file = '';
    for (const name of readdirSync(dir)) {
      if (!name.startsWith('group_')) continue;
      if (!name.includes(gid)) continue;
      const f = join(dir, name, day + '.jsonl');
      if (existsSync(f)) { file = f; break; }
    }
    if (!file) return 0;

    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    // 从后往前找第一条群友消息（'self' = 机器人自己）
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const row = JSON.parse(lines[i]);
        if (row?.s === 'self') continue;
        const t = Number(row?.t);
        if (Number.isFinite(t) && t > 0) return t;
      } catch { /* 单行坏了跳过 */ }
    }
    return 0;
  } catch { return 0; }
}

/**
 * 现在有没有「被动回复窗口」（决定能不能发卡片）。
 *
 * @param {object} p 同 lastHumanMessageAt
 * @returns {{has:boolean, ageMs:number, lastAt:number}}
 */
export function hasReplyWindow(p) {
  const nowMs = Number(p?.now) || Date.now();
  const lastAt = lastHumanMessageAt({ ...p, now: nowMs });
  if (!lastAt) return { has: false, ageMs: Infinity, lastAt: 0 };
  const ageMs = nowMs - lastAt;
  return { has: ageMs >= 0 && ageMs <= REPLY_WINDOW_MS, ageMs, lastAt };
}

/**
 * 这个群最近活不活跃（决定要不要主动逛）。
 *
 * @param {object} p 同 lastHumanMessageAt + lookbackMs
 * @returns {{active:boolean, ageMs:number, lastAt:number}}
 */
export function isGroupActive(p) {
  const nowMs = Number(p?.now) || Date.now();
  const lookback = Number(p?.lookbackMs) > 0 ? Number(p.lookbackMs) : ACTIVE_LOOKBACK_MS;
  const lastAt = lastHumanMessageAt({ ...p, now: nowMs });
  if (!lastAt) return { active: false, ageMs: Infinity, lastAt: 0 };
  const ageMs = nowMs - lastAt;
  return { active: ageMs >= 0 && ageMs <= lookback, ageMs, lastAt };
}

export default { REPLY_WINDOW_MS, ACTIVE_LOOKBACK_MS, lastHumanMessageAt, hasReplyWindow, isGroupActive };
