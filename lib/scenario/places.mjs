/**
 * scenario/places — 读取场所表（`场景/<name>/场所.md`）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 文件格式（极简，非程序员可改）
 *
 *   ```markdown
 *   ## morning
 *   - 黄金庭园的长廊
 *   - 厨房
 *
 *   ## afternoon
 *   - 露台
 *   ```
 *
 *   小节名 = 时段 id（与 scene.json 的 slots[].id 对应）。
 *   若写了 `## 默认`，则任一时段没配到的都会退回到它。
 *
 * ── 失败关闭 ────────────────────────────────────────────────────────────────
 *   文件不存在 / 解析不出 → 返回空对象 ⇒ 上游拿不到场所就不会编造地点。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenarioDir } from './store.mjs';

/** 场所文件名（约定）。 */
const PLACES_FILE = '场所.md';

/**
 * 解析场所表：`## 时段id` → `- 地点` 列表。
 *
 * @param {string} text
 * @returns {Record<string, string[]>} 形如 { morning: ['厨房', ...], afternoon: [...] }
 */
export function parsePlaces(text) {
  const out = {};
  let cur = '';
  for (const line of String(text || '').split('\n')) {
    const h = line.match(/^#{1,3}\s+(.+?)\s*$/);
    if (h) { cur = h[1].trim(); continue; }
    if (!cur) continue;
    const item = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (!item) continue;
    const v = String(item[1]).trim();
    if (!v) continue;
    if (!out[cur]) out[cur] = [];
    out[cur].push(v);
  }
  return out;
}

/**
 * 读某场景的场所表。
 *
 * @param {string} name 场景名
 * @returns {Record<string, string[]>}
 */
export function readPlaces(name) {
  const file = join(scenarioDir(name), PLACES_FILE);
  try {
    if (!existsSync(file)) return {};
    return parsePlaces(readFileSync(file, 'utf8'));
  } catch { return {}; }
}

/**
 * 取某时段的场所列表；该时段没配则回落到 `默认` 小节。
 *
 * @param {Record<string,string[]>} places
 * @param {string} slotId
 * @returns {string[]}
 */
export function placesForSlot(places, slotId) {
  const p = places && typeof places === 'object' ? places : {};
  const own = p[String(slotId || '')];
  if (Array.isArray(own) && own.length) return own;
  const fallback = p['默认'];
  return Array.isArray(fallback) && fallback.length ? fallback : [];
}

export default { parsePlaces, readPlaces, placesForSlot };
