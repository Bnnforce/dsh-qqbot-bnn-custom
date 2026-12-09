/**
 * paths-snapshot — 跨进程路径快照读取（2026-12-09）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要
 *
 *   同一台机器上原来有 **7 套各自推导路径**的实现：
 *
 *     · 主插件 path-table / path-map / shared-paths / autopilot-paths
 *     · 扩展包 pack-paths / paths-manager
 *     · 状态中心 collect / repair
 *
 *   改一次目录要改 7 处（实测 29 处旧路径引用，漏一处就「静默指向不存在」）。
 *
 * ── 统一做法 ───────────────────────────────────────────────────────────────
 *
 *   主插件（path-table）是**唯一真相源**，它每次算完就落一份扁平快照：
 *
 *     {DSH_HOME}/data/dsh-bnnbotbox/state/paths.snapshot.json
 *
 *   其它进程/包读这个文件即可，不再自己推。
 *
 *   三级回退（拿不到就用下一级，绝不因为读不到就崩）：
 *
 *     ① 进程内：globalThis[Symbol.for('bnnbotbox.paths.v1')]（主插件在线时）
 *     ② 跨进程：paths.snapshot.json
 *     ③ 自己推（调用方兜底）
 *
 * ── 用法 ───────────────────────────────────────────────────────────────────
 *
 *   import { readSnapshot } from './paths-snapshot.mjs';
 *   const p = readSnapshot();
 *   const dataRoot = p?.dataRoot || 自己推();
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 进程内桥的 key（与 dsh-bnnbotbox/lib/index.js 保持一致）。 */
const BRIDGE_KEY = Symbol.for('bnnbotbox.paths.v1');

const SNAPSHOT_MAX_AGE_MS = 24 * 3600_000;   // 超过一天视为过期，调用方自己推

/**
 * 读路径快照。
 *
 * @param {object} [opts]
 * @param {string} [opts.dshHome] 显式指定 DSH_HOME（默认从环境变量推）
 * @param {boolean} [opts.allowStale] 允许用过期快照（默认 false）
 * @returns {object|null} 扁平路径表；拿不到返回 null
 */
export function readSnapshot(opts = {}) {
  // ① 进程内桥（主插件同进程时最快、最准）
  try {
    const b = globalThis[BRIDGE_KEY];
    if (b && typeof b === 'object') {
      // 桥可能挂 {getPaths: fn} 或直接 {key: value}
      if (typeof b.getPaths === 'function') {
        const t = b.getPaths();
        if (Array.isArray(t)) return flatten(t) || null;
      }
      const flat = flattenRecord(b);
      if (flat) return flat;
    }
  } catch { /* 桥坏了走文件 */ }

  // ② 跨进程快照文件
  try {
    const home = String(opts.dshHome || process.env.DSH_HOME || '').trim()
      || join(String(process.env.HOME || '').trim(), '.dsh');
    const f = join(home, 'data', 'dsh-bnnbotbox', 'state', 'paths.snapshot.json');
    if (!existsSync(f)) return null;
    const j = JSON.parse(readFileSync(f, 'utf8'));
    if (!j || typeof j !== 'object') return null;
    if (!opts.allowStale && Number(j.generatedAt || 0)) {
      if (Date.now() - Number(j.generatedAt) > SNAPSHOT_MAX_AGE_MS) return null;
    }
    const flat = flattenRecord(j);
    return flat || null;
  } catch { return null; }
}

/** 把 getTable() 的数组转成扁平 {key: value}。 */
function flatten(table) {
  const out = {};
  for (const row of table || []) {
    const v = String(row?.value ?? '');
    if (!v || /\{[a-z]+\}/i.test(v)) continue;
    out[String(row.key)] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** 把对象里「看起来是路径」的键挑出来。 */
function flattenRecord(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (k === 'generatedAt' || k === 'workspaceSource') continue;
    if (typeof v !== 'string' || !v.startsWith('/')) continue;
    if (/\{[a-z]+\}/i.test(v)) continue;
    out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 只取一个键（常用场景的快捷方式）。
 *
 * @param {string} key
 * @param {object} [opts]
 * @returns {string} 拿不到返回空串
 */
export function readPath(key, opts = {}) {
  const s = readSnapshot(opts);
  return String(s?.[key] ?? '');
}

export default { readSnapshot, readPath };
