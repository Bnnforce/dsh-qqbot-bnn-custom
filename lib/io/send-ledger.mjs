/**
 * send-ledger — 跨链共享的「今天这个群总共说了几条」（2026-12-01 新增）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 要解决的问题（子智能体审查实测）
 *
 *   机器人有四条**独立的主动发送链**：
 *
 *   | 链 | 谁实现 | 自己的日上限 |
 *   |---|---|---|
 *   | 心跳 heartbeat | botbox | max_daily=5 |
 *   | own-time 自我时间 | botbox | dailyMax=4 |
 *   | 生活流 life-stream | 扩展包 | lifeStreamDailyMax=3 |
 *   | 主动逛 roam | 扩展包 | 自己的预算 |
 *
 *   全都写同一个 outbox，**但各记各的账、互不知情** ⇒
 *   单群上限 = 5+4+3+1 ≈ **10 条/天**，而今天群里真人只有 6 条 ——
 *   「机器人比群友话还多」就是这么来的。
 *
 * ── 设计 ──────────────────────────────────────────────────────────────────
 *   一个**按 (群, 日期) 计数**的共享文件，任何链发之前先问一句：
 *     「这个群今天总共还剩多少额度？」
 *
 *   总预算默认 8 条/群/天（可配置），各链自己的上限仍然生效，
 *   但**两者取小** —— 任何一条链都不能靠自己的额度绕过全局上限。
 *
 *   为什么用文件而不是内存：
 *     · 四条链分属**两个进程**（插件 / 扩展包 hook），内存不共享
 *     · 重启后额度不能清零（否则一天能刷两轮）
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 全局默认：每群每天所有主动链加起来最多几条。 */
export const DEFAULT_DAILY_TOTAL = 8;

/** 本地日期键。 */
export function dayKey(nowMs) {
  const d = new Date(Number(nowMs) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 账本文件路径。
 * @param {string} stateRoot 通常是 {PERSONA_DATA_ROOT}/state
 * @returns {string}
 */
export function ledgerFile(stateRoot) {
  const root = String(stateRoot || '').trim();
  if (!root) return '';
  return join(root, 'send-ledger.json');
}

function readAll(file) {
  try {
    if (!file || !existsSync(file)) return {};
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

function writeAll(file, db) {
  try {
    if (!file) return false;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(db, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/**
 * 查这个群今天**所有链**已经发了几条。
 *
 * @param {string} stateRoot
 * @param {string} gid
 * @param {number} [now]
 * @returns {number}
 */
export function countToday(stateRoot, gid, now) {
  const db = readAll(ledgerFile(stateRoot));
  const day = dayKey(now);
  const row = db[day] && typeof db[day] === 'object' ? db[day] : {};
  const g = row[String(gid || '')];
  if (!g || typeof g !== 'object') return 0;
  let n = 0;
  for (const v of Object.values(g)) n += Number(v) || 0;
  return n;
}

/**
 * 还能不能发。
 *
 * @param {object} p
 * @param {string} p.stateRoot
 * @param {string} p.gid
 * @param {number} [p.now]
 * @param {number} [p.dailyTotal] 全局上限（默认 8）
 * @param {number} [p.chainMax] 本链自己的上限（可选，取小）
 * @returns {{allowed:boolean, used:number, remaining:number, limit:number, reason?:string}}
 */
export function canSend(p) {
  const total = Number.isFinite(Number(p?.dailyTotal)) && Number(p.dailyTotal) > 0
    ? Number(p.dailyTotal)
    : DEFAULT_DAILY_TOTAL;
  const used = countToday(p?.stateRoot, p?.gid, p?.now);
  const chainMax = Number(p?.chainMax);
  const limit = Number.isFinite(chainMax) && chainMax >= 0 ? Math.min(total, chainMax) : total;
  const remaining = Math.max(0, limit - used);
  if (remaining <= 0) {
    return { allowed: false, used, remaining: 0, limit, reason: 'global-daily-limit' };
  }
  return { allowed: true, used, remaining, limit };
}

/**
 * 记一条（发送成功后调用）。
 *
 * @param {string} stateRoot
 * @param {string} gid
 * @param {string} chain 链名（heartbeat / own-time / life-stream / roam …）
 * @param {number} [now]
 * @returns {boolean}
 */
export function recordSend(stateRoot, gid, chain, now) {
  try {
    const file = ledgerFile(stateRoot);
    if (!file) return false;
    const db = readAll(file);
    const day = dayKey(now);
    if (!db[day] || typeof db[day] !== 'object') db[day] = {};
    const key = String(gid || '');
    if (!db[day][key] || typeof db[day][key] !== 'object') db[day][key] = {};
    const g = db[day][key];
    const c = String(chain || 'unknown');
    g[c] = (Number(g[c]) || 0) + 1;
    // 只保留最近 7 天（防止无限增长）
    const keep = new Set();
    for (let i = 0; i < 7; i += 1) keep.add(dayKey(Date.now() - i * 86400000));
    for (const k of Object.keys(db)) if (!keep.has(k)) delete db[k];
    return writeAll(file, db);
  } catch { return false; }
}

/**
 * 今天各链的分布（诊断用）。
 * @param {string} stateRoot
 * @param {string} gid
 * @param {number} [now]
 * @returns {object}
 */
export function breakdown(stateRoot, gid, now) {
  const db = readAll(ledgerFile(stateRoot));
  const day = dayKey(now);
  const row = db[day] && typeof db[day] === 'object' ? db[day] : {};
  const g = row[String(gid || '')];
  return g && typeof g === 'object' ? { ...g } : {};
}

export default {
  DEFAULT_DAILY_TOTAL, dayKey, ledgerFile, countToday, canSend, recordSend, breakdown,
};
