/**
 * persona-runtime-config — 读「运行时人格配置」（2026-12-01 新增）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 要解决的问题（主人实测发现：配置写了却不生效）
 *
 *   项目里有**两套人格配置**，字段完全不同：
 *
 *   | 文件 | 谁读写 | 内容 |
 *   |---|---|---|
 *   | `{PERSONA_ROOT}/persona-config.json` | 扩展包 readConfig() | 只有 4 个键（version/defaultPersona/rulesDir/personasDir） |
 *   | `~/.dsh/data/dsh-anti-ai-persona/persona-configs/<人格>.json` | botbox 插件 | **25 个键**，含全部运行时限制 |
 *
 *   而所有「生活流频率/时段」的限制都在**第二套**里：
 *     lifeStreamEnabled / lifeStreamDailyMax / lifeStreamMinGapMin
 *     lifeStreamHoursFrom / lifeStreamHoursTo / heartbeat_config / own_time_config …
 *
 *   扩展包从来没读过它们 ⇒ 配置形同废纸：
 *     配置写「每天最多 3 条」，实测发了 16 条（5 倍多）。
 *
 * ── 为什么不直接改 readConfig() ─────────────────────────────────────────────
 *   readConfig() 是**结构配置**（目录在哪、默认人格是谁），语义完全不同。
 *   混在一起会让「人格目录」和「行为限制」耦合，开源移植时更难解释。
 *   所以单独一层：**只读、只暴露运行时旋钮，带默认值**。
 *
 * ── 为什么用「读另一套」而不是「合并成一个文件」 ─────────────────────────────
 *   botbox 那份是**它自己写的**（用户在面板里改），我们只读不写，避免两边打架。
 *   写回仍然是 botbox 的事。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PERSONA_ROOT } from '../dirs.mjs';
import { readConfig } from './persona-store.mjs';

/** botbox 的运行时配置根（可用环境变量覆盖，与 botbox 同源）。 */
export function runtimeConfigRoot() {
  const env = String(process.env.BNN_PERSONA_ROOT || process.env.DSH_PERSONA_ROOT || '').trim();
  if (env) return env;
  const home = String(process.env.DSH_HOME || join(process.env.HOME || '', '.dsh')).trim();
  return join(home, 'data', 'dsh-anti-ai-persona');
}

/**
 * 解析当前人格 ID（用于找 persona-configs/<id>.json）。
 *
 * 顺序：结构配置的 defaultPersona → 目录里唯一的那个 → 空串
 *
 * @returns {string}
 */
export function currentPersonaId() {
  try {
    const cfg = readConfig();
    const named = String(cfg?.defaultPersona || '').trim();
    if (named) return named;
  } catch { /* 落到目录探测 */ }
  try {
    const dir = join(runtimeConfigRoot(), 'persona-configs');
    if (!existsSync(dir)) return '';
    const ids = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''));
    return ids.length === 1 ? ids[0] : '';
  } catch { return ''; }
}

/**
 * 读运行时配置原始对象（读不到返回空对象）。
 *
 * @param {string} [personaId]
 * @returns {object}
 */
export function readRuntimeConfig(personaId) {
  const id = String(personaId || '').trim() || currentPersonaId();
  if (!id) return {};
  try {
    const f = join(runtimeConfigRoot(), 'persona-configs', id + '.json');
    if (!existsSync(f)) return {};
    const j = JSON.parse(readFileSync(f, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

/**
 * 生活流旋钮（**默认值与「合理」对齐，不是与历史行为对齐**）。
 *
 * 各项含义：
 *   · enabled      总开关。false 时 life-stream-task 整轮跳过
 *   · dailyMax     每群每天最多写几条（原设计 3）
 *   · minGapMin    同群两条之间至少隔多少分钟（原设计 90）
 *   · hoursFrom/To 只在 [from, to) 小时区间内写（支持跨零点，如 22→6）
 *
 * @param {string} [personaId]
 * @returns {{enabled:boolean, dailyMax:number, minGapMin:number, hoursFrom:number, hoursTo:number}}
 */
export function readLifeStreamConfig(personaId) {
  const j = readRuntimeConfig(personaId);
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const clampHour = (v, d) => {
    const n = num(v, d);
    return n >= 0 && n <= 24 ? n : d;
  };
  return {
    enabled: j.lifeStreamEnabled !== false,
    dailyMax: Math.max(0, num(j.lifeStreamDailyMax, 3)),
    minGapMin: Math.max(0, num(j.lifeStreamMinGapMin, 90)),
    hoursFrom: clampHour(j.lifeStreamHoursFrom, 8),
    hoursTo: clampHour(j.lifeStreamHoursTo, 24),
  };
}

/**
 * 当前小时是否在允许的时段内。
 *
 * 支持跨零点（如 from=22, to=6 表示晚上 10 点到早上 6 点）。
 * from===to 视为**全天允许**（避免配成 0 时长导致永不发）。
 *
 * @param {{hoursFrom:number, hoursTo:number}} cfg
 * @param {number} [now]
 * @returns {boolean}
 */
export function inActiveHours(cfg, now) {
  const from = Number(cfg?.hoursFrom);
  const to = Number(cfg?.hoursTo);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return true;
  if (from === to) return true;
  const h = new Date(Number(now) || Date.now()).getHours();
  if (from < to) return h >= from && h < to;
  return h >= from || h < to;   // 跨零点
}

export default {
  runtimeConfigRoot, currentPersonaId, readRuntimeConfig,
  readLifeStreamConfig, inActiveHours,
};
