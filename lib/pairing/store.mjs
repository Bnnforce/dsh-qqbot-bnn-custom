/**
 * pairing/store — 结缘状态（按天存储，自动过期）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 数据形状
 *
 *   {EXT_DATA}/pairing/group_<gid>.json
 *   {
 *     "version": 1,
 *     "gid": "...",
 *     "days": {
 *       "2026-11-30": {
 *         "<发起人openid>": {
 *           "target": "<被抽中openid>",
 *           "targetName": "三月的肥鱼",
 *           "score": 87, "tier": "blessed", "tierLabel": "上上签",
 *           "verdict": "...", "commonality": "...",
 *           "points": 12, "at": 1796042400000
 *         }
 *       }
 *     }
 *     "history": { "<被抽中openid>": ["2026-11-30", ...] }
 *   }
 *
 * ── 设计要点 ───────────────────────────────────────────────────────────────
 *   ① **按天存**：天然过期，读的时候只取今天，不用定时清理
 *   ② **只保留 7 天**：`pruneOld()` 在写之前跑一次，幂等
 *   ③ **history 单独存**：用于加权（最近被抽中过的人权重低），
 *      不从 days 反推 —— 反推要遍历所有天，且发起人视角的记录里目标不唯一
 *   ④ **一人一天一次**：`hasDrawnToday()` 判重，防止换号刷分
 *
 * ── 失败关闭 ───────────────────────────────────────────────────────────────
 *   所有函数失败返回安全默认（null / false / 空对象），**绝不抛**。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { EXT_DATA } from '../pack-paths.mjs';
import { writeJsonAtomic } from '../pure/atomic.mjs';

/** 保留天数。 */
const KEEP_DAYS = 7;

/** 状态根目录。 */
export function rootDir() {
  return join(EXT_DATA, 'pairing');
}

/** 群 id 安全化（32 位 hex，防穿越）。 */
function safeGid(gid) {
  const g = String(gid || '').replace(/[^0-9A-Za-z_-]/g, '');
  return g || 'unknown';
}

/** 某群的状态文件路径。 */
export function stateFile(gid) {
  return join(rootDir(), `group_${safeGid(gid)}.json`);
}

/** 日期键（本地时区 YYYY-MM-DD）。 */
export function dateKey(now) {
  const d = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 空状态。 */
function emptyState(gid) {
  return { version: 1, gid: safeGid(gid), days: {}, history: {} };
}

/**
 * 读某群状态。
 * @param {string} gid
 * @returns {object} 永远返回合法对象
 */
export function readState(gid) {
  const f = stateFile(gid);
  try {
    if (!existsSync(f)) return emptyState(gid);
    const j = JSON.parse(readFileSync(f, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return emptyState(gid);
    if (!j.days || typeof j.days !== 'object') j.days = {};
    if (!j.history || typeof j.history !== 'object') j.history = {};
    j.version = 1;
    j.gid = safeGid(gid);
    return j;
  } catch {
    return emptyState(gid);
  }
}

/**
 * 写某群状态（原子写）。
 * @returns {boolean}
 */
export function writeState(gid, st) {
  try {
    mkdirSync(rootDir(), { recursive: true });
    const ok = writeJsonAtomic(stateFile(gid), st);
    return ok !== false;
  } catch { return false; }
}

/**
 * 清理超过 KEEP_DAYS 的日期键（幂等，失败静默）。
 * @param {object} st
 * @returns {number} 删了几个日期
 */
export function pruneOld(st, now) {
  try {
    const days = st?.days;
    if (!days || typeof days !== 'object') return 0;
    const cutoff = dateKey((Number.isFinite(Number(now)) ? Number(now) : Date.now()) - KEEP_DAYS * 86400000);
    let removed = 0;
    for (const k of Object.keys(days)) {
      if (k < cutoff) { delete days[k]; removed += 1; }
    }
    // history 里的日期也一起清
    for (const oid of Object.keys(st.history || {})) {
      const arr = Array.isArray(st.history[oid]) ? st.history[oid] : [];
      const kept = arr.filter((d) => d >= cutoff);
      if (kept.length) st.history[oid] = kept;
      else delete st.history[oid];
    }
    return removed;
  } catch { return 0; }
}

/**
 * 某人今天是否已经结过缘。
 * @param {object} st
 * @param {string} openid
 * @param {number} [now]
 * @returns {object|null} 有记录返回那条，否则 null
 */
export function getTodayRecord(st, openid, now) {
  const k = dateKey(now);
  const day = st?.days?.[k];
  if (!day || typeof day !== 'object') return null;
  const rec = day[String(openid || '')];
  return rec && typeof rec === 'object' ? rec : null;
}

/**
 * 记录一次结缘。
 *
 * @param {string} gid
 * @param {string} fromOpenid 发起人
 * @param {object} rec { target, targetName, score, tier, tierLabel, verdict, commonality, points }
 * @param {number} [now]
 * @returns {boolean}
 */
export function saveRecord(gid, fromOpenid, rec, now) {
  try {
    const st = readState(gid);
    pruneOld(st, now);
    const k = dateKey(now);
    if (!st.days[k] || typeof st.days[k] !== 'object') st.days[k] = {};
    st.days[k][String(fromOpenid || '')] = {
      target: String(rec?.target || ''),
      targetName: String(rec?.targetName || ''),
      score: Number(rec?.score || 0),
      tier: String(rec?.tier || ''),
      tierLabel: String(rec?.tierLabel || ''),
      verdict: String(rec?.verdict || ''),
      commonality: String(rec?.commonality || ''),
      points: Number(rec?.points || 0),
      at: Number.isFinite(Number(rec?.at)) ? Number(rec.at) : (Number.isFinite(Number(now)) ? Number(now) : Date.now()),
    };
    // 记进 history（供加权用）
    const tgt = String(rec?.target || '');
    if (tgt) {
      if (!Array.isArray(st.history[tgt])) st.history[tgt] = [];
      if (!st.history[tgt].includes(k)) st.history[tgt].push(k);
    }
    return writeState(gid, st);
  } catch { return false; }
}

/**
 * 某人最近 N 天内被抽中过几次（加权用）。
 * @param {object} st
 * @param {string} openid
 * @param {number} days
 * @param {number} [now]
 * @returns {number}
 */
export function recentHits(st, openid, days, now) {
  try {
    const arr = st?.history?.[String(openid || '')];
    if (!Array.isArray(arr) || !arr.length) return 0;
    const n = Number(days) > 0 ? Number(days) : 3;
    const cutoff = dateKey((Number.isFinite(Number(now)) ? Number(now) : Date.now()) - n * 86400000);
    return arr.filter((d) => String(d) >= cutoff).length;
  } catch { return 0; }
}

/**
 * 清空某群全部结缘数据（主人用）。
 * @returns {boolean}
 */
export function clearState(gid) {
  try {
    const f = stateFile(gid);
    if (existsSync(f)) unlinkSync(f);
    return true;
  } catch { return false; }
}

export default {
  rootDir, stateFile, dateKey, readState, writeState, pruneOld,
  getTodayRecord, saveRecord, recentHits, clearState,
};
