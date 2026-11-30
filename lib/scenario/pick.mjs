/**
 * scenario/pick — 按「时段 + 种子」挑选场景片段（纯函数，零 LLM）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 三条铁律（改这个文件前先读）
 *
 *   ① **纯函数**：同一个 (scene, slot, seed) 必须永远得到同一个结果。
 *      不读文件、不看表、不用 Math.random。
 *      理由：「凌晨三点为什么在发呆」这类问题必须可复现，否则线上只能靠猜。
 *
 *   ② **没有就没有**：场景缺场所/人物/描述时返回空字段，不编造。
 *      宁可少一句环境描写，也不能凭空生成一个不存在的地方。
 *
 *   ③ **零 LLM**：每小时 × 群数 的调用量不能靠模型，全部本地挑选。
 *
 * ── 为什么需要「种子」──────────────────────────────────────────────────────
 *   如果纯随机，同一小时内多群触发会各挑一句，日志里同一时段出现多个版本，
 *   排查时无法判断「哪句才是那一小时的真实状态」。
 *   用 `<gid>|<小时>` 做种子，则同群同小时**必然同一句**，重跑可复现。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { readPerson, readAllPeople, pickSection } from './people.mjs';
import { readPlaces, placesForSlot } from './places.mjs';

// ─────────────────────────────────────────────────────────────────────────
// 一、确定性随机
// ─────────────────────────────────────────────────────────────────────────

/**
 * 字符串 → 32 位无符号整数（FNV-1a）。稳定、跨进程一致。
 * @param {string} s
 * @returns {number}
 */
export function hashSeed(s) {
  const str = String(s ?? '');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * mulberry32：小而稳的 PRNG。同 seed 必然同序列。
 * @param {number} a
 * @returns {() => number}
 */
function mulberry32(a) {
  let t = a >>> 0;
  return function next() {
    t = (t + 0x6D2B79F5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 按 seed 从数组里取一个元素（空数组返回 undefined）。
 * @template T
 * @param {T[]} arr
 * @param {string} seed
 * @returns {T|undefined}
 */
export function pickBySeed(arr, seed) {
  if (!Array.isArray(arr) || !arr.length) return undefined;
  const rng = mulberry32(hashSeed(seed));
  const idx = Math.floor(rng() * arr.length);
  return arr[idx < 0 ? 0 : (idx >= arr.length ? arr.length - 1 : idx)];
}

// ─────────────────────────────────────────────────────────────────────────
// 二、时段解析
// ─────────────────────────────────────────────────────────────────────────

/**
 * 默认时段表（scene.json 未提供 slots 时使用，也是模板的默认值）。
 * 「from/to」为左闭右开的小时区间；跨零点（如 22→2）由 to < from 表示。
 */
export const DEFAULT_SLOTS = Object.freeze([
  { id: 'morning',     from: 6,  to: 11, label: '清晨' },
  { id: 'afternoon',   from: 11, to: 17, label: '午后' },
  { id: 'evening',     from: 17, to: 22, label: '傍晚' },
  { id: 'late_night',  from: 22, to: 2,  label: '深夜' },
  { id: 'small_hours', from: 2,  to: 6,  label: '凌晨' },
]);

/**
 * 判定某个小时属于哪个时段。
 *
 * @param {number} hour 0-23
 * @param {Array<object>} [slots] 自定义时段表
 * @returns {{id:string,label:string}|null}
 */
export function slotOfHour(hour, slots) {
  const h = Number(hour);
  if (!Number.isFinite(h)) return null;
  const table = Array.isArray(slots) && slots.length ? slots : DEFAULT_SLOTS;
  for (const s of table) {
    const from = Number(s?.from);
    const to = Number(s?.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    // 跨零点：from > to 表示 [from,24) ∪ [0,to)
    const hit = from <= to
      ? (h >= from && h < to)
      : (h >= from || h < to);
    if (hit) return { id: String(s.id || ''), label: String(s.label || '') };
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────
// 三、组装场景片段
// ─────────────────────────────────────────────────────────────────────────

/**
 * 为一个「场景 + 时段」挑选片段。
 *
 * 返回的字段都是**可选**的：没有就给空串，调用方自行决定要不要用。
 *
 * @param {object} p
 * @param {string} p.name        场景名
 * @param {string} p.seed        稳定种子（建议 `<gid>|<hour>`）
 * @param {number} p.hour        0-23
 * @param {Array<object>} [p.slots] 自定义时段表
 * @param {object} [p.places]    预解析的场所（{ [slotId]: string[] }），可选
 * @param {boolean} [p.includePeople] 是否附带一个人物（默认 true）
 * @returns {{slot:object|null, place:string, person:object|null, personLine:string}}
 */
export function pickScene(p) {
  const { name, seed, hour, slots, places, includePeople } = p || {};
  const slot = slotOfHour(hour, slots);
  const empty = { slot, place: '', person: null, personLine: '' };
  if (!slot) return empty;

  // ① 场所：传入优先，否则现读 场所.md；都没有就不给（不编造地点）
  let place = '';
  try {
    let table = places && typeof places === 'object' ? places : null;
    if (!table) table = readPlaces(name);
    const arr = placesForSlot(table, slot.id);
    if (Array.isArray(arr) && arr.length) {
      place = String(pickBySeed(arr, `${seed}|place`) || '').trim();
    }
  } catch { place = ''; }

  // ② 人物：按种子挑一个人，再取他/她的「关系」或「近况」一句
  let person = null;
  let personLine = '';
  if (includePeople !== false) {
    try {
      const all = readAllPeople(name);
      if (all.length) {
        const chosen = pickBySeed(all, `${seed}|person`);
        if (chosen) {
          person = { name: chosen.name };
          // 优先「近况」（更有当下的味道），退而「关系」
          const near = pickSection(chosen, '近况');
          personLine = near || pickSection(chosen, '关系');
        }
      }
    } catch { person = null; personLine = ''; }
  }

  return { slot, place, person, personLine };
}

/**
 * 读某个人物的完整信息（供命令/卡片按需展示，不走挑选）。
 * @param {string} name 场景名
 * @param {string} person 人物名
 */
export function getPerson(name, person) {
  return readPerson(name, person);
}

export default { hashSeed, pickBySeed, slotOfHour, pickScene, getPerson, DEFAULT_SLOTS };
